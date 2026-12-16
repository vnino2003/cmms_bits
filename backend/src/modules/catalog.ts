import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm } from '../core/access';
import { audit } from '../core/audit';
import type { Queryable } from '../db/types';
import { likeEscape } from '../db/query';
import { ApiError, conflict, invalid, notFound } from '../http/errors';
import { clientIp, me, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, param, reqText, text, uuid } from '../http/validate';

/**
 * Equipment catalog (docs/18 §6): categories, manufacturers and models.
 *
 * There is no review queue. A person who registers equipment picks an existing entry or adds a missing
 * one on the spot. Duplicates are prevented when the entry is added:
 * - the same name written differently ("IP-100", "ip 100", "IP100") IS the existing entry and is reused;
 * - a similar name (one contains the other, or one or two letters apart) is shown as a possible
 *   duplicate, and a new entry is created only after the person confirms it is different.
 * Mistakes are fixed later with controlled actions (rename, recategorize, merge), each audited. A merge
 * moves the units; the merged entry is kept (status 'merged') so history still resolves.
 */

/** Comparison key: case, spaces and punctuation do not make a different name. */
export const catalogKey = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const tidy = (s: string) => s.trim().replace(/\s+/g, ' ');

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = t;
    }
  }
  return prev[b.length]!;
}
/** Names close enough to ask "is this the same?" (never decided silently). */
export function similar(a: string, b: string): boolean {
  const x = catalogKey(a), y = catalogKey(b);
  if (!x || !y || x === y) return x === y;
  if (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x))) return true;
  return Math.min(x.length, y.length) >= 4 && distance(x, y) <= (Math.min(x.length, y.length) >= 7 ? 2 : 1);
}

interface Named { id: string; name: string }
function match<T extends Named>(rows: T[], name: string): { same: T | null; near: T[] } {
  const k = catalogKey(name);
  return { same: rows.find((r) => catalogKey(r.name) === k) ?? null, near: rows.filter((r) => catalogKey(r.name) !== k && similar(r.name, name)) };
}
const possibleDuplicate = (what: string, name: string, near: Named[]) =>
  new ApiError(409, 'possible_duplicate', `“${name}” looks like an existing ${what}: ${near.map((n) => `“${n.name}”`).join(', ')}. Choose it, or confirm that “${name}” is a different ${what}.`, { what }, near.map((n) => n.name));

/** The canonical category name for `name` (created if new; '' stays ''). */
export async function resolveCategory(q: Queryable, u: CurrentUser, name: string | undefined, confirmNew: boolean): Promise<string> {
  const n = tidy(name ?? '');
  if (!n) return '';
  const rows = await q.query<Named>(`select id, name from equipment_categories where status = 'active'`);
  const { same, near } = match(rows, n);
  if (same) return same.name;
  if (near.length && !confirmNew) throw possibleDuplicate('category', n, near);
  await q.query('insert into equipment_categories (name, created_by) values ($1,$2)', [n, u.id]);
  await audit(q, u.id, 'catalog.category_added', 'equipment_category', null, null, { name: n });
  return n;
}

/**
 * Resolve the model for a registration: an existing entry by id (a merged one leads to its survivor), or
 * manufacturer + model names, adding what is missing with the duplicate checks above.
 * `pending` is always false now (kept for older callers).
 */
