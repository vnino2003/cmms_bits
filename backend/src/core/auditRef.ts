/**
 * Read-only helpers that turn an audit row's (record_kind, record_id) into something a person can
 * follow: a human reference (job number, document number and revision, client name…) and the record
 * to open (link_kind + link_id). Used by the audit log and by per-record history (docs/17 §6).
 * Nothing here writes; the audit trail itself stays append-only (database trigger).
 */

/** `a` is the audit_logs alias. Adds columns rid (uuid or null), record_ref, link_kind, link_id. */
export const AUDIT_REF_JOIN = `
  cross join lateral (select case when a.record_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then a.record_id::uuid end as rid) r0
  left join lateral (
    select z.record_ref, z.link_kind, z.link_id from (
      select j.number as record_ref, 'job' as link_kind, j.id::text as link_id from service_jobs j where a.record_kind = 'job' and j.id = r0.rid
      union all select r.number, 'request', r.id::text from service_requests r where a.record_kind = 'request' and r.id = r0.rid
      union all select r.number || ' line', 'request', r.id::text from request_lines l join service_requests r on r.id = l.request_id where a.record_kind = 'request_line' and l.id = r0.rid
      union all select qt.number, 'quotation', qt.id::text from quotations qt where a.record_kind = 'quotation' and qt.id = r0.rid
      union all select qt.number || ' Rev ' || qr.rev_no, 'quotation', qt.id::text from quotation_revisions qr join quotations qt on qt.id = qr.quotation_id where a.record_kind = 'quotation_revision' and qr.id = r0.rid
      union all select d.number || ' Rev ' || d.revision, coalesce(case when d.job_id is not null then 'job' end, case when qr.quotation_id is not null then 'quotation' end), coalesce(d.job_id::text, qr.quotation_id::text)
        from documents d left join quotation_revisions qr on qr.id = d.quotation_revision_id where a.record_kind = 'document' and d.id = r0.rid
      union all select 'Receipt set · ' || j.number, 'job', j.id::text from receipts rc join service_jobs j on j.id = rc.job_id where a.record_kind = 'receipt' and rc.id = r0.rid
      union all select f.number, 'job', (select fj.job_id::text from completion_form_jobs fj where fj.form_id = f.id limit 1) from completion_forms f where a.record_kind = 'completion_form' and f.id = r0.rid
      union all select coalesce(j.number, r.number, i.reference, 'Message'), case when m.job_id is not null then 'job' when m.request_id is not null then 'request' when m.inquiry_id is not null then 'inquiry' end,
             coalesce(m.job_id::text, m.request_id::text, m.inquiry_id::text)
        from correspondence m left join service_jobs j on j.id = m.job_id left join service_requests r on r.id = m.request_id left join inquiries i on i.id = m.inquiry_id
       where a.record_kind = 'correspondence' and m.id = r0.rid
      union all select i.reference, 'inquiry', i.id::text from inquiries i where a.record_kind = 'inquiry' and i.id = r0.rid
      union all select c.number, 'complaint', c.number from complaints c where a.record_kind = 'complaint' and c.id = r0.rid
      union all select v.number, 'visit', v.number from visits v where a.record_kind = 'visit' and v.id = r0.rid
      union all select o.name, 'client', o.id::text from client_orgs o where a.record_kind = 'client_org' and o.id = r0.rid
      union all select o.name || ' · ' || s.name, 'client', o.id::text from sites s join client_orgs o on o.id = s.client_org_id where a.record_kind = 'site' and s.id = r0.rid
      union all select o.name || ' · ' || d.name, 'client', o.id::text from departments d join client_orgs o on o.id = d.client_org_id where a.record_kind = 'department' and d.id = r0.rid
      union all select o.name || ' · ' || k.ref_no, 'client', o.id::text from contracts k join client_orgs o on o.id = k.client_org_id where a.record_kind = 'contract' and k.id = r0.rid
      union all select coalesce('SN ' || nullif(e.serial_no, ''), e.asset_tag, 'Unit'), 'equipment', e.id::text from client_equipment e where a.record_kind in ('equipment', 'client_equipment') and e.id = r0.rid
      union all select i.asset_tag, 'inventory', i.id::text from inventory_items i where a.record_kind = 'inventory_item' and i.id = r0.rid
      union all select k.connection_ref, 'connection', k.id::text from integration_connections k where a.record_kind = 'integration_connection' and k.id = r0.rid
      union all select u2.full_name, 'user', u2.id::text from users u2 where a.record_kind = 'user' and u2.id = r0.rid
    ) z limit 1
  ) ref on true`;

/** Keys never shown from audit data (defence in depth; the audit writer does not store secrets). */
const HIDDEN = /pass(word)?|secret|token|hash_of_key|credential_value/i;

export function cleanData(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data as Record<string, unknown>).filter(([k]) => !HIDDEN.test(k)));
}

/** from → to and a reason, where the recorded data has them. */
export function changeOf(data: Record<string, unknown>) {
  const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    from: s(data.from) ?? s(data.from_status),
    to: s(data.to) ?? s(data.to_status) ?? s(data.status),
    reason: s(data.reason) ?? s(data.note) ?? s(data.amendment_reason) ?? s(data.verification),
  };
}
