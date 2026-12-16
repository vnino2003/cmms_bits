import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm } from '../core/access';
import { audit } from '../core/audit';
import { BRAND_KEY, EMPTY_CONTENT, defaultBrand, TEMPLATE_CATALOG, activeTemplate, applyTemplate, sampleModel, type BrandContent, type TemplateContent } from '../core/docTemplates';
import { providerBlock } from '../core/documents';
import { invalid, notFound } from '../http/errors';
import { clientIp, me, tx, type AppEnv } from '../http/context';
import { body } from '../http/validate';
import { pdfResponse, renderPdf } from '../pdf/render';

/*
 * docs/33 — company-maintained document content. Publishing makes a NEW revision (append-only table, enforced by a
 * trigger); nothing already issued changes. Preview renders SAMPLE data with the proposed content and stores nothing.
 */

const KEYS = new Set([BRAND_KEY, ...TEMPLATE_CATALOG.map((t) => t.key)]);
const MAX_LOGO = 400 * 1024;
const keyParam = (c: { req: { param: (n: string) => string | undefined } }) => {
  const k = c.req.param('key') ?? '';
  if (!KEYS.has(k)) throw notFound('Template');
  return k;
};

const brandSchema = z.object({
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1f6b2a'),
  tagline: z.string().trim().max(120),
  logo: z.object({ mime: z.enum(['image/png', 'image/jpeg']), data: z.string().max(Math.ceil((MAX_LOGO * 4) / 3) + 8) }).nullable(),
});
const contentSchema = z.object({
  extra_statements: z.array(z.string().trim().min(1).max(400)).max(8),
  form_ref: z.string().trim().max(60),
  footer_note: z.string().trim().max(160),
});

function checkBrand(raw: unknown): BrandContent {
  const b = brandSchema.parse(raw);
  if (b.logo) {
    const buf = Buffer.from(b.logo.data, 'base64');
    const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (!buf.length || buf.length > MAX_LOGO) throw invalid('The logo must be a PNG or JPEG of at most 400 KB');
    if ((b.logo.mime === 'image/png' && !png) || (b.logo.mime === 'image/jpeg' && !jpg)) throw invalid('The logo file is not a valid PNG or JPEG image');
  }
  return b;
}

function checkContent(raw: unknown): TemplateContent {
  const c = contentSchema.parse(raw);
  // Accreditation and certification statements come only from the recorded accreditation scope (docs/14): a typed
  // statement could claim a scope the company does not hold.
  if (c.extra_statements.some((x) => /accredit|certified to|iso\/iec 17025|iso 17025/i.test(x)))
    throw invalid('Accreditation statements are printed by the system from the recorded scope only. Remove that wording.');
  return c;
}

const parseFor = (key: string, raw: unknown) => (key === BRAND_KEY ? checkBrand(raw) : checkContent(raw));

export const docTemplateRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    requirePerm(me(c), 'settings.manage');
    return tx(c, async (q) => {
      const rows = await q.query<{ template_key: string; revision: number; note: string; created_at: Date; created_by_name: string }>(
        `select t.template_key, t.revision, t.note, t.created_at, u.full_name as created_by_name
           from document_template_revisions t join users u on u.id = t.created_by order by t.template_key, t.revision desc`,
      );
      const history = (key: string) => rows.filter((r) => r.template_key === key).map(({ template_key: _k, ...r }) => r);
      const brand = await activeTemplate<BrandContent>(q, BRAND_KEY);
      const templates = [];
      for (const t of TEMPLATE_CATALOG) {
        const a = await activeTemplate(q, t.key);
        templates.push({ ...t, revision: a?.revision ?? 0, content: a?.content ?? EMPTY_CONTENT, history: history(t.key) });
      }
      return c.json({ brand: { revision: brand?.revision ?? 0, content: brand?.content ?? defaultBrand(), history: history(BRAND_KEY) }, templates, provider: await providerBlock(q) });
    });
  })
  .get('/:key/revisions/:rev', async (c) => {
    requirePerm(me(c), 'settings.manage');
    const key = keyParam(c);
    const rev = Number(c.req.param('rev'));
    return tx(c, async (q) => {
      const [r] = await q.query('select revision, content, note, created_at from document_template_revisions where template_key = $1 and revision = $2', [key, rev]);
      if (!r) throw notFound('Template revision');
      return c.json(r);
    });
  })
  .post('/:key', async (c) => {
    const u = me(c);
    requirePerm(u, 'settings.manage');
    const key = keyParam(c);
    if (!KEYS.has(key)) throw notFound('Template');
    const b = await body(c, z.object({ content: z.unknown(), note: z.string().trim().min(5, 'Say what changed and why (at least 5 characters)').max(500) }));
    const content = parseFor(key, b.content);
    return tx(c, async (q) => {
      await q.query('select pg_advisory_xact_lock(hashtext($1))', [`doc-template:${key}`]);
      const [{ next }] = (await q.query<{ next: number }>('select coalesce(max(revision), 0) + 1 as next from document_template_revisions where template_key = $1', [key])) as [{ next: number }];
      await q.query('insert into document_template_revisions (template_key, revision, content, note, created_by) values ($1,$2,$3,$4,$5)', [key, next, JSON.stringify(content), b.note, u.id]);
      // The audit keeps what changed but not the logo bytes.
      const logged = key === BRAND_KEY ? { ...(content as BrandContent), logo: (content as BrandContent).logo ? '(image)' : null } : content;
      await audit(q, u.id, 'document_template.published', 'document_template', null, null, { key, revision: next, note: b.note, content: logged }, clientIp(c));
      return c.json({ key, revision: next }, 201);
    });
  })
  .post('/:key/preview', async (c) => {
    requirePerm(me(c), 'settings.manage');
    const key = keyParam(c);
    if (!KEYS.has(key)) throw notFound('Template');
    const b = await body(c, z.object({ content: z.unknown().optional(), brand: z.unknown().optional(), long: z.boolean().optional() }));
    return tx(c, async (q) => {
      const brand = key === BRAND_KEY && b.content !== undefined ? checkBrand(b.content) : b.brand !== undefined ? checkBrand(b.brand) : ((await activeTemplate<BrandContent>(q, BRAND_KEY))?.content ?? defaultBrand());
      const sampleKey = key === BRAND_KEY ? 'CAL-TPL' : key;
      const content = key !== BRAND_KEY && b.content !== undefined ? checkContent(b.content) : key !== BRAND_KEY ? ((await activeTemplate(q, key))?.content ?? EMPTY_CONTENT) : null;
      const model = { ...sampleModel(sampleKey, !!b.long), provider: await providerBlock(q) };
      const pdf = await renderPdf(applyTemplate(model, brand, content ? { revision: 0, content } : null, sampleKey));
      return pdfResponse(pdf, `${sampleKey}-preview.pdf`);
    });
  });