export async function resolveModel(
  q: Queryable,
  u: CurrentUser,
  input: { model_id?: string | null; manufacturer_name?: string; model_name?: string; category?: string; confirm_new?: boolean },
): Promise<{ model_id: string; pending: false }> {
  if (input.model_id) {
    const [m] = await q.query<{ id: string; status: string; merged_into: string | null }>('select id, status, merged_into from models where id = $1', [input.model_id]);
    if (!m) throw notFound('Model');
    return { model_id: m.status === 'merged' ? m.merged_into! : m.id, pending: false };
  }
  const mfr = tidy(input.manufacturer_name ?? '');
  const mdl = tidy(input.model_name ?? '');
  if (!mfr || !mdl) throw invalid('Choose a model from the catalog, or enter the manufacturer and model to add it', { model_name: 'Required' });
  const confirm = Boolean(input.confirm_new);
  const mans = await q.query<Named>(`select id, name from manufacturers where status <> 'merged'`);
  const m1 = match(mans, mfr);
  let manId = m1.same?.id;
  if (!manId) {
    if (m1.near.length && !confirm) throw possibleDuplicate('manufacturer', mfr, m1.near);
    [{ id: manId }] = (await q.query<{ id: string }>(`insert into manufacturers (name, status, created_by) values ($1,'approved',$2) returning id`, [mfr, u.id])) as [{ id: string }];
    await audit(q, u.id, 'catalog.manufacturer_added', 'manufacturer', manId, null, { name: mfr });
  }
  const mods = await q.query<Named>(`select id, name from models where manufacturer_id = $1 and status <> 'merged'`, [manId]);
  const m2 = match(mods, mdl);
  if (m2.same) return { model_id: m2.same.id, pending: false };
  if (m2.near.length && !confirm) throw possibleDuplicate('model', mdl, m2.near);
  const category = await resolveCategory(q, u, input.category, confirm);
  const [mod] = await q.query<{ id: string }>(`insert into models (manufacturer_id, name, category, status, created_by) values ($1,$2,$3,'approved',$4) returning id`, [manId, mdl, category, u.id]);
  await audit(q, u.id, 'catalog.model_added', 'model', mod!.id, null, { manufacturer_id: manId, name: mdl, category });
  return { model_id: mod!.id, pending: false };
}

const EDIT = ['catalog.manage'] as const;

