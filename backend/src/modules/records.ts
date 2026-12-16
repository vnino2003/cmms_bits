import { renderDoc } from '../core/docTemplates';
import { Hono } from 'hono';
import { z } from 'zod';
import { SERVICE_TYPES } from '@bsp/shared';
import { assertInScope, canReadComplaints, canReadJob, canReadOffice, canReadQuotations, canReadReceipts, canReadRequests, has, hasAuthority, inScope, isProvider, ownJobsSql, requirePerm, requireRead, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { buildQuotationModel } from '../core/documents';
import { readStored, saveFile } from '../core/files';
import type { Queryable } from '../db/types';
import { conflict, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';

import { MAIN_DOC_KINDS, deliveryInfo, deliveryQueue } from './deliveries';

/* ------------------------------------------------------------------ files */

const OWNER_KINDS = ['request', 'job', 'quotation_revision', 'instrument_certificate', 'receipt', 'complaint', 'completion_form', 'unit_movement'] as const;
type OwnerKind = (typeof OWNER_KINDS)[number];

/** Resolves who owns an attachment target and whether the caller may attach to it. */
async function ownerContext(q: Queryable, u: CurrentUser, kind: OwnerKind, id: string): Promise<{ client_org_id: string | null; site_id: string | null; canAttach: boolean }> {
  const one = async (sql: string) => (await q.query<{ client_org_id: string | null; site_id: string | null; assignee_user_id?: string | null }>(sql, [id]))[0];
  let row;
  switch (kind) {
    case 'request':
      row = await one('select client_org_id, site_id from service_requests where id = $1');
      if (!row) break;
      return { ...row, canAttach: isProvider(u) ? has(u, 'requests.manage') : hasAuthority(u, 'requester', row.site_id) };
    case 'job':
      row = await one('select client_org_id, site_id, assignee_user_id from service_jobs where id = $1');
      if (!row) break;
      return { client_org_id: row.client_org_id, site_id: row.site_id, canAttach: isProvider(u) && (row.assignee_user_id === u.id || has(u, 'jobs.assign') || has(u, 'jobs.review')) };
    case 'quotation_revision':
      row = await one('select qr.client_org_id, r.site_id from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join service_requests r on r.id = qt.request_id where qr.id = $1');
      if (!row) break;
      return { ...row, canAttach: isProvider(u) ? has(u, 'quotations.manage') : hasAuthority(u, 'approver', row.site_id) };
    case 'receipt':
      row = await one('select r.client_org_id, j.site_id from receipts r join service_jobs j on j.id = r.job_id where r.id = $1');
      if (!row) break;
      return { ...row, canAttach: isProvider(u) && (has(u, 'custody.manage') || has(u, 'jobs.close')) };
    case 'completion_form': {
      // Signed completion scans: custody/closure staff, coordinators, or the technician assigned to a listed job.
      row = await one('select client_org_id, site_id from completion_forms where id = $1');
      if (!row) break;
      const [assigned] = await q.query('select 1 from completion_form_jobs fj join service_jobs j on j.id = fj.job_id where fj.form_id = $1 and j.assignee_user_id = $2', [id, u.id]);
      return { ...row, canAttach: isProvider(u) && (has(u, 'custody.manage') || has(u, 'jobs.close') || has(u, 'jobs.assign') || (Boolean(assigned) && has(u, 'jobs.work'))) };
    }
    case 'complaint':
      row = await one('select client_org_id, null::uuid as site_id from complaints where id = $1');
      if (!row) break;
      return { ...row, canAttach: true };
    case 'unit_movement': {
      // Signed pickup / delivery hand-over: the assigned collector or office staff managing movements.
      const [m] = await q.query<{ client_org_id: string; site_id: string; collector_user_id: string | null }>('select client_org_id, site_id, collector_user_id from unit_movements where id = $1', [id]);
      if (!m || !isProvider(u)) break;
      return { client_org_id: m.client_org_id, site_id: m.site_id, canAttach: m.collector_user_id === u.id || has(u, 'custody.manage') || has(u, 'jobs.assign') };
    }
    case 'instrument_certificate': {
      const [ct] = await q.query('select 1 from instrument_certificates where id = $1', [id]);
      if (!ct || !isProvider(u)) break;
      return { client_org_id: null, site_id: null, canAttach: has(u, 'instruments.manage') };
    }
  }
  throw notFound('Record');
}

/** Provider-side read rule for a file, decided by the record that owns it. */
async function providerMayReadOwner(q: Queryable, u: CurrentUser, ownerKind: string, ownerId: string): Promise<boolean> {
  switch (ownerKind) {
    case 'job':
      return canReadJob(q, u, ownerId);
    case 'document': {
      const [d] = await q.query<{ job_id: string | null; quotation_revision_id: string | null }>('select job_id, quotation_revision_id from documents where id = $1', [ownerId]);
      if (!d) return false;
      if (d.quotation_revision_id) return canReadQuotations(u);
      if (canReadOffice(u)) return true;
      if (d.job_id) return canReadJob(q, u, d.job_id);
      // A custody slip is issued once per hand-over and linked to its job(s) through the "slip issued" job event:
      // whoever may read one of those jobs (the assigned technician, the collector's job) may open the slip.
      const jobs = await q.query<{ job_id: string }>(`select distinct job_id from job_events where kind = 'slip_issued' and data->>'document_id' = $1`, [ownerId]);
      for (const j of jobs) if (await canReadJob(q, u, j.job_id)) return true;
      // The collector of a pickup/delivery for one of those jobs sees the slip of the hand-over they made.
      if (!jobs.length) return false;
      const [col] = await q.query(
        `select 1 from unit_movement_jobs mj join unit_movements m on m.id = mj.movement_id where mj.job_id = any($1::uuid[]) and m.collector_user_id = $2 limit 1`,
        [jobs.map((j) => j.job_id), u.id],
      );
      return Boolean(col);
    }
    case 'request': {
      if (canReadRequests(u)) return true;
      const params: unknown[] = [ownerId];
      const [own] = await q.query(`select 1 from service_jobs j where j.request_id = $1 and ${ownJobsSql(u, params)} limit 1`, params);
      return Boolean(own);
    }
    case 'quotation_revision':
      return canReadQuotations(u);
    case 'receipt': {
      if (canReadReceipts(u)) return true;
      const [r] = await q.query<{ job_id: string }>('select job_id from receipts where id = $1', [ownerId]);
      return r ? canReadJob(q, u, r.job_id) : false;
    }
    case 'completion_form': {
      if (canReadReceipts(u) || has(u, 'jobs.read_all')) return true;
      const params: unknown[] = [ownerId];
      const [own] = await q.query(`select 1 from completion_form_jobs fj join service_jobs j on j.id = fj.job_id where fj.form_id = $1 and ${ownJobsSql(u, params)} limit 1`, params);
      return Boolean(own);
    }
    case 'complaint':
      return canReadComplaints(u);
    case 'unit_movement': {
      if (has(u, 'custody.manage') || has(u, 'jobs.assign') || has(u, 'jobs.read_all')) return true;
      const [m] = await q.query('select 1 from unit_movements where id = $1 and collector_user_id = $2', [ownerId, u.id]);
      return Boolean(m);
    }
    case 'instrument_certificate':
      return true; // every technician needs the certificates of the instruments they use
    case 'inquiry':
      return has(u, 'requests.manage');
    case 'account_application':
      return has(u, 'clients.manage');
    default:
      return canReadOffice(u);
  }
}

export const fileRoutes = new Hono<AppEnv>()
  .post('/', async (c) => {
    const u = me(c);
    const form = await c.req.parseBody();
    const file = form.file;
    const ownerKind = String(form.owner_kind ?? '') as OwnerKind;
    const ownerId = String(form.owner_id ?? '');
    const kind = String(form.kind ?? 'attachment').slice(0, 50);
    if (!(file instanceof File)) throw invalid('Attach a file');
    if (!OWNER_KINDS.includes(ownerKind) || !uuid.safeParse(ownerId).success) throw invalid('Unknown attachment target');
    // Original instrument output belongs to a job; it is evidence, never an import.
    if (kind === 'instrument_output' && ownerKind !== 'job') throw invalid('Instrument output is attached to a job');
    const buf = Buffer.from(await file.arrayBuffer());
    return tx(c, async (q) => {
      const ctx = await ownerContext(q, u, ownerKind, ownerId);
      if (ctx.client_org_id) assertInScope(u, { client_org_id: ctx.client_org_id, site_id: ctx.site_id });
      if (!ctx.canAttach) throw forbidden('You cannot attach files here');
      // Provider staff uploads are internal supporting files: there is no "visible to client" choice (docs/22).
      // Sharing one is a deliberate send (a ticked file in an outgoing message). The two client-provided evidence
      // kinds keep their former classification (signed PO, signed receipt); client accounts' own uploads too.
      const visibility = !isProvider(u) ? 'client' : ownerKind === 'quotation_revision' || ownerKind === 'receipt' ? 'client' : 'internal';
      const saved = await saveFile(q, svc(c).config.uploadDir, buf, { client_org_id: ctx.client_org_id, owner_kind: ownerKind, owner_id: ownerId, visibility, kind, original_name: file.name, uploaded_by: u.id, allowTextOutput: kind === 'instrument_output' });
      if (ownerKind === 'instrument_certificate') await q.query('update instrument_certificates set file_id = $2 where id = $1 and file_id is null', [ownerId, saved.id]);
      await audit(q, u.id, 'file.uploaded', ownerKind, ownerId, ctx.client_org_id, { file_id: saved.id, sha256: saved.sha256, kind, visibility }, clientIp(c));
      return c.json({ id: saved.id, sha256: saved.sha256 }, 201);
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { row, data } = await tx(c, async (q) => {
      const [f] = await q.query<{ client_org_id: string | null; visibility: string; storage_name: string; mime: string; original_name: string; removed_at: Date | null; owner_kind: string; owner_id: string }>('select * from files where id = $1', [id]);
      if (!f) throw notFound('File');
      if (!isProvider(u)) {
        if (!f.client_org_id || f.visibility !== 'client' || f.removed_at) throw notFound('File');
        // Site-level check through the owning record.
        let siteId: string | null = null;
        if (f.owner_kind === 'document') siteId = (await q.query<{ site_id: string; status: string }>('select site_id from documents where id = $1', [f.owner_id]))[0]?.site_id ?? null;
        else if (OWNER_KINDS.includes(f.owner_kind as OwnerKind)) siteId = (await ownerContext(q, u, f.owner_kind as OwnerKind, f.owner_id)).site_id;
        if (!inScope(u, { client_org_id: f.client_org_id, site_id: siteId })) throw notFound('File');
      } else {
        if (f.client_org_id && !inScope(u, { client_org_id: f.client_org_id })) throw notFound('File');
        // Provider staff read a file only when they may read the record it belongs to (docs/16).
        // Refused like a missing file, so its existence is not disclosed.
        if (!(await providerMayReadOwner(q, u, f.owner_kind, f.owner_id))) throw notFound('File');
      }
      // Unverified public uploads: only the staff who handle that intake.
      if (f.owner_kind === 'inquiry' && !has(u, 'requests.manage')) throw notFound('File');
      if (f.owner_kind === 'account_application' && !has(u, 'clients.manage')) throw notFound('File');
      return { row: f, data: readStored(svc(c).config.uploadDir, f.storage_name) };
    });
    // Text exports are always downloaded, never rendered in the browser.
    const disposition = c.req.query('download') || row.mime.startsWith('text/') ? 'attachment' : 'inline';
    return new Response(new Uint8Array(data), {
      headers: {
        'content-type': row.mime,
        'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
        'content-security-policy': row.mime === 'application/pdf' ? "default-src 'none'" : "default-src 'none'; img-src 'self'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  })
  .post('/:id/remove', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const [f] = await q.query<{ client_org_id: string | null; uploaded_by: string | null; owner_kind: string; removed_at: Date | null }>('select * from files where id = $1 for update', [id]);
      if (!f || (f.client_org_id && !inScope(u, { client_org_id: f.client_org_id }))) throw notFound('File');
      if (f.owner_kind === 'document') throw conflict('Issued document files cannot be removed; withdraw or amend the document');
      if (f.removed_at) throw conflict('Already removed');
      if (!(f.uploaded_by === u.id || has(u, 'quality.manage'))) throw forbidden('Only the uploader or the quality manager can remove a file');
      await q.query('update files set removed_at = now(), removed_by = $2, removed_reason = $3 where id = $1', [id, u.id, reason]);
      await audit(q, u.id, 'file.removed', 'file', id, f.client_org_id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });

/* ------------------------------------------------------------------ documents */

export const documentRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    const kind = c.req.query('kind') ?? '';
    const org = c.req.query('client_org_id') ?? '';
    const unit = c.req.query('equipment_id') ?? '';
    // docs/30: delivery=pending lists issued reports/certificates still to send or hand over.
    const deliveryFilter = c.req.query('delivery') ?? '';
    if ((org && !uuid.safeParse(org).success) || (unit && !uuid.safeParse(unit).success)) throw invalid('Unknown filter');
    if (!isProvider(u)) throw notFound();
    return tx(c, async (q) => {
      const params: unknown[] = [kind, org, unit];
      // Office staff see the register; a technician sees only the documents of their own jobs.
      const own = canReadOffice(u) ? 'true' : `d.job_id is not null and ${ownJobsSql(u, params)}`;
      const rows = await q.query(
        `select d.id, d.number, d.revision, d.kind, d.status, d.issued_at, d.sha256, d.file_id, d.amendment_reason, d.status_reason, d.template_key, d.template_revision,
                d.client_org_id, o.name as client_name, j.number as job_number, j.id as job_id, j.equipment_id, u.full_name as issued_by_name
           from documents d join client_orgs o on o.id = d.client_org_id left join service_jobs j on j.id = d.job_id join users u on u.id = d.issued_by
          where ($1 = '' or d.kind = $1) and ($2 = '' or d.client_org_id = nullif($2,'')::uuid) and ($3 = '' or j.equipment_id = nullif($3,'')::uuid)
            and ${own} and ${scopeClause(u, params, 'd.client_org_id', 'd.site_id')} order by d.issued_at desc limit 500`,
        params,
      );
      // Delivery state of each current main revision (e-mail sent, or a recorded hand-over/courier/other delivery).
      const pending = canReadOffice(u) ? new Map((await deliveryQueue(q, u)).map((p) => [p.id, p.delivery])) : new Map();
      const items = [];
      for (const r of rows as any[]) {
        const main = r.status === 'issued' && (MAIN_DOC_KINDS as readonly string[]).includes(r.kind);
        const delivery = pending.get(r.id) ?? (main ? await deliveryInfo(q, r.id) : null);
        if (deliveryFilter === 'pending' && !pending.has(r.id)) continue;
        items.push({ ...r, delivery, delivery_pending: pending.has(r.id) });
      }
      return c.json({ items, pending_delivery: pending.size });
    });
  })
  .post('/:id/withdraw', async (c) => {
    const u = me(c);
    requirePerm(u, 'documents.withdraw');
    const id = param(c, 'id');
    const { reason } = await body(c, z.object({ reason: reqText(2000) }));
    return tx(c, async (q) => {
      const [d] = await q.query<{ client_org_id: string; status: string; job_id: string | null; number: string }>('select * from documents where id = $1 for update', [id]);
      assertInScope(u, d, 'Document');
      if (d!.status !== 'issued') throw conflict('Only an issued document can be withdrawn');
      await q.query(`update documents set status = 'withdrawn', status_reason = $2, status_changed_by = $3, status_changed_at = now() where id = $1`, [id, reason, u.id]);
      if (d!.job_id) await q.query(`insert into job_events (job_id, client_org_id, actor_user_id, kind, note, client_visible) values ($1,$2,$3,'document_withdrawn',$4,true)`, [d!.job_id, d!.client_org_id, u.id, `${d!.number} withdrawn: ${reason}`]);
      // R10: an undecided receipt set holding this document cannot stay pending; decided sets keep their outcome.
      const sets = await q.query<{ id: string }>(
        `update receipts set status = 'withdrawn', status_reason = $2, decided_at = now() where $1 = any(document_ids) and status in ('pending','closed_without_receipt') returning id`,
        [id, `Document withdrawn: ${reason}`],
      );
      // Affected records for the quality review: the job and any closed state that relied on this document.
      const affected = d!.job_id ? await q.query(`select id, number, status from service_jobs where id = $1`, [d!.job_id]) : [];
      await audit(q, u.id, 'document.withdrawn', 'document', id, d!.client_org_id, { reason, receipt_sets_withdrawn: sets.map((s) => s.id) }, clientIp(c));
      return c.json({ ok: true, receipt_sets_withdrawn: sets.length, affected_jobs: affected });
    });
  });

export const quotationPreviewRoutes = new Hono<AppEnv>().get('/:rid/draft.pdf', async (c) => {
  const u = me(c);
  if (!isProvider(u)) throw notFound();
  requireRead(canReadQuotations(u));
  const rid = param(c, 'rid');
  const pdf = await tx(c, async (q) => {
    const [r] = await q.query<{ client_org_id: string; status: string }>('select client_org_id, status from quotation_revisions where id = $1', [rid]);
    assertInScope(u, r, 'Quotation');
    return renderDoc(q, await buildQuotationModel(q, rid, { draft: true, issuedAt: null }));
  });
  return new Response(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="quotation-draft.pdf"', 'content-security-policy': "default-src 'none'" } });
});

/* ------------------------------------------------------------------ procedures & accreditation */

/** One accredited parameter and range, exactly as on the accreditation body's scope schedule (docs/11, D3). */
const scopeItem = z.object({ parameter: reqText(200), range_text: reqText(300), cmc_text: text(300).default(''), method_text: text(300).default('') });

export const accreditationRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    if (!isProvider(me(c))) throw notFound();
    return tx(c, async (q) => {
      const scopes = await q.query<Record<string, any>>('select * from accreditation_scopes order by created_at desc');
      const items = await q.query<Record<string, any>>('select * from accreditation_scope_items order by position, created_at');
      for (const s of scopes) s.items = items.filter((i) => i.scope_id === s.id);
      return c.json({ items: scopes });
    });
  })
  /** D3: scope items a reading of this service type may claim on this date (for the technician's result form). */
  .get('/applicable', async (c) => {
    if (!isProvider(me(c))) throw notFound();
    const st = c.req.query('service_type') ?? '';
    const on = c.req.query('date') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) throw invalid('date is required (YYYY-MM-DD)');
    return tx(c, async (q) =>
      c.json({
        items: await q.query(
          `select i.id, i.parameter, i.range_text, i.cmc_text, i.method_text, s.body, s.standard, s.certificate_no
             from accreditation_scope_items i join accreditation_scopes s on s.id = i.scope_id
            where i.revoked_at is null and s.revoked_at is null and s.service_type = $1 and s.valid_from <= $2 and s.valid_until >= $2
            order by s.body, i.position, i.parameter`,
          [st, on],
        ),
      }),
    );
  })
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'quality.manage');
    const input = await body(
      c,
      z.object({
        body: reqText(200),
        standard: reqText(100),
        certificate_no: reqText(100),
        service_type: z.enum(SERVICE_TYPES),
        scope_text: reqText(4000),
        valid_from: isoDate,
        valid_until: isoDate,
        statement: reqText(500),
        evidence_file_id: uuid.nullable().default(null),
        items: z.array(scopeItem).max(300).default([]),
      }),
    );
    if (input.valid_until < input.valid_from) throw invalid('Valid until is before valid from');
    return tx(c, async (q) => {
      const [row] = await q.query<{ id: string }>(
        `insert into accreditation_scopes (body, standard, certificate_no, service_type, scope_text, valid_from, valid_until, statement, evidence_file_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [input.body, input.standard, input.certificate_no, input.service_type, input.scope_text, input.valid_from, input.valid_until, input.statement, input.evidence_file_id, u.id],
      );
      await insertScopeItems(q, row!.id, input.items, u.id);
      await audit(q, u.id, 'accreditation.recorded', 'accreditation_scope', row!.id, null, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .post('/:id/revoke', async (c) => {
    const u = me(c);
    requirePerm(u, 'quality.manage');
    const id = param(c, 'id');
    return tx(c, async (q) => {
      await q.query('update accreditation_scopes set revoked_at = now() where id = $1', [id]);
      await audit(q, u.id, 'accreditation.revoked', 'accreditation_scope', id, null, {}, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/items', async (c) => {
    const u = me(c);
    requirePerm(u, 'quality.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ items: z.array(scopeItem).min(1).max(300) }));
    return tx(c, async (q) => {
      const [s] = await q.query<{ revoked_at: string | null }>('select revoked_at from accreditation_scopes where id = $1', [id]);
      if (!s) throw notFound('Accreditation scope');
      if (s.revoked_at) throw conflict('This accreditation is withdrawn');
      await insertScopeItems(q, id, input.items, u.id);
      await audit(q, u.id, 'accreditation.items_added', 'accreditation_scope', id, null, input, clientIp(c));
      return c.json({ ok: true }, 201);
    });
  })
  .post('/items/:itemId/revoke', async (c) => {
    const u = me(c);
    requirePerm(u, 'quality.manage');
    const itemId = param(c, 'itemId');
    const input = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const [it] = await q.query<{ scope_id: string }>('update accreditation_scope_items set revoked_at = now(), revoked_reason = $2 where id = $1 and revoked_at is null returning scope_id', [itemId, input.reason]);
      if (!it) throw notFound('Scope item');
      await audit(q, u.id, 'accreditation.item_revoked', 'accreditation_scope', it.scope_id, null, { item_id: itemId, reason: input.reason }, clientIp(c));
      return c.json({ ok: true });
    });
  });

async function insertScopeItems(q: Queryable, scopeId: string, items: z.infer<typeof scopeItem>[], userId: string) {
  const [{ n }] = (await q.query<{ n: number }>('select count(*)::int as n from accreditation_scope_items where scope_id = $1', [scopeId])) as [{ n: number }];
  let pos = n;
  for (const i of items)
    await q.query('insert into accreditation_scope_items (scope_id, position, parameter, range_text, cmc_text, method_text, created_by) values ($1,$2,$3,$4,$5,$6,$7)', [scopeId, ++pos, i.parameter, i.range_text, i.cmc_text, i.method_text, userId]);
}

/* ------------------------------------------------------------------ billing (status tracking only) */

export const billingRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'billing.manage', 'reports.read');
    return tx(c, async (q) => {
      const params: unknown[] = [];
      const rows = await q.query(
        `select b.*, o.name as client_name, qt.number as quotation_number, qr.rev_no, qr.total_cents, qr.po_number, qr.decided_at
           from billing_records b join client_orgs o on o.id = b.client_org_id join quotation_revisions qr on qr.id = b.quotation_revision_id join quotations qt on qt.id = qr.quotation_id
          where ${scopeClause(u, params, 'b.client_org_id')} order by qr.decided_at desc`,
        params,
      );
      return c.json({ items: rows });
    });
  })
  .patch('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'billing.manage');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        status: z.enum(['not_invoiced', 'invoiced', 'paid', 'disputed', 'cancelled']),
        invoice_no: text(100).nullable().default(null),
        invoice_date: isoDate.nullable().default(null),
        invoiced_amount_cents: z.number().int().min(0).nullable().default(null),
        payment_ref: text(100).nullable().default(null),
        paid_date: isoDate.nullable().default(null),
        notes: text(2000).default(''),
      }),
    );
    if (['invoiced', 'paid'].includes(input.status) && (!input.invoice_no || !input.invoice_date)) throw invalid('Enter the invoice number and date issued from the provider’s registered invoicing system');
    if (input.status === 'paid' && (!input.payment_ref || !input.paid_date)) throw invalid('Enter the payment/collection reference and date');
    return tx(c, async (q) => {
      const [b] = await q.query<{ client_org_id: string }>('select client_org_id from billing_records where id = $1 for update', [id]);
      assertInScope(u, b, 'Billing record');
      await q.query(
        `update billing_records set status = $2, invoice_no = $3, invoice_date = $4, invoiced_amount_cents = $5, payment_ref = $6, paid_date = $7, notes = $8, updated_by = $9, updated_at = now() where id = $1`,
        [id, input.status, input.invoice_no, input.invoice_date, input.invoiced_amount_cents, input.payment_ref, input.paid_date, input.notes, u.id],
      );
      await audit(q, u.id, 'billing.updated', 'billing_record', id, b!.client_org_id, input, clientIp(c));
      return c.json({ ok: true });
    });
  });

/* ------------------------------------------------------------------ notifications and dashboard */

export const notificationRoutes = new Hono<AppEnv>()
  .get('/', async (c) => {
    const u = me(c);
    return tx(c, async (q) => {
      const rows = await q.query<{ client_org_id: string | null; read_at: Date | null }>('select * from notifications where user_id = $1 order by created_at desc limit 100', [u.id]);
      // Eligibility re-checked at read time: nothing from a client the person no longer covers.
      const items = rows.filter((n) => !n.client_org_id || inScope(u, { client_org_id: n.client_org_id }));
      return c.json({ items, unread: items.filter((n) => !n.read_at).length });
    });
  })
  .post('/read-all', async (c) => {
    const u = me(c);
    return tx(c, async (q) => {
      await q.query('update notifications set read_at = now() where user_id = $1 and read_at is null', [u.id]);
      return c.json({ ok: true });
    });
  });

export const dashboardRoutes = new Hono<AppEnv>().get('/', async (c) => {
  const u = me(c);
  return tx(c, async (q) => {
    const p1: unknown[] = [];
    const js = scopeClause(u, p1, 'j.client_org_id', 'j.site_id');
    const [jobs] = await q.query<Record<string, number>>(
      `select count(*) filter (where status not in ('closed','closed_with_exception','cancelled')) as open_jobs,
              count(*) filter (where status = 'ready_to_schedule') as ready_to_schedule,
              count(*) filter (where status = 'scheduled') as scheduled,
              count(*) filter (where status = 'in_progress') as in_progress,
              count(*) filter (where status = 'awaiting_review') as awaiting_review,
              count(*) filter (where status = 'returned_for_correction') as returned,
              count(*) filter (where status = 'on_hold') as on_hold,
              count(*) filter (where status = 'reviewed') as reviewed_not_closed,
              count(*) filter (where needs_reassignment and assignee_user_id is null) as needs_reassignment,
              count(*) filter (where standing_outcome = 'fail') as failed,
              count(*) filter (where status = 'awaiting_review' and report_due_at < now()) as report_overdue
         from service_jobs j where ${js}`,
      p1,
    );
    const p2: unknown[] = [];
    const [reqs] = await q.query<Record<string, number>>(
      `select count(*) filter (where status in ('submitted')) as new_requests, count(*) filter (where status = 'needs_clarification') as clarification,
              count(*) filter (where status = 'scoped') as scoped
         from service_requests r where ${scopeClause(u, p2, 'r.client_org_id', 'r.site_id')}`,
      p2,
    );
    const p3: unknown[] = [];
    const [quotes] = await q.query<Record<string, number>>(
      `select count(*) filter (where qr.status = 'issued') as awaiting_client, count(*) filter (where qr.status = 'pending_internal_approval') as awaiting_internal
         from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id join service_requests r on r.id = qt.request_id where ${scopeClause(u, p3, 'qr.client_org_id', 'r.site_id')}`,
      p3,
    );
    const p4: unknown[] = [];
    const [rcpt] = await q.query<Record<string, number>>(
      `select count(*) filter (where r.status = 'pending') as pending_receipts, count(*) filter (where r.status = 'pending' and r.reminder_count > 0) as reminded_receipts,
              count(*) filter (where r.status in ('pending','closed_without_receipt') and r.set_kind = 'unit_return') as pending_unit_returns,
              count(*) filter (where r.status in ('pending','closed_without_receipt') and r.set_kind <> 'unit_return') as pending_document_sets
         from receipts r join service_jobs j on j.id = r.job_id where ${scopeClause(u, p4, 'r.client_org_id', 'j.site_id')}`,
      p4,
    );
    let instruments = null;
    let complaints = null;
    let catalog = null;
    if (isProvider(u)) {
      [instruments] = await q.query<Record<string, number>>(
        `select count(*) filter (where i.status = 'in_service' and (c.due is null or c.due < current_date)) as invalid_in_service,
                count(*) filter (where i.status = 'in_service' and c.due between current_date and current_date + 30) as due_30_days
           from reference_instruments i left join lateral (
             select least(coalesce(valid_until_stated, provider_due_date), coalesce(provider_due_date, valid_until_stated)) as due from instrument_certificates
              where instrument_id = i.id and status = 'active' order by calibration_date desc limit 1) c on true`,
      );
      const p5: unknown[] = [];
      [complaints] = await q.query<Record<string, number>>(`select count(*) filter (where status <> 'resolved') as open_complaints from complaints c where ${scopeClause(u, p5, 'c.client_org_id')}`, p5);
      [catalog] = await q.query<Record<string, number>>(`select count(*) as pending_models from models where status = 'pending'`);
    }
    return c.json({ jobs, requests: reqs, quotations: quotes, receipts: rcpt, instruments, complaints, catalog });
  });
});

