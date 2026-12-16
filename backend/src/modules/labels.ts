import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { z } from 'zod';
import { jobLifecycle, SERVICE_TYPE_LABEL, type ServiceType } from '@bsp/shared';
import { assertInScope, canReadEquipment, canReadOffice, has, isProvider, ownJobsSql, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { getSettings } from '../core/settings';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, param, text, uuid } from '../http/validate';
import { pdfSafe } from '../pdf/render';

/*
 * docs/31 — QR identification of registered client equipment.
 *  - The label identifies the PHYSICAL UNIT (many jobs over time), by a permanent random code: `label_code`
 *    (8 characters, Crockford base32, shown as "EQ K7M2-Q9XA"). Ordinary equipment edits never change it.
 *  - The QR holds only `BITS1:EQ:<code>`: no link, no credential, no client detail, no result.
 *  - Identifiers other parties already put on the unit (the hospital's own QR or asset sticker) can be MAPPED and are
 *    matched only exactly, to resolve the unit; any scanned text, URLs included, is data and never opened as a link.
 *  - Every scan lookup applies the session, the permissions and the client scope; a technician resolves only units of
 *    their own jobs. A scan never starts a job, switches equipment, records a result or completes work.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U
export const newLabelCode = () => [...randomBytes(8)].map((b) => ALPHABET[b % 32]).join('');
export const PAYLOAD_PREFIX = 'BITS1:EQ:';
export const payloadOf = (code: string) => `${PAYLOAD_PREFIX}${code}`;
export const displayCode = (code: string) => `EQ ${code.slice(0, 4)}-${code.slice(4)}`;

/** Our own code, from the QR payload or typed by hand ("EQ K7M2-Q9XA", "k7m2q9xa"); null for anything else. */
export function parseOwnCode(raw: string): string | null {
  const t = raw.trim().toUpperCase();
  const m = /^BITS1:EQ:([0-9A-Z]{8})$/.exec(t) ?? /^(?:EQ[\s-]*)?([0-9A-HJKMNP-TV-Z]{4})[\s-]?([0-9A-HJKMNP-TV-Z]{4})$/.exec(t);
  if (!m) return null;
  const code = (m[2] ? m[1]! + m[2] : m[1]!).replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(code) ? code : null;
}

const office = (u: CurrentUser) => has(u, 'custody.manage') || has(u, 'jobs.assign') || has(u, 'jobs.close');

type Unit = { id: string; client_org_id: string; site_id: string; label_code: string | null; serial_no: string; asset_tag: string; manufacturer: string; model: string; category: string; client_name: string; site_name: string; department_name: string | null; status: string };
const UNIT_SQL = `select e.id, e.client_org_id, e.site_id, e.label_code, e.serial_no, e.asset_tag, f.name as manufacturer, m.name as model, m.category, o.name as client_name, s.name as site_name, d.name as department_name, e.status
       from client_equipment e join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id join client_orgs o on o.id = e.client_org_id join sites s on s.id = e.site_id
       left join departments d on d.id = e.department_id`;

/** The unit's code, issued once (idempotent; concurrent issuers keep the first). */
async function ensureCode(q: Queryable, equipmentId: string): Promise<string> {
  // 32^8 ≈ 1.1e12 codes: a collision is not retried inside the transaction (the unique index refuses it; the caller retries).
  const [r] = await q.query<{ label_code: string }>(`update client_equipment set label_code = coalesce(label_code, $2) where id = $1 returning label_code`, [equipmentId, newLabelCode()]);
  if (!r?.label_code) throw notFound('Equipment');
  return r.label_code;
}

/** The printed lines of a label (no client name, no results; the code is also printed for typing by hand). */
const labelLines = (u: Unit) => ({
  code: displayCode(u.label_code!),
  model: `${u.manufacturer} ${u.model}`,
  serial: `SN ${u.serial_no}`,
  tag: u.asset_tag ? `Asset ${u.asset_tag}` : '',
});

