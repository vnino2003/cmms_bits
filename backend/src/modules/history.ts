import { Hono } from 'hono';
import { ROLE_LABEL, type ProviderRole } from '@bsp/shared';
import {
  assertInScope,
  canReadComplaints,
  canReadEquipment,
  canReadOffice,
  canReadQuotations,
  canReadReceipts,
  canReadRequests,
  has,
  isProvider,
  ownJobsSql,
  requirePerm,
  requireRead,
} from '../core/access';
import { AUDIT_REF_JOIN, changeOf, cleanData } from '../core/auditRef';
import type { Queryable } from '../db/types';
import { notFound } from '../http/errors';
import { me, tx, type AppEnv, type CurrentUser } from '../http/context';
import { loadJob } from './jobs';
import { loadRequest } from './requests';

/*
 * Per-record history (docs/17 §6): one readable timeline per main record, built from the existing
 * append-only sources — audit_logs and, for jobs, job_events (status transitions). Read-only.
 *
 * Access: the caller must already be allowed to open the record itself; each kind uses the same check
 * as that record's own page, so history never shows more than the record. A record outside the caller's
 * client scope answers 404, like the record. Related rows (documents of a job, revisions of a quotation…)
 * are included only through the record the caller may read.
 */

type Pairs = Record<string, string[]>;
const KINDS = ['job', 'request', 'quotation', 'document', 'equipment', 'client', 'receipt', 'complaint', 'user', 'connection', 'inventory', 'inquiry'] as const;
type Kind = (typeof KINDS)[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVENTORY_READ = ['instruments.manage', 'custody.manage', 'reports.read', 'quality.manage'] as const;

const ids = async (q: Queryable, sql: string, params: unknown[]) => (await q.query<{ id: string }>(sql, params)).map((r) => r.id);

/** Checks the caller may read the record and returns the audit (kind → ids) to include, plus job ids for job_events. */
async function scopeOf(q: Queryable, u: CurrentUser, kind: Kind, id: string): Promise<{ pairs: Pairs; jobs: string[] }> {
  switch (kind) {
    case 'job': {
      await loadJob(q, u, id);
      return {
        jobs: [id],
        pairs: {
          job: [id],
          document: await ids(q, 'select id::text as id from documents where job_id = $1', [id]),
          receipt: await ids(q, 'select id::text as id from receipts where job_id = $1', [id]),
          completion_form: await ids(q, 'select form_id::text as id from completion_form_jobs where job_id = $1', [id]),
          correspondence: await ids(q, 'select id::text as id from correspondence where job_id = $1', [id]),
        },
      };
    }
    case 'request': {
      requireRead(canReadRequests(u));
      await loadRequest(q, u, id);
      const revs = await ids(q, 'select qr.id::text as id from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id where qt.request_id = $1', [id]);
      return {
        jobs: [],
        pairs: {
          request: [id],
          request_line: await ids(q, 'select id::text as id from request_lines where request_id = $1', [id]),
          quotation: await ids(q, 'select id::text as id from quotations where request_id = $1', [id]),
          quotation_revision: revs,
          document: await ids(q, 'select id::text as id from documents where quotation_revision_id::text = any($1::text[])', [revs]),
          correspondence: await ids(q, 'select id::text as id from correspondence where request_id = $1', [id]),
          inquiry: await ids(q, 'select id::text as id from inquiries where request_id = $1', [id]),
        },
      };
    }
    case 'quotation': {
      requireRead(canReadQuotations(u));
      const [qt] = await q.query<{ client_org_id: string; site_id: string }>('select qt.client_org_id, r.site_id from quotations qt join service_requests r on r.id = qt.request_id where qt.id = $1', [id]);
      assertInScope(u, qt, 'Quotation');
      const revs = await ids(q, 'select id::text as id from quotation_revisions where quotation_id = $1', [id]);
      return { jobs: [], pairs: { quotation: [id], quotation_revision: revs, document: await ids(q, 'select id::text as id from documents where quotation_revision_id::text = any($1::text[])', [revs]) } };
    }
    case 'document': {
      if (!isProvider(u)) throw notFound('Document');
      const [d] = await q.query<{ client_org_id: string; site_id: string | null; job_id: string | null; number: string }>('select client_org_id, site_id, job_id, number from documents where id = $1', [id]);
      assertInScope(u, d, 'Document');
      // Same rule as the document register: office staff, or the documents of one's own jobs.
      if (!canReadOffice(u)) {
        if (!d!.job_id) throw notFound('Document');
        const p: unknown[] = [d!.job_id];
        const [own] = await q.query(`select 1 from service_jobs j where j.id = $1 and ${ownJobsSql(u, p)}`, p);
        if (!own) throw notFound('Document');
      }
      return { jobs: [], pairs: { document: await ids(q, 'select id::text as id from documents where number = $1', [d!.number]) } };
    }
    case 'equipment': {
      const [e] = await q.query<{ client_org_id: string; site_id: string }>('select client_org_id, site_id from client_equipment where id = $1', [id]);
      assertInScope(u, e, 'Equipment');
      if (!(await canReadEquipment(q, u, id))) throw notFound('Equipment');
      // Same rule as the unit page's registry activity: office readers only.
      requireRead(canReadOffice(u));
      return { jobs: [], pairs: { equipment: [id], client_equipment: [id] } };
    }
    case 'client': {
      requireRead(canReadOffice(u));
      const [o] = await q.query<{ client_org_id: string }>('select id as client_org_id from client_orgs where id = $1', [id]);
      assertInScope(u, o, 'Client');
      return {
        jobs: [],
        pairs: {
          client_org: [id],
          site: await ids(q, 'select id::text as id from sites where client_org_id = $1', [id]),
          department: await ids(q, 'select id::text as id from departments where client_org_id = $1', [id]),
          contract: await ids(q, 'select id::text as id from contracts where client_org_id = $1', [id]),
          client_authority: await ids(q, 'select id::text as id from client_authorities where client_org_id = $1', [id]),
          user: await ids(q, 'select id::text as id from users where client_org_id = $1', [id]),
        },
      };
    }
    case 'receipt': {
      requireRead(canReadReceipts(u));
      const [r] = await q.query<{ client_org_id: string; site_id: string }>('select r.client_org_id, j.site_id from receipts r join service_jobs j on j.id = r.job_id where r.id = $1', [id]);
      assertInScope(u, r, 'Receipt');
      return { jobs: [], pairs: { receipt: [id] } };
    }
    case 'complaint': {
      requireRead(canReadComplaints(u));
      const [c] = await q.query<{ client_org_id: string }>('select client_org_id from complaints where id = $1', [id]);
      assertInScope(u, c, 'Complaint');
      return { jobs: [], pairs: { complaint: [id] } };
    }
    case 'user': {
      // Staff accounts: account administrators and audit readers, or the person themself.
      if (!isProvider(u)) throw notFound('User');
      if (u.id !== id) requirePerm(u, 'users.manage', 'audit.read');
      const [x] = await q.query<{ client_org_id: string | null }>('select client_org_id from users where id = $1', [id]);
      if (!x) throw notFound('User');
      if (x.client_org_id) assertInScope(u, x, 'User');
      return {
        jobs: [],
        pairs: {
          user: [id],
          signatory_scope: await ids(q, 'select id::text as id from signatory_scopes where user_id = $1', [id]),
          competency: await ids(q, 'select id::text as id from competencies where user_id = $1', [id]),
        },
      };
    }
    case 'connection': {
      requirePerm(u, 'integrations.manage');
      const [k] = await q.query<{ client_org_id: string }>('select client_org_id from integration_connections where id = $1', [id]);
      assertInScope(u, k, 'Connection');
      return { jobs: [], pairs: { integration_connection: [id] } };
    }
    case 'inventory': {
      requirePerm(u, ...INVENTORY_READ);
      const [i] = await q.query('select 1 from inventory_items where id = $1', [id]);
      if (!i) throw notFound('Item');
      return { jobs: [], pairs: { inventory_item: [id] } };
    }
    case 'inquiry': {
      requirePerm(u, 'requests.manage');
      const [i] = await q.query('select 1 from inquiries where id = $1', [id]);
      if (!i) throw notFound('Inquiry');
      return { jobs: [], pairs: { inquiry: [id], correspondence: await ids(q, 'select id::text as id from correspondence where inquiry_id = $1', [id]) } };
    }
  }
}

/** Job event kind → the audit action written with it (shown as one line). */
const SAME: Record<string, string[]> = {
  assigned: ['job.assigned'],
  submit: ['job.result_submitted'],
  approve: ['job.review_approve'],
  return: ['job.review_return'],
  reopen: ['job.reopened_before_issue'],
  close: ['job.closed'],
  close_with_exception: ['job.closed_with_exception'],
  cancel: ['job.cancelled'],
  variation: ['job.variation_raised'],
  document_issued: ['document.issued', 'document.amended'],
  completion_form_generated: ['completion.form_generated'],
  completion_scan_uploaded: ['completion.evidence_uploaded'],
  completion_signed: ['completion.evidence_accepted'],
};

const roleNames = (roles: string[] | null) => (roles ?? []).map((r) => ROLE_LABEL[r as ProviderRole] ?? r.replace(/_/g, ' '));

export interface HistoryEntry {
  id: string;
  at: string;
  actor: string | null;
  actor_roles: string[];
  action: string;
  from: string | null;
  to: string | null;
  reason: string | null;
  record: { kind: string; ref: string | null; link_kind: string | null; link_id: string | null };
  details: Record<string, unknown>;
}

export async function recordHistory(q: Queryable, u: CurrentUser, kind: Kind, id: string): Promise<HistoryEntry[]> {
  const { pairs, jobs } = await scopeOf(q, u, kind, id);
  const kinds: string[] = [];
  const rids: string[] = [];
  for (const [k, list] of Object.entries(pairs)) for (const r of list) (kinds.push(k), rids.push(r));
  const audits = await q.query<any>(
    `select a.id, a.at, a.action, a.record_kind, a.data, a.actor_user_id, u.full_name as actor,
            (select array_agg(ur.role order by ur.role) from user_roles ur where ur.user_id = a.actor_user_id) as actor_roles,
            ref.record_ref, ref.link_kind, ref.link_id
       from audit_logs a left join users u on u.id = a.actor_user_id ${AUDIT_REF_JOIN}
      where (a.record_kind, a.record_id) in (select * from unnest($1::text[], $2::text[]))
      order by a.at desc, a.id desc limit 1000`,
    [kinds, rids],
  );
  const events = jobs.length
    ? await q.query<any>(
        `select e.id, e.at, e.kind, e.from_status, e.to_status, e.note, e.data, e.actor_user_id, u.full_name as actor, j.number,
                (select array_agg(ur.role order by ur.role) from user_roles ur where ur.user_id = e.actor_user_id) as actor_roles
           from job_events e join service_jobs j on j.id = e.job_id left join users u on u.id = e.actor_user_id where e.job_id = any($1::uuid[]) order by e.at desc limit 1000`,
        [jobs],
      )
    : [];

  const out: HistoryEntry[] = [];
  const used = new Set<number>();
  for (const e of events) {
    // A transition and its audit entry are written together: show them as one line (transition + recorded data).
    const t = new Date(e.at).getTime();
    const want = SAME[e.kind] ?? (String(e.kind).startsWith('custod') ? ['job.custody'] : [`job.${e.kind}`]);
    const ix = audits.findIndex((a: any, i: number) => !used.has(i) && want.includes(a.action) && a.actor_user_id === e.actor_user_id && Math.abs(new Date(a.at).getTime() - t) < 5000);
    const a = ix >= 0 ? audits[ix] : null;
    if (ix >= 0) used.add(ix);
    const data = { ...cleanData(e.data), ...(a ? cleanData(a.data) : {}) };
    const ch = changeOf(data);
    out.push({
      id: `e${e.id}`,
      at: e.at,
      actor: e.actor,
      actor_roles: roleNames(e.actor_roles),
      action: a?.action ?? `job.${e.kind}`,
      from: e.from_status ?? ch.from,
      to: e.to_status ?? ch.to,
      reason: e.note ?? ch.reason,
      record: a && a.record_kind !== 'job' ? { kind: a.record_kind, ref: a.record_ref, link_kind: a.link_kind, link_id: a.link_id } : { kind: 'job', ref: e.number, link_kind: 'job', link_id: jobs[0]! },
      details: data,
    });
  }
  audits.forEach((a: any, i: number) => {
    if (used.has(i)) return;
    const data = cleanData(a.data);
    const ch = changeOf(data);
    out.push({
      id: `a${a.id}`,
      at: a.at,
      actor: a.actor,
      actor_roles: roleNames(a.actor_roles),
      action: a.action,
      ...ch,
      record: { kind: a.record_kind, ref: a.record_ref, link_kind: a.link_kind, link_id: a.link_id },
      details: data,
    });
  });
  return out.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime());
}

export const historyRoutes = new Hono<AppEnv>().get('/:kind/:id', async (c) => {
  const u = me(c);
  const kind = c.req.param('kind') as Kind;
  const id = c.req.param('id');
  if (!KINDS.includes(kind) || !UUID.test(id)) throw notFound();
  return tx(c, async (q) => c.json({ items: await recordHistory(q, u, kind, id), read_all: has(u, 'audit.read') }));
});
