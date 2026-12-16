import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireProvider, scopeClause } from '../core/access';
import type { Queryable } from '../db/types';
import { capability, coverage } from './instruments';
import { audit } from '../core/audit';
import { ApiError, conflict, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';

/*
 * Company inventory and the lab board (docs/14-INVENTORY-AND-LAB.md). Provider-internal only:
 * no client, no integration-v1 surface.
 *
 * Inventory: provider-owned equipment that is not a reference instrument (tools, spare and loaner
 * units, lab fixtures…). Reference instruments are listed beside them as a read-only category taken
 * from their own register, so certificate logic stays in one place. Only instruments.manage /
 * custody.manage may change the inventory; every change is audited; status changes also write an
 * append-only history row; items are retired with a reason, never deleted.
 *
 * Lab board: client units in provider custody, derived from existing custody events and job status.
 */
export const INVENTORY_CATEGORIES = ['tool', 'spare_unit', 'loaner_unit', 'lab_fixture', 'it_equipment', 'vehicle', 'other'] as const;
export const INVENTORY_STATUSES = ['in_service', 'in_use_on_job', 'out_for_calibration', 'under_repair', 'out_of_service', 'retired'] as const;


// docs/32: company inventory is kept by the Asset & instrument officer; the office still reads it (planning, custody).
const READ = ['assets.manage', 'instruments.manage', 'custody.manage', 'jobs.assign', 'reports.read', 'quality.manage'] as const;
const EDIT = ['assets.manage', 'instruments.manage'] as const;

const SELECT_ITEM = `select i.id, 'inventory' as source, i.asset_tag, i.name, i.category, i.manufacturer, i.model, i.serial_no, i.owner, i.location as location_text,
                i.location_id, l.name as location_name, i.custodian_user_id, cu.full_name as custodian_name, cu.is_active as custodian_active,
                i.holder_user_id, hu.full_name as holder_name, i.holder_since, i.holder_job_id, hj.number as holder_job_number, i.holder_note,
                i.instrument_id, ri.tag as instrument_tag, ri.status as instrument_status, ri.status_reason as instrument_status_reason,
                case when i.instrument_id is null then i.status when ri.status = 'withdrawn' then 'out_of_service' else ri.status end as status,
                i.status_job_id, j.number as status_job_number, i.notes, i.updated_at,
                (select max(coalesce(ic.provider_due_date, ic.valid_until_stated)) from instrument_certificates ic where ic.instrument_id = i.instrument_id and ic.status = 'active') as calibration_due
           from inventory_items i left join company_locations l on l.id = i.location_id left join users cu on cu.id = i.custodian_user_id
           left join users hu on hu.id = i.holder_user_id left join service_jobs hj on hj.id = i.holder_job_id left join service_jobs j on j.id = i.status_job_id
           left join reference_instruments ri on ri.id = i.instrument_id`;

/** The duplicate check for a new asset: the same serial number from the same manufacturer, in either register. */
async function findDuplicate(q: Queryable, manufacturer: string, serial: string) {
  if (!serial.trim()) return null;
  const [d] = await q.query<{ kind: string; id: string; tag: string }>(
    `select 'inventory' as kind, id, asset_tag as tag from inventory_items where lower(btrim(serial_no)) = lower(btrim($1)) and lower(btrim(manufacturer)) = lower(btrim($2))
     union all
     select 'instrument' as kind, id, tag from reference_instruments where lower(btrim(serial_no)) = lower(btrim($1)) and lower(btrim(manufacturer)) = lower(btrim($2))
       and not exists (select 1 from inventory_items x where x.instrument_id = reference_instruments.id)
     limit 1`,
    [serial, manufacturer],
  );
  return d ?? null;
}

async function locationName(q: Queryable, id: string | null) {
  if (!id) return '';
  const [l] = await q.query<{ name: string; is_active: boolean; merged_into_id: string | null }>('select name, is_active, merged_into_id from company_locations where id = $1', [id]);
  if (!l || !l.is_active || l.merged_into_id) throw invalid('Choose an active company location');
  return l.name;
}

/** Location, custodian and holder changes: one movement row each (not a status change), and the audit entry. */
async function movementEvent(q: Queryable, itemId: string, status: string, kind: string, reason: string, actor: string, at: Date, x: { location?: string; location_id?: string | null; custodian_user_id?: string | null; holder_user_id?: string | null; job_id?: string | null }) {
  await q.query(
    `insert into inventory_status_events (item_id, from_status, to_status, reason, job_id, location, location_id, custodian_user_id, holder_user_id, actor_user_id, at, kind) values ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [itemId, status, reason, x.job_id ?? null, x.location ?? null, x.location_id ?? null, x.custodian_user_id ?? null, x.holder_user_id ?? null, actor, at, kind],
  );
}

const instrumentBlock = z.object({
  capabilities: z.array(capability).max(40).default([]),
  capabilities_note: text(1000).default(''),
  certificate: z
    .object({
      cert_no: reqText(100),
      issuer: reqText(200),
      calibration_date: isoDate,
      valid_until_stated: isoDate.nullable().default(null),
      provider_due_date: isoDate.nullable().default(null),
      scope_text: text(2000).default(''),
      covered_quantities: coverage,
    })
    .nullable()
    .default(null),
});

const LOCATION_KINDS = ['office', 'lab', 'workshop', 'storage', 'vehicle', 'other'] as const;

export const inventoryRoutes = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    requireProvider(me(c));
    await next();
  })
  .get('/', async (c) => {
    requirePerm(me(c), ...READ);
    return tx(c, async (q) => {
      const items = await q.query(`${SELECT_ITEM} order by (i.status = 'retired'), i.asset_tag`);
      // Instruments still without an asset record (their tag is used by another asset): shown for an explicit decision.
      const unlinked = await q.query(
        `select r.id, 'reference_instrument' as source, r.tag as asset_tag, r.description as name, 'reference_instrument' as category, r.manufacturer, r.model, r.serial_no,
                'company' as owner, null as location_name, r.status as instrument_status, r.id as instrument_id, r.tag as instrument_tag, true as needs_link,
                (select x.id from inventory_items x where lower(x.asset_tag) = lower(r.tag) limit 1) as tag_taken_by
           from reference_instruments r where not exists (select 1 from inventory_items i where i.instrument_id = r.id) order by r.tag`,
      );
      return c.json({ items: [...items, ...unlinked], categories: INVENTORY_CATEGORIES, statuses: INVENTORY_STATUSES, can_edit: EDIT.some((p) => me(c).permissions.includes(p)), can_register_instrument: me(c).permissions.includes('instruments.manage') });
    });
  })
  /** Pickers for the forms: active provider staff (custodian, holder), open jobs, managed locations. */
  .get('/options', async (c) => {
    requirePerm(me(c), ...READ);
    return tx(c, async (q) => {
      const staff = await q.query(`select id, full_name, position_title from users where kind = 'provider' and is_active order by full_name`);
      const jobs = await q.query(
        `select j.id, j.number, o.name as client_name from service_jobs j join client_orgs o on o.id = j.client_org_id
          where j.status not in ('closed', 'closed_with_exception', 'cancelled') order by j.number desc limit 300`,
      );
      const locations = await q.query(`select id, name, kind from company_locations where is_active and merged_into_id is null order by name`);
      return c.json({ staff, jobs, locations, location_kinds: LOCATION_KINDS });
    });
  })
  /* ------------------------------------------------ managed company locations (not client sites) */
  .get('/locations', async (c) => {
    requirePerm(me(c), ...READ);
    return tx(c, async (q) => {
      const items = await q.query(
        `select l.*, m.name as merged_into_name, (select count(*)::int from inventory_items i where i.location_id = l.id and i.status <> 'retired') as items
           from company_locations l left join company_locations m on m.id = l.merged_into_id order by l.merged_into_id is not null, not l.is_active, l.name`,
      );
      return c.json({ items, kinds: LOCATION_KINDS, can_edit: EDIT.some((p) => me(c).permissions.includes(p)) });
    });
  })
  .post('/locations', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const input = await body(c, z.object({ name: reqText(120), kind: z.enum(LOCATION_KINDS).default('other'), notes: text(500).default('') }));
    return tx(c, async (q) => {
      const [same] = await q.query<{ id: string; is_active: boolean }>('select id, is_active from company_locations where lower(name) = lower($1) and merged_into_id is null', [input.name]);
      if (same) {
        if (!same.is_active) throw conflict(`"${input.name}" exists but is inactive: reactivate it instead`);
        return c.json({ id: same.id, existing: true });
      }
      const [row] = await q.query<{ id: string }>('insert into company_locations (name, kind, notes, created_by) values ($1,$2,$3,$4) returning id', [input.name, input.kind, input.notes, u.id]);
      await audit(q, u.id, 'location.created', 'company_location', row!.id, null, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .patch('/locations/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(c, z.object({ name: reqText(120).optional(), kind: z.enum(LOCATION_KINDS).optional(), is_active: z.boolean().optional(), notes: text(500).optional() }));
    return tx(c, async (q) => {
      const [l] = await q.query<Record<string, unknown> & { merged_into_id: string | null }>('select * from company_locations where id = $1 for update', [id]);
      if (!l) throw notFound('Location');
      if (l.merged_into_id) throw conflict('This location was merged into another one');
      if (input.is_active === false) {
        const [n] = await q.query<{ n: number }>(`select count(*)::int as n from inventory_items where location_id = $1 and status <> 'retired'`, [id]);
        if (n!.n) throw conflict(`${n!.n} asset(s) are still at this location: move them or merge the location first`);
      }
      const keys = Object.keys(input) as (keyof typeof input)[];
      if (keys.length) await q.query(`update company_locations set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...keys.map((k) => input[k])]);
      await audit(q, u.id, 'location.updated', 'company_location', id, null, Object.fromEntries(keys.map((k) => [k, { from: l[k], to: input[k] }])), clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Two names for one place (e.g. from the free-text migration): merged deliberately; each item records the move. */
  .post('/locations/:id/merge', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const { into_id, reason } = await body(c, z.object({ into_id: uuid, reason: reqText(500) }));
    return tx(c, async (q) => {
      if (id === into_id) throw invalid('Choose another location');
      const [from] = await q.query<{ name: string; merged_into_id: string | null }>('select name, merged_into_id from company_locations where id = $1 for update', [id]);
      if (!from) throw notFound('Location');
      if (from.merged_into_id) return c.json({ ok: true, existing: true });
      const intoName = await locationName(q, into_id);
      const items = await q.query<{ id: string; status: string }>('select id, status from inventory_items where location_id = $1 for update', [id]);
      for (const i of items) {
        await q.query('update inventory_items set location_id = $2, location = $3, updated_at = now() where id = $1', [i.id, into_id, intoName]);
        await movementEvent(q, i.id, i.status, 'location', `Location "${from.name}" merged into "${intoName}": ${reason}`, u.id, svc(c).now(), { location: intoName, location_id: into_id });
      }
      await q.query('update company_locations set merged_into_id = $2, is_active = false where id = $1', [id, into_id]);
      await audit(q, u.id, 'location.merged', 'company_location', id, null, { into_id, reason, items: items.length }, clientIp(c));
      return c.json({ ok: true, moved: items.length });
    });
  })
  .get('/:id', async (c) => {
    requirePerm(me(c), ...READ);
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [item] = await q.query<Record<string, any>>(`${SELECT_ITEM.replace("select i.id, 'inventory' as source,", "select i.id, 'inventory' as source, i.created_at, cb.full_name as created_by_name,")} left join users cb on cb.id = i.created_by where i.id = $1`, [id]);
      if (!item) throw notFound('Inventory item');
      const events = await q.query<Record<string, any>>(
        `select e.*, a.full_name as actor_name, cu.full_name as custodian_name, hu.full_name as holder_name, j.number as job_number, l.name as location_name
           from inventory_status_events e join users a on a.id = e.actor_user_id left join users cu on cu.id = e.custodian_user_id left join users hu on hu.id = e.holder_user_id
           left join service_jobs j on j.id = e.job_id left join company_locations l on l.id = e.location_id
          where e.item_id = $1 order by e.at desc`,
        [id],
      );
      // Status history and movement history (location, custodian, holder) are shown apart.
      return c.json({ item, history: events.filter((e) => e.kind === 'status'), movements: events.filter((e) => e.kind !== 'status'), can_edit: EDIT.some((p) => me(c).permissions.includes(p)) });
    });
  })
  /**
   * Register an asset. A reference/test instrument is registered here too: one transaction creates the asset record and its
   * technical instrument record (capabilities, first certificate), linked by id, so the analyzer exists once.
   */
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const input = await body(
      c,
      z.object({
        asset_tag: reqText(50),
        name: reqText(200),
        category: z.enum([...INVENTORY_CATEGORIES, 'reference_instrument']),
        manufacturer: text(100).default(''),
        model: text(100).default(''),
        serial_no: text(100).default(''),
        location: text(200).default(''),
        location_id: uuid.nullable().default(null),
        custodian_user_id: uuid.nullable().default(null),
        notes: text(2000).default(''),
        instrument: instrumentBlock.nullable().default(null),
        confirm_not_duplicate: z.boolean().default(false),
      }),
    );
    const isInstrument = input.category === 'reference_instrument';
    if (isInstrument) requirePerm(u, 'instruments.manage');
    const cert = input.instrument?.certificate;
    if (cert) {
      if (!cert.valid_until_stated && !cert.provider_due_date) throw invalid('Enter the validity stated on the certificate or the provider-assigned due date (or both)');
      for (const d of [cert.valid_until_stated, cert.provider_due_date]) if (d && d <= cert.calibration_date) throw invalid('Due/validity dates must be after the calibration date');
    }
    return tx(c, async (q) => {
      if (input.custodian_user_id) await assertStaff(q, input.custodian_user_id);
      const location = input.location_id ? await locationName(q, input.location_id) : input.location;
      const [tagUsed] = await q.query<{ id: string }>('select id from inventory_items where lower(asset_tag) = lower($1) union all select id from reference_instruments where lower(tag) = lower($1) limit 1', [input.asset_tag]);
      if (tagUsed) throw conflict(`Asset tag ${input.asset_tag} is already used`);
      const dup = await findDuplicate(q, input.manufacturer, input.serial_no);
      if (dup && !input.confirm_not_duplicate) throw new ApiError(409, 'possible_duplicate', `${input.manufacturer} serial ${input.serial_no} is already registered as ${dup.tag}. Open that record instead, or confirm this is a different unit.`, { duplicate: `${dup.kind}:${dup.id}` });
      let instrumentId: string | null = null;
      if (isInstrument) {
        const [ri] = await q.query<{ id: string }>(
          `insert into reference_instruments (tag, description, manufacturer, model, serial_no, capabilities, capabilities_note, capabilities_updated_by, capabilities_updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,case when $6::jsonb is null then null else now() end) returning id`,
          [input.asset_tag, input.name, input.manufacturer, input.model, input.serial_no, input.instrument?.capabilities.length ? JSON.stringify(input.instrument.capabilities) : null, input.instrument?.capabilities_note ?? '', input.instrument?.capabilities.length ? u.id : null],
        );
        instrumentId = ri!.id;
        if (cert) {
          await q.query(
            `insert into instrument_certificates (instrument_id, cert_no, issuer, calibration_date, valid_until_stated, provider_due_date, scope_text, created_by, covered_quantities) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [instrumentId, cert.cert_no, cert.issuer, cert.calibration_date, cert.valid_until_stated, cert.provider_due_date, cert.scope_text, u.id, cert.covered_quantities],
          );
        }
        await audit(q, u.id, 'instrument.created', 'instrument', instrumentId, null, { tag: input.asset_tag, via: 'inventory', certificate: cert?.cert_no ?? null }, clientIp(c));
      }
      const [row] = await q.query<{ id: string }>(
        `insert into inventory_items (asset_tag, name, category, manufacturer, model, serial_no, location, location_id, custodian_user_id, notes, created_by, instrument_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [input.asset_tag, input.name, input.category, input.manufacturer, input.model, input.serial_no, location, input.location_id, input.custodian_user_id, input.notes, u.id, instrumentId],
      );
      await q.query(`insert into inventory_status_events (item_id, from_status, to_status, reason, location, location_id, custodian_user_id, actor_user_id, at) values ($1,null,'in_service','Registered in the inventory',$2,$3,$4,$5,$6)`, [
        row!.id, location, input.location_id, input.custodian_user_id, u.id, svc(c).now(),
      ]);
      await audit(q, u.id, 'inventory.created', 'inventory_item', row!.id, null, { ...input, instrument_id: instrumentId, duplicate_confirmed: dup ? dup.tag : null }, clientIp(c));
      return c.json({ id: row!.id, instrument_id: instrumentId }, 201);
    });
  })
  /** An instrument whose tag was already used by an asset: link it to that asset (same analyzer) or give it its own record. */
  .post('/link-instrument', async (c) => {
    const u = me(c);
    requirePerm(u, 'instruments.manage');
    const input = await body(c, z.object({ instrument_id: uuid, item_id: uuid.nullable().default(null), asset_tag: text(50).default(''), reason: reqText(500) }));
    return tx(c, async (q) => {
      const [ri] = await q.query<{ tag: string; description: string; manufacturer: string; model: string; serial_no: string }>('select * from reference_instruments where id = $1 for update', [input.instrument_id]);
      if (!ri) throw notFound('Instrument');
      const [linked] = await q.query<{ id: string }>('select id from inventory_items where instrument_id = $1', [input.instrument_id]);
      if (linked) return c.json({ id: linked.id, existing: true });
      let id: string;
      if (input.item_id) {
        const [it] = await q.query<{ id: string; instrument_id: string | null; status: string }>('select id, instrument_id, status from inventory_items where id = $1 for update', [input.item_id]);
        if (!it) throw notFound('Inventory item');
        if (it.instrument_id) throw conflict('That asset is already linked to another instrument');
        await q.query(`update inventory_items set instrument_id = $2, category = 'reference_instrument', updated_at = now() where id = $1`, [it.id, input.instrument_id]);
        await movementEvent(q, it.id, it.status, 'linked', `Linked to reference instrument ${ri.tag}: ${input.reason}`, u.id, svc(c).now(), {});
        id = it.id;
      } else {
        if (!input.asset_tag.trim()) throw invalid('Give the new asset record its own asset tag');
        const [row] = await q.query<{ id: string }>(
          `insert into inventory_items (asset_tag, name, category, manufacturer, model, serial_no, notes, created_by, instrument_id) values ($1,$2,'reference_instrument',$3,$4,$5,$6,$7,$8) returning id`,
          [input.asset_tag, ri.description, ri.manufacturer, ri.model, ri.serial_no, `Asset record for instrument ${ri.tag}`, u.id, input.instrument_id],
        );
        await movementEvent(q, row!.id, 'in_service', 'linked', `Asset record created for instrument ${ri.tag}: ${input.reason}`, u.id, svc(c).now(), {});
        id = row!.id;
      }
      await audit(q, u.id, 'inventory.instrument_linked', 'inventory_item', id, null, input, clientIp(c));
      return c.json({ id }, 201);
    });
  })
  /** Descriptive details, location and custodian (not the status). Location and custodian changes are kept as movements. */
  .patch('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        name: reqText(200).optional(),
        manufacturer: text(100).optional(),
        model: text(100).optional(),
        serial_no: text(100).optional(),
        location: text(200).optional(),
        location_id: uuid.nullable().optional(),
        custodian_user_id: uuid.nullable().optional(),
        notes: text(2000).optional(),
        reason: text(500).default(''),
      }),
    );
    return tx(c, async (q) => {
      const [before] = await q.query<Record<string, any> & { status: string }>('select * from inventory_items where id = $1 for update', [id]);
      if (!before) throw notFound('Inventory item');
      if (before.status === 'retired') throw new ApiError(409, 'retired', 'A retired item is kept as a record and cannot be edited');
      if (input.custodian_user_id) await assertStaff(q, input.custodian_user_id);
      const { reason, ...fields } = input;
      if (fields.location_id !== undefined) fields.location = await locationName(q, fields.location_id);
      // An instrument's identity (maker, model, serial, name) is kept by the instrument register.
      if (before.instrument_id && (['name', 'manufacturer', 'model', 'serial_no'] as const).some((k) => fields[k] !== undefined)) throw conflict('Edit the identity of a reference instrument on its instrument record');
      const keys = Object.keys(fields) as (keyof typeof fields)[];
      if (!keys.length) return c.json({ ok: true });
      await q.query(`update inventory_items set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`, [id, ...keys.map((k) => fields[k] ?? null)]);
      const now = svc(c).now();
      if (fields.location_id !== undefined && fields.location_id !== before.location_id)
        await movementEvent(q, id, before.status, 'location', reason || 'Location changed', u.id, now, { location: fields.location, location_id: fields.location_id });
      else if (fields.location !== undefined && fields.location !== before.location) await movementEvent(q, id, before.status, 'location', reason || 'Location changed', u.id, now, { location: fields.location });
      if (fields.custodian_user_id !== undefined && fields.custodian_user_id !== before.custodian_user_id)
        await movementEvent(q, id, before.status, 'custodian', reason || (fields.custodian_user_id ? 'Custodian changed' : 'Custodian removed (unassigned)'), u.id, now, { custodian_user_id: fields.custodian_user_id });
      const changed = Object.fromEntries(keys.map((k) => [k, { from: before[k], to: fields[k] }]));
      await audit(q, u.id, 'inventory.updated', 'inventory_item', id, null, { ...changed, reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Temporary holder (who physically has it now, e.g. taken to a site). Not technical use: that is recorded on the result. */
  .post('/:id/checkout', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(c, z.object({ holder_user_id: uuid, job_id: uuid.nullable().default(null), note: text(500).default('') }));
    return tx(c, async (q) => {
      const [it] = await q.query<{ status: string; holder_user_id: string | null }>('select status, holder_user_id from inventory_items where id = $1 for update', [id]);
      if (!it) throw notFound('Inventory item');
      if (it.status === 'retired') throw conflict('A retired item cannot be handed out');
      if (it.holder_user_id === input.holder_user_id) return c.json({ ok: true, existing: true });
      if (it.holder_user_id) throw conflict('Someone already holds it: record the check-in first');
      await assertStaff(q, input.holder_user_id);
      await q.query('update inventory_items set holder_user_id = $2, holder_since = $3, holder_job_id = $4, holder_note = $5, updated_at = now() where id = $1', [id, input.holder_user_id, svc(c).now(), input.job_id, input.note]);
      await movementEvent(q, id, it.status, 'checkout', input.note || 'Handed out', u.id, svc(c).now(), { holder_user_id: input.holder_user_id, job_id: input.job_id });
      await audit(q, u.id, 'inventory.checked_out', 'inventory_item', id, null, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/checkin', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const { note } = await body(c, z.object({ note: text(500).default('') }));
    return tx(c, async (q) => {
      const [it] = await q.query<{ status: string; holder_user_id: string | null }>('select status, holder_user_id from inventory_items where id = $1 for update', [id]);
      if (!it) throw notFound('Inventory item');
      if (!it.holder_user_id) return c.json({ ok: true, existing: true });
      await q.query(`update inventory_items set holder_user_id = null, holder_since = null, holder_job_id = null, holder_note = '', updated_at = now() where id = $1`, [id]);
      await movementEvent(q, id, it.status, 'checkin', note || 'Returned', u.id, svc(c).now(), { holder_user_id: it.holder_user_id });
      await audit(q, u.id, 'inventory.checked_in', 'inventory_item', id, null, { note }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /** Status change with a reason: one history row and one audit entry. Retired is final. Instruments: their own register. */
  .post('/:id/status', async (c) => {
    const u = me(c);
    requirePerm(u, ...EDIT);
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        status: z.enum(INVENTORY_STATUSES),
        reason: reqText(1000),
        job_id: uuid.nullable().default(null),
        location: text(200).optional(),
        custodian_user_id: uuid.nullable().optional(),
      }),
    );
    return tx(c, async (q) => {
      const [item] = await q.query<{ status: string; location: string; custodian_user_id: string | null; instrument_id: string | null }>('select status, location, custodian_user_id, instrument_id from inventory_items where id = $1 for update', [id]);
      if (!item) throw notFound('Inventory item');
      if (item.instrument_id) throw conflict('A reference instrument’s status is kept on its instrument record (one technical status, used by the certificate checks)');
      if (item.status === 'retired') throw new ApiError(409, 'retired', 'This item is retired; its record stays as it is');
      if (item.status === input.status && !input.location && input.custodian_user_id === undefined) throw invalid('The item already has this status');
      if (input.status === 'in_use_on_job' && !input.job_id) throw invalid('Choose the job that uses this item');
      if (input.status !== 'in_use_on_job' && input.job_id) throw invalid('A job is recorded only when the item is in use on a job');
      if (input.job_id) {
        const [j] = await q.query<{ status: string }>('select status from service_jobs where id = $1', [input.job_id]);
        if (!j) throw invalid('Job not found');
      }
      if (input.custodian_user_id) await assertStaff(q, input.custodian_user_id);
      const location = input.location ?? item.location;
      const custodian = input.custodian_user_id === undefined ? item.custodian_user_id : input.custodian_user_id;
      await q.query('update inventory_items set status = $2, status_job_id = $3, location = $4, custodian_user_id = $5, updated_at = now() where id = $1', [id, input.status, input.job_id, location, custodian]);
      await q.query(
        `insert into inventory_status_events (item_id, from_status, to_status, reason, job_id, location, custodian_user_id, actor_user_id, at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, item.status, input.status, input.reason, input.job_id, location, custodian, u.id, svc(c).now()],
      );
      await audit(q, u.id, 'inventory.status_changed', 'inventory_item', id, null, { from: item.status, to: input.status, reason: input.reason, job_id: input.job_id, location, custodian_user_id: custodian }, clientIp(c));
      return c.json({ ok: true });
    });
  });

async function assertStaff(q: { query: <T>(s: string, p?: unknown[]) => Promise<T[]> }, userId: string) {
  const [x] = await q.query<{ ok: boolean }>(`select (kind = 'provider' and is_active) as ok from users where id = $1`, [userId]);
  if (!x?.ok) throw invalid('Choose an active provider staff member');
}

/** Lab board stages, in order. Derived from job status and custody only. */
export const LAB_STAGES = ['received', 'waiting_approval', 'waiting_parts', 'on_hold', 'in_work', 'in_review', 'ready_for_return', 'returned'] as const;

export function labStage(j: { status: string; hold_reason: string | null }): (typeof LAB_STAGES)[number] {
  switch (j.status) {
    case 'on_hold':
      return j.hold_reason === 'waiting_client_authorization' ? 'waiting_approval' : j.hold_reason === 'waiting_parts' ? 'waiting_parts' : 'on_hold';
    case 'in_progress':
    case 'returned_for_correction':
      return 'in_work';
    case 'awaiting_review':
      return 'in_review';
    case 'reviewed':
    case 'closed':
    case 'closed_with_exception':
    case 'cancelled':
      return 'ready_for_return';
    default:
      return 'received';
  }
}

const NEXT_OWNER: Record<(typeof LAB_STAGES)[number], string> = {
  received: 'Coordinator: assign and schedule the work',
  waiting_approval: 'Client decision on the variation quotation (coordinator follows up)',
  waiting_parts: 'Operations: parts',
  on_hold: 'Operations: resolve the hold',
  in_work: 'Technician',
  in_review: 'Technical reviewer',
  ready_for_return: 'Custody officer: check the issued document and release conditions, then return the unit with a slip',
  returned: '—',
};

export const labRoutes = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    requireProvider(me(c));
    requirePerm(me(c), 'custody.manage', 'jobs.assign');
    await next();
  })
  .get('/', async (c) => {
    const u = me(c);
    const now = svc(c).now();
    return tx(c, async (q) => {
      const p: unknown[] = [];
      const scope = scopeClause(u, p, 'j.client_org_id');
      // The latest custody event per job; a unit is in the lab when that event is a receipt.
      const rows = await q.query<Record<string, any>>(
        `with last as (
           select distinct on (ce.job_id) ce.job_id, ce.kind, ce.at, ce.counterparty_name, ce.accessories, ce.condition
             from custody_events ce order by ce.job_id, ce.at desc, ce.created_at desc
         ), first_in as (
           select ce.job_id, min(ce.at) as received_at from custody_events ce where ce.kind = 'received_from_client' group by ce.job_id
         )
         select j.id as job_id, j.number as job_number, j.status, j.hold_reason, j.service_type, j.assignee_user_id, au.full_name as assignee_name,
                o.name as client_name, s.name as site_name, f.name || ' ' || m.name as unit, e.serial_no, e.asset_tag,
                fi.received_at, l.kind as last_kind, j.standing_outcome,
                exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as document_issued, l.at as last_at, l.accessories, l.condition, l.counterparty_name
           from last l join first_in fi on fi.job_id = l.job_id
           join service_jobs j on j.id = l.job_id join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id
           join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
           left join users au on au.id = j.assignee_user_id
          where ${scope} and (l.kind in ('received_from_client','returned_to_workshop') or l.at > $${p.push(new Date(now.getTime() - 30 * 864e5).toISOString())}::timestamptz)
          order by fi.received_at`,
        p,
      );
      const items = rows.map((r) => {
        const inLab = r.last_kind === 'received_from_client' || r.last_kind === 'returned_to_workshop';
        const stage = inLab ? labStage(r as { status: string; hold_reason: string | null }) : 'returned';
        const until = inLab ? now : new Date(r.last_at);
        const owner = stage === 'in_work' && r.assignee_name ? `Technician: ${r.assignee_name}` : NEXT_OWNER[stage];
        return { ...r, in_lab: inLab, stage, next_owner: owner, days_in_lab: Math.max(0, Math.floor((until.getTime() - new Date(r.received_at).getTime()) / 864e5)) };
      });
      return c.json({ items, stages: LAB_STAGES });
    });
  });