const MM = 72 / 25.4;
const LAYOUTS = {
  single_50x30: { pageW: 50, pageH: 30, cols: 1, rows: 1, left: 0, top: 0, w: 50, h: 30, gapX: 0, gapY: 0 },
  // A4 sheet of 24 labels, 3 × 8 at 63.5 × 33.9 mm (common office label sheets).
  sheet_a4_3x8: { pageW: 210, pageH: 297, cols: 3, rows: 8, left: 7.2, top: 12.9, w: 63.5, h: 33.9, gapX: 2.5, gapY: 0 },
} as const;
type Layout = keyof typeof LAYOUTS;

async function labelsPdf(units: Unit[], layout: Layout, provider: string): Promise<Buffer> {
  const L = LAYOUTS[layout];
  const doc = new PDFDocument({ size: [L.pageW * MM, L.pageH * MM], margin: 0, autoFirstPage: false, info: { Title: `Equipment labels (${units.length})`, Producer: 'BITS Biomedical CMMS' } });
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const perPage = L.cols * L.rows;
  units.forEach((u, i) => {
    if (i % perPage === 0) doc.addPage();
    const slot = i % perPage;
    const x = (L.left + (slot % L.cols) * (L.w + L.gapX)) * MM;
    const y = (L.top + Math.floor(slot / L.cols) * (L.h + L.gapY)) * MM;
    const w = L.w * MM;
    const h = L.h * MM;
    const pad = 2 * MM;
    // QR: square on the left, with its own quiet zone (2 modules).
    const qr = QRCode.create(payloadOf(u.label_code!), { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    // The QR takes at most ~42% of the width so the text column stays readable on the small 50 × 30 mm label.
    const qrSide = Math.min(h - 2 * pad, w * 0.42);
    const cell = qrSide / (n + 4);
    const qy = y + (h - qrSide) / 2;
    doc.save().fillColor('#000');
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.data[r * n + c]) doc.rect(x + pad + (c + 2) * cell, qy + (r + 2) * cell, cell + 0.05, cell + 0.05).fill();
    doc.restore();
    const tx = x + pad + qrSide + 1.2 * MM;
    const tw = w - (tx - x) - pad;
    const lines = labelLines(u);
    // One line each, cut with an ellipsis rather than wrapped (nothing may overflow the label).
    const line = (t: string, font: string, size: number, yy: number, color = '#000') =>
      doc.font(font).fontSize(size).fillColor(color).text(pdfSafe(t), tx, yy, { width: tw, height: size * 1.25, lineBreak: false, ellipsis: true });
    const small = layout === 'single_50x30';
    let ty = y + pad + 0.3 * MM;
    line(provider, 'Helvetica', small ? 5 : 5.5, ty, '#444');
    ty += 2.6 * MM;
    line(lines.code, 'Helvetica-Bold', small ? 7.6 : 9, ty);
    ty += (small ? 3.4 : 4) * MM;
    line(lines.model, 'Helvetica', small ? 5.6 : 6.3, ty);
    ty += 2.6 * MM;
    line(lines.serial, 'Helvetica-Bold', small ? 5.8 : 6.3, ty);
    ty += 2.6 * MM;
    if (lines.tag) line(lines.tag, 'Helvetica', small ? 5.4 : 6, ty);
    line('Service ID · scan in the BITS app', 'Helvetica', 4.4, y + h - pad - 1.6 * MM, '#555');
  });
  doc.end();
  return done;
}

async function loadUnits(q: Queryable, u: CurrentUser, ids: string[]): Promise<Unit[]> {
  const rows = await q.query<Unit>(`${UNIT_SQL} where e.id = any($1::uuid[]) order by o.name, s.name, f.name, m.name, e.serial_no`, [ids]);
  if (rows.length !== new Set(ids).size) throw notFound('Equipment');
  for (const r of rows) assertInScope(u, r, 'Equipment');
  return rows;
}

type JobRow = { id: string; number: string; service_type: string; service_location: string; status: string; assignee_name: string | null; assignee_user_id: string | null; planned_date: string | null; issued: boolean; outcome: string | null; request_number: string };

export const labelRoutes = new Hono<AppEnv>()
  /** The unit's label: code (issued on first view by the office), QR SVG, printed lines, print history, mapped identifiers. */
  .get('/equipment/:id', async (c) => {
    const u = me(c);
    if (!isProvider(u)) throw notFound();
    const id = param(c, 'id');
    return tx(c, async (q) => {
      const [e] = await loadUnits(q, u, [id]);
      if (!(await canReadEquipment(q, u, id))) throw notFound('Equipment');
      if (!e!.label_code && office(u)) e!.label_code = await ensureCode(q, id);
      const prints = await q.query(`select p.id, p.printed_at, p.layout, p.reprint, p.reason, us.full_name as printed_by from equipment_label_prints p join users us on us.id = p.printed_by where p.equipment_id = $1 order by p.printed_at desc`, [id]);
      const external = await q.query(`select x.id, x.scheme, x.value, x.note, x.created_at, us.full_name as created_by from equipment_external_ids x join users us on us.id = x.created_by where x.equipment_id = $1 and x.removed_at is null order by x.created_at`, [id]);
      const svg = e!.label_code ? await QRCode.toString(payloadOf(e!.label_code), { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }) : null;
      return c.json({ code: e!.label_code, display: e!.label_code ? displayCode(e!.label_code) : null, payload: e!.label_code ? payloadOf(e!.label_code) : null, svg, lines: e!.label_code ? labelLines(e!) : null, prints, external, can_print: office(u) });
    });
  })
  /**
   * Print labels (one unit or a batch) as a PDF. Codes are issued if missing. A unit printed before is a REPRINT and
   * needs a reason (one reason covers the batch); every print is recorded and audited.
   */
  .post('/print', async (c) => {
    const u = me(c);
    if (!office(u)) throw forbidden('Only office staff print equipment labels');
    const input = await body(c, z.object({ equipment_ids: z.array(uuid).min(1).max(240), layout: z.enum(['single_50x30', 'sheet_a4_3x8']), reason: text(500).default(''), preview: z.boolean().default(false) }));
    const pdf = await tx(c, async (q) => {
      const units = await loadUnits(q, u, input.equipment_ids);
      const inactive = units.filter((x) => x.status === 'inactive');
      if (inactive.length) throw conflict(`${inactive.map((x) => x.serial_no).join(', ')}: inactive units get no new label`);
      for (const x of units) if (!x.label_code) x.label_code = await ensureCode(q, x.id);
      const printed = await q.query<{ equipment_id: string }>(`select distinct equipment_id from equipment_label_prints where equipment_id = any($1::uuid[])`, [units.map((x) => x.id)]);
      const reprints = new Set(printed.map((p) => p.equipment_id));
      if (!input.preview && reprints.size && input.reason.trim().length < 5) throw invalid(`${reprints.size} of these units already have a printed label: say why they are reprinted (e.g. damaged, unreadable)`, { reason: 'Required for a reprint' });
      const provider = (await getSettings(q)).provider_name;
      const file = await labelsPdf(units, input.layout, provider);
      if (!input.preview) {
        const batch = randomUUID();
        for (const x of units)
          await q.query(`insert into equipment_label_prints (equipment_id, client_org_id, label_code, batch_id, layout, reprint, reason, printed_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [x.id, x.client_org_id, x.label_code, batch, input.layout, reprints.has(x.id), reprints.has(x.id) ? input.reason.trim() : '', u.id]);
        for (const org of new Set(units.map((x) => x.client_org_id)))
          await audit(q, u.id, 'equipment.labels_printed', 'equipment', units.find((x) => x.client_org_id === org)!.id, org, { batch_id: batch, layout: input.layout, units: units.filter((x) => x.client_org_id === org).map((x) => ({ id: x.id, code: x.label_code, reprint: reprints.has(x.id) })), reason: input.reason.trim() }, clientIp(c));
      }
      return file;
    });
    return new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="equipment-labels-${input.equipment_ids.length}.pdf"`, 'content-security-policy': "default-src 'none'" } });
  })
  /** Map an identifier already on the unit (exact text). Office only; one active owner per client and value. */
  .post('/equipment/:id/external', async (c) => {
    const u = me(c);
    if (!office(u)) throw forbidden('Only office staff map identifiers');
    const id = param(c, 'id');
    const input = await body(c, z.object({ scheme: z.enum(['hospital_qr', 'hospital_asset_tag', 'manufacturer_udi', 'other']), value: z.string().trim().min(3).max(500), note: text(500).default('') }));
    return tx(c, async (q) => {
      const [e] = await loadUnits(q, u, [id]);
      if (parseOwnCode(input.value)) throw invalid('That is a BITS label code; it already identifies its unit');
      const [taken] = await q.query<{ equipment_id: string }>(`select equipment_id from equipment_external_ids where client_org_id = $1 and value = $2 and removed_at is null`, [e!.client_org_id, input.value]);
      if (taken) throw conflict(taken.equipment_id === id ? 'This identifier is already mapped to this unit' : 'This identifier is already mapped to another unit of this client');
      const [x] = await q.query<{ id: string }>(`insert into equipment_external_ids (equipment_id, client_org_id, scheme, value, note, created_by) values ($1,$2,$3,$4,$5,$6) returning id`, [id, e!.client_org_id, input.scheme, input.value, input.note, u.id]);
      await audit(q, u.id, 'equipment.external_id_added', 'equipment', id, e!.client_org_id, input, clientIp(c));
      return c.json({ id: x!.id }, 201);
    });
  })
  .post('/external/:xid/remove', async (c) => {
    const u = me(c);
    if (!office(u)) throw forbidden('Only office staff map identifiers');
    const xid = param(c, 'xid');
    return tx(c, async (q) => {
      const [x] = await q.query<{ id: string; equipment_id: string; client_org_id: string; site_id: string }>(`select x.id, x.equipment_id, x.client_org_id, e.site_id from equipment_external_ids x join client_equipment e on e.id = x.equipment_id where x.id = $1 and x.removed_at is null`, [xid]);
      if (!x) throw notFound('Identifier');
      assertInScope(u, x, 'Equipment');
      await q.query(`update equipment_external_ids set removed_at = $2, removed_by = $3 where id = $1`, [xid, svc(c).now(), u.id]);
      await audit(q, u.id, 'equipment.external_id_removed', 'equipment', x.equipment_id, x.client_org_id, { external_id: xid }, clientIp(c));
      return c.json({ ok: true });
    });
  });

/**
 * docs/31: resolve a scanned or typed code to a unit and the jobs the viewer may open on it. With `job_id`, also says
 * whether the unit is the job's unit (match / mismatch). Reads only: nothing is started, switched or recorded except a
 * job event noting the identity check when it is made from within the viewer's own open job.
 */
export const scanRoutes = new Hono<AppEnv>().post('/resolve', async (c) => {
  const u = me(c);
  if (!isProvider(u)) throw notFound();
  const input = await body(c, z.object({ text: z.string().max(2000), job_id: uuid.optional(), via: z.enum(['camera', 'typed']).default('camera') }));
  const raw = input.text.trim();
  if (!raw) throw invalid('Nothing was read: scan again or type the code');
  return tx(c, async (q) => {
    const own = parseOwnCode(raw);
    const params: unknown[] = [];
    let where: string;
    let how: 'label' | 'external' | 'serial_or_tag';
    if (own) {
      params.push(own);
      where = 'e.label_code = $1';
      how = 'label';
    } else {
      // Not our code: an identifier mapped from the client's own label (exact), or — typed only — a serial/asset tag.
      params.push(raw);
      where = `e.id in (select x.equipment_id from equipment_external_ids x where x.value = $1 and x.removed_at is null)`;
      how = 'external';
      if (input.via === 'typed') {
        where = `(${where} or lower(e.serial_no) = lower($1) or (e.asset_tag <> '' and lower(e.asset_tag) = lower($1)))`;
        how = 'serial_or_tag';
      }
    }
    const candidates = await q.query<Unit>(`${UNIT_SQL} where ${where} and ${scopeClause(u, params, 'e.client_org_id', 'e.site_id')} order by e.serial_no limit 10`, params);
    const visible: Unit[] = [];
    for (const e of candidates) if (await canReadEquipment(q, u, e.id)) visible.push(e);
    const looksLikeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
    let expected: { id: string; number: string; equipment_id: string; serial_no: string; model: string } | null = null;
    if (input.job_id) {
      const jp: unknown[] = [input.job_id];
      const [j] = await q.query<{ id: string; number: string; equipment_id: string; serial_no: string; model: string; client_org_id: string; site_id: string }>(
        `select j.id, j.number, j.equipment_id, e.serial_no, f.name || ' ' || m.name as model, j.client_org_id, j.site_id from service_jobs j join client_equipment e on e.id = j.equipment_id join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id
          where j.id = $1 and (${canReadOffice(u) ? 'true' : ownJobsSql(u, jp)})`,
        jp,
      );
      if (!j) throw notFound('Job');
      assertInScope(u, j, 'Job');
      expected = j;
    }
    if (!visible.length) {
      const message = looksLikeUrl
        ? 'This is a link or code from another system that is not mapped to any unit you can open. It was not opened.'
        : own
          ? canReadOffice(u) ? 'No registered unit has this label code.' : 'This code does not match a unit in your jobs.'
          : canReadOffice(u) ? 'Unknown code: it is not a BITS label and not mapped to a unit. Map it on the unit’s page if it is the client’s own label.' : 'This code does not match a unit in your jobs.';
      return c.json({ result: 'none', how, message, expected, match: expected ? false : null });
    }
    if (visible.length > 1) return c.json({ result: 'several', how, units: visible.map((e) => ({ id: e.id, serial_no: e.serial_no, model: `${e.manufacturer} ${e.model}`, client_name: e.client_name, site_name: e.site_name })), message: 'Several units match what was typed: choose the right one.', expected, match: null });
    const e = visible[0]!;
    const jp: unknown[] = [e.id];
    const ownSql = canReadOffice(u) ? 'true' : ownJobsSql(u, jp);
    const jobs = await q.query<JobRow>(
      `select j.id, j.number, j.service_type, j.service_location, j.status, au.full_name as assignee_name, j.assignee_user_id, to_char(v.planned_date, 'YYYY-MM-DD') as planned_date, r.number as request_number,
              exists (select 1 from documents d where d.job_id = j.id and d.status = 'issued' and d.kind in ('calibration_certificate','test_report','service_report')) as issued,
              (select w.outcome from work_results w where w.job_id = j.id order by w.version desc limit 1) as outcome
         from service_jobs j join service_requests r on r.id = j.request_id left join users au on au.id = j.assignee_user_id left join visits v on v.id = j.visit_id
        where j.equipment_id = $1 and j.status not in ('closed','closed_with_exception','cancelled') and ${ownSql} order by v.planned_date nulls last, j.number`,
      jp,
    );
    const match = expected ? expected.equipment_id === e.id : null;
    if (expected && has(u, 'jobs.work')) {
      const [jj] = await q.query<{ client_org_id: string }>('select client_org_id from service_jobs where id = $1', [expected.id]);
      await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,$4,$5,false)`, [
        expected.id, jj!.client_org_id, u.id, match ? 'unit_scan_matched' : 'unit_scan_mismatch',
        match ? `Unit identity confirmed by ${input.via === 'camera' ? 'scan' : 'typed code'} (SN ${e.serial_no})` : `Scanned unit SN ${e.serial_no} is NOT this job's unit (SN ${expected.serial_no})`,
      ]);
    }
    return c.json({
      result: 'unit', how, expected, match,
      unit: { id: e.id, code: e.label_code ? displayCode(e.label_code) : null, serial_no: e.serial_no, asset_tag: e.asset_tag, model: `${e.manufacturer} ${e.model}`, category: e.category, client_name: e.client_name, site_name: e.site_name, department_name: e.department_name, status: e.status },
      jobs: jobs.map((j) => ({ id: j.id, number: j.number, service: SERVICE_TYPE_LABEL[j.service_type as ServiceType] ?? j.service_type, service_location: j.service_location, status: j.status, lifecycle: jobLifecycle(j.status, { issued: j.issued, outcome: j.outcome }).label, assignee_name: j.assignee_name, mine: j.assignee_user_id === u.id, planned_date: j.planned_date, request_number: j.request_number })),
      message: jobs.length ? null : canReadOffice(u) ? 'No open job on this unit.' : 'No open job of yours on this unit.',
    });
  });
});