export const catalogRoutes = new Hono<AppEnv>()
  /** Picker search: "brand model" with its category; any staff who registers or links equipment. */
  .get('/models', async (c) => {
    const s = c.req.query('q') ?? '';
    return tx(c, async (q) => {
      const rows = await q.query(
        `select m.id, m.name, m.category, f.name as manufacturer, f.id as manufacturer_id
           from models m join manufacturers f on f.id = m.manufacturer_id
          where m.status <> 'merged' and ($1 = '' or (f.name || ' ' || m.name || ' ' || m.category) ilike '%' || $1 || '%')
          order by f.name, m.name limit 200`,
        [likeEscape(s)],
      );
      const manufacturers = await q.query(`select id, name from manufacturers where status <> 'merged' order by name`);
      const categories = (await q.query<{ name: string }>(`select name from equipment_categories where status = 'active' order by name`)).map((r) => r.name);
      return c.json({ items: rows, manufacturers, categories });
    });
  })
  /** Catalog maintenance view: every entry with how many units use it. */
  .get('/', async (c) => {
    requirePerm(me(c), ...EDIT);
    return tx(c, async (q) => {
      const manufacturers = await q.query(
        `select f.id, f.name, f.created_at, (select count(*)::int from models m where m.manufacturer_id = f.id and m.status <> 'merged') as models
           from manufacturers f where f.status <> 'merged' order by lower(f.name)`,
      );
      const models = await q.query(
        `select m.id, m.name, m.category, m.manufacturer_id, f.name as manufacturer, m.created_at, cu.full_name as created_by_name,
                (select count(*)::int from client_equipment e where e.model_id = m.id) as units
           from models m join manufacturers f on f.id = m.manufacturer_id left join users cu on cu.id = m.created_by
          where m.status <> 'merged' order by lower(f.name), lower(m.name)`,
      );
      const categories = await q.query(
        `select k.id, k.name, (select count(*)::int from models m where m.status <> 'merged' and lower(m.category) = lower(k.name)) as models
           from equipment_categories k where k.status = 'active' order by lower(k.name)`,
      );
      // Pairs that look like duplicates, to review and merge deliberately.
      const suspects: { kind: string; a: Named; b: Named }[] = [];
      const add = (kind: string, rows: Named[]) => {
        for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) if (similar(rows[i]!.name, rows[j]!.name)) suspects.push({ kind, a: rows[i]!, b: rows[j]! });
      };
      add('manufacturer', manufacturers as unknown as Named[]);
      add('category', categories as unknown as Named[]);
      const byMan = new Map<string, Named[]>();
      for (const m of models as unknown as (Named & { manufacturer_id: string })[]) byMan.set(m.manufacturer_id, [...(byMan.get(m.manufacturer_id) ?? []), m]);
      for (const rows of byMan.values()) add('model', rows);
      return c.json({ manufacturers, models, categories, suspects: suspects.slice(0, 50) });
    });
  })
  .post('/categories', async (c) => {
    const u = me(c);
    requirePerm(u, 'catalog.manage', 'equipment.manage', 'requests.manage');
    const input = await body(c, z.object({ name: reqText(100), confirm_new: z.boolean().default(false) }));
    return tx(c, async (q) => c.json({ name: await resolveCategory(q, u, input.name, input.confirm_new) }, 201));
  })
  .put('/models/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(c, z.object({ name: reqText(200), category: text(100).default(''), reason: reqText(500), confirm_new: z.boolean().default(false) }));
    return tx(c, async (q) => {
      const [m] = await q.query<{ name: string; category: string; manufacturer_id: string }>(`select name, category, manufacturer_id from models where id = $1 and status <> 'merged' for update`, [id]);
      if (!m) throw notFound('Model');
      const name = tidy(input.name);
      const others = await q.query<Named>(`select id, name from models where manufacturer_id = $1 and status <> 'merged' and id <> $2`, [m.manufacturer_id, id]);
      const { same } = match(others, name);
      if (same) throw conflict(`“${same.name}” already exists for this manufacturer: merge into it instead of renaming`);
      const category = await resolveCategory(q, u, input.category, input.confirm_new);
      await q.query('update models set name = $2, category = $3 where id = $1', [id, name, category]);
      await audit(q, u.id, 'catalog.model_corrected', 'model', id, null, { before: { name: m.name, category: m.category }, after: { name, category }, reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/models/:id/merge', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const { into_id, reason } = await body(c, z.object({ into_id: uuid, reason: reqText(500) }));
    if (into_id === id) throw invalid('Choose a different model to keep');
    return tx(c, async (q) => {
      const [m] = await q.query<{ name: string }>(`select name from models where id = $1 and status <> 'merged' for update`, [id]);
      const [t] = await q.query<{ name: string }>(`select name from models where id = $1 and status <> 'merged'`, [into_id]);
      if (!m || !t) throw notFound('Model');
      const units = await mergeModel(q, id, into_id);
      await audit(q, u.id, 'catalog.model_merged', 'model', id, null, { into_model_id: into_id, from: m.name, into: t.name, units_moved: units, reason }, clientIp(c));
      return c.json({ ok: true, units_moved: units });
    });
  })
  .put('/manufacturers/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(c, z.object({ name: reqText(200), reason: reqText(500) }));
    return tx(c, async (q) => {
      const [f] = await q.query<{ name: string }>(`select name from manufacturers where id = $1 and status <> 'merged' for update`, [id]);
      if (!f) throw notFound('Manufacturer');
      const name = tidy(input.name);
      const { same } = match(await q.query<Named>(`select id, name from manufacturers where status <> 'merged' and id <> $1`, [id]), name);
      if (same) throw conflict(`“${same.name}” already exists: merge into it instead of renaming`);
      await q.query('update manufacturers set name = $2 where id = $1', [id, name]);
      await audit(q, u.id, 'catalog.manufacturer_corrected', 'manufacturer', id, null, { before: f.name, after: name, reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/manufacturers/:id/merge', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const { into_id, reason } = await body(c, z.object({ into_id: uuid, reason: reqText(500) }));
    if (into_id === id) throw invalid('Choose a different manufacturer to keep');
    return tx(c, async (q) => {
      const [f] = await q.query<{ name: string }>(`select name from manufacturers where id = $1 and status <> 'merged' for update`, [id]);
      const [t] = await q.query<{ name: string }>(`select name from manufacturers where id = $1 and status <> 'merged'`, [into_id]);
      if (!f || !t) throw notFound('Manufacturer');
      // Models move to the kept manufacturer; a model whose name already exists there is merged into it.
      const theirs = await q.query<Named>(`select id, name from models where manufacturer_id = $1 and status <> 'merged'`, [into_id]);
      let units = 0;
      for (const m of await q.query<Named>(`select id, name from models where manufacturer_id = $1 and status <> 'merged'`, [id])) {
        const same = theirs.find((x) => catalogKey(x.name) === catalogKey(m.name));
        if (same) units += await mergeModel(q, m.id, same.id);
        else await q.query('update models set manufacturer_id = $2 where id = $1', [m.id, into_id]);
      }
      await q.query(`update manufacturers set status = 'merged', merged_into = $2 where id = $1`, [id, into_id]);
      await audit(q, u.id, 'catalog.manufacturer_merged', 'manufacturer', id, null, { into_manufacturer_id: into_id, from: f.name, into: t.name, units_moved: units, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .put('/categories/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(c, z.object({ name: reqText(100), reason: reqText(500) }));
    return tx(c, async (q) => {
      const [k] = await q.query<{ name: string }>(`select name from equipment_categories where id = $1 and status = 'active' for update`, [id]);
      if (!k) throw notFound('Category');
      const name = tidy(input.name);
      const { same } = match(await q.query<Named>(`select id, name from equipment_categories where status = 'active' and id <> $1`, [id]), name);
      if (same) throw conflict(`“${same.name}” already exists: merge into it instead of renaming`);
      await q.query('update equipment_categories set name = $2 where id = $1', [id, name]);
      await q.query(`update models set category = $2 where lower(category) = lower($1)`, [k.name, name]);
      await audit(q, u.id, 'catalog.category_corrected', 'equipment_category', id, null, { before: k.name, after: name, reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/categories/:id/merge', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const { into_id, reason } = await body(c, z.object({ into_id: uuid, reason: reqText(500) }));
    if (into_id === id) throw invalid('Choose a different category to keep');
    return tx(c, async (q) => {
      const [k] = await q.query<{ name: string }>(`select name from equipment_categories where id = $1 and status = 'active' for update`, [id]);
      const [t] = await q.query<{ name: string }>(`select name from equipment_categories where id = $1 and status = 'active'`, [into_id]);
      if (!k || !t) throw notFound('Category');
      const moved = await q.query(`update models set category = $2 where lower(category) = lower($1) returning id`, [k.name, t.name]);
      await q.query(`update equipment_categories set status = 'merged', merged_into = $2 where id = $1`, [id, into_id]);
      await audit(q, u.id, 'catalog.category_merged', 'equipment_category', id, null, { from: k.name, into: t.name, models_moved: moved.length, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });

/** Units move to the kept model; the merged model stays (status 'merged') so old records still resolve. */
async function mergeModel(q: Queryable, id: string, into: string): Promise<number> {
  // Two records of the same unit (same client and serial under both models) are not merged silently.
  const clash = await q.query<{ serial_no: string }>(
    `select a.serial_no from client_equipment a join client_equipment b on b.client_org_id = a.client_org_id and lower(b.serial_no) = lower(a.serial_no)
      where a.model_id = $1 and b.model_id = $2`,
    [id, into],
  );
  if (clash.length) throw conflict(`Both models have a unit with serial ${clash.map((x) => x.serial_no).join(', ')} at the same client. Check those unit records first; they may be the same unit registered twice.`);
  const moved = await q.query(`update client_equipment set model_id = $2, updated_at = now() where model_id = $1 returning id`, [id, into]);
  await q.query(`update models set status = 'merged', merged_into = $2 where id = $1`, [id, into]);
  return moved.length;
}

