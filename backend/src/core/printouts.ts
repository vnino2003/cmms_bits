import { SERVICE_LOCATION_LABEL, SERVICE_TYPE_LABEL, type ServiceLocation, type ServiceType } from '@bsp/shared';
import type { Queryable } from '../db/types';
import type { DocModel } from '../pdf/render';
import { providerBlock } from './documents';

/*
 * Record printouts generated from stored data (PROJECT_BRIEF §17D "before work" documents).
 * They are UNCONTROLLED working copies: not issued, not numbered as documents, not stored. Controlled
 * documents (quotation, report/certificate, slips, summary) keep going through issuance in documents.ts.
 */

const svcLabel = (t: string) => SERVICE_TYPE_LABEL[t as ServiceType] ?? t;
const locLabel = (l: string) => SERVICE_LOCATION_LABEL[l as ServiceLocation] ?? l;
const stamp = (at: Date) => `${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(at).replace(',', '')} (Manila)`;

/** Service request record (RFS): what the client asked for, as received. */
export async function buildRequestRecordModel(q: Queryable, requestId: string, at: Date): Promise<DocModel> {
  const [r] = await q.query<Record<string, any>>(
    `select r.*, o.name as client_name, o.address as client_address, s.name as site_name, eu.full_name as encoded_by_name, i.reference as inquiry_reference
       from service_requests r join client_orgs o on o.id = r.client_org_id join sites s on s.id = r.site_id join users eu on eu.id = r.encoded_by_user_id
       left join inquiries i on i.id = r.inquiry_id where r.id = $1`,
    [requestId],
  );
  const lines = await q.query<Record<string, any>>(
    `select l.*, e.serial_no, e.asset_tag, m.name as model, f.name as manufacturer, j.number as job_number
       from request_lines l left join client_equipment e on e.id = l.equipment_id left join models m on m.id = e.model_id left join manufacturers f on f.id = m.manufacturer_id
       left join service_jobs j on j.request_line_id = l.id where l.request_id = $1 order by l.created_at, l.id`,
    [requestId],
  );
  return {
    title: 'Service Request',
    number: r!.number,
    revision: 0,
    draft: false,
    issuedAt: null,
    provider: await providerBlock(q),
    meta: [
      ['Received', stamp(new Date(r!.created_at))],
      ['Channel', String(r!.channel).replace(/_/g, ' ') + (r!.inquiry_reference ? ` (${r!.inquiry_reference})` : '')],
      ['Status', String(r!.status).replace(/_/g, ' ')],
    ],
    sections: [
      {
        heading: 'Client',
        kind: 'kv',
        rows: [
          ['Organization', r!.client_name],
          ['Address', r!.client_address || '—'],
          ['Site', r!.site_name],
          ['Requested by', r!.requester_name],
          ['Encoded by', r!.encoded_by_name],
          ['Preferred schedule', r!.preferred_schedule || '—'],
        ],
      },
      { heading: 'Request', kind: 'text', text: r!.description },
      {
        heading: `Equipment and services (${lines.length})`,
        kind: 'table',
        columns: [
          { label: '#', width: 4 },
          { label: 'Equipment', width: 34 },
          { label: 'Service', width: 16 },
          { label: 'Location', width: 14 },
          { label: 'Problem / notes', width: 20 },
          { label: 'Line / job', width: 12 },
        ],
        rows: lines.map((l, i) => [
          String(i + 1),
          l.equipment_id
            ? `${l.manufacturer} ${l.model} SN ${l.serial_no}${l.asset_tag ? ' / ' + l.asset_tag : ''}`
            : `Unlisted: ${[l.unknown_equipment?.description, l.unknown_equipment?.manufacturer, l.unknown_equipment?.model, l.unknown_equipment?.serial_no].filter(Boolean).join(' ')}`,
          svcLabel(l.service_type),
          locLabel(l.service_location),
          l.problem || '',
          `${l.status}${l.job_number ? ' / ' + l.job_number : ''}`,
        ]),
      },
    ],
    notes: [
      'A service request is not an authorization of chargeable work. Work starts only under an accepted quotation revision or a contract in force.',
      'Record copy generated from the system; the system record prevails.',
    ],
    signatures: [],
    templateLabel: `Record printout generated ${stamp(at)} · uncontrolled copy`,
    templateKey: 'REQ-PRINT',
  };
}

/**
 * Job order / service worksheet for the technician (paper fallback on site). Shows what is
 * authorized and the approved checklist with blank result fields; results still have to be entered
 * in the system, and reference instruments must be the ones valid on the service date.
 */
export async function buildWorksheetModel(q: Queryable, jobId: string, at: Date): Promise<DocModel> {
  const [j] = await q.query<Record<string, any>>(
    `select j.*, o.name as client_name, s.name as site_name, s.address as site_address, e.serial_no, e.asset_tag, e.description as equipment_description,
            m.name as model, m.category, f.name as manufacturer, r.number as request_number, l.problem, au.full_name as assignee_name, v.number as visit_number, v.planned_date,
            p.code as procedure_code, p.revision as procedure_revision, p.title as procedure_title, p.checklist, ct.ref_no as contract_ref, qt.number as quotation_number, qr.rev_no
       from service_jobs j join client_orgs o on o.id = j.client_org_id join sites s on s.id = j.site_id join client_equipment e on e.id = j.equipment_id
       join models m on m.id = e.model_id join manufacturers f on f.id = m.manufacturer_id join service_requests r on r.id = j.request_id
       left join request_lines l on l.id = j.request_line_id left join users au on au.id = j.assignee_user_id left join visits v on v.id = j.visit_id
       left join procedures p on p.id = j.procedure_id left join contracts ct on ct.id = j.contract_id
       left join quotation_revisions qr on qr.id = j.quotation_revision_id left join quotations qt on qt.id = qr.quotation_id where j.id = $1`,
    [jobId],
  );
  const checklist = (j!.checklist ?? []) as { key: string; label: string; kind: string; unit?: string; required: boolean }[];
  return {
    title: 'Job Order / Service Worksheet',
    number: j!.number,
    revision: 0,
    draft: false,
    issuedAt: null,
    provider: await providerBlock(q),
    meta: [
      ['Request', j!.request_number],
      ['Visit', j!.visit_number ? `${j!.visit_number} (${j!.planned_date})` : '—'],
      ['Assigned to', j!.assignee_name ?? 'Unassigned'],
    ],
    sections: [
      {
        heading: 'Authorized work',
        kind: 'kv',
        rows: [
          ['Client / site', `${j!.client_name} / ${j!.site_name}${j!.site_address ? ' — ' + j!.site_address : ''}`],
          ['Service', `${svcLabel(j!.service_type)} · ${locLabel(j!.service_location)}`],
          ['Authorization', j!.contract_ref ? `Contract ${j!.contract_ref}` : j!.quotation_number ? `Quotation ${j!.quotation_number} Rev ${j!.rev_no}` : '—'],
          ['Reported problem / scope', j!.problem || '—'],
          ['Service checklist', j!.procedure_code ? `${j!.procedure_code} v${j!.procedure_revision} — ${j!.procedure_title}` : 'Not yet attached'],
        ],
      },
      {
        heading: 'Equipment',
        kind: 'kv',
        rows: [
          ['Manufacturer / model', `${j!.manufacturer} / ${j!.model}`],
          ['Serial number', j!.serial_no],
          ['Asset tag', j!.asset_tag || '—'],
          ['Category', j!.category || '—'],
        ],
      },
      {
        heading: 'Assigned service checklist',
        kind: 'table',
        columns: [
          { label: 'Item', width: 55 },
          { label: 'Type', width: 12 },
          { label: 'Result', width: 33 },
        ],
        rows: checklist.map((c) => [`${c.label}${c.required ? ' *' : ''}${c.unit ? ` (${c.unit})` : ''}`, c.kind, ' ']),
        empty: 'No service checklist is attached yet: the office attaches it before the work starts.',
      },
      {
        heading: 'Measurements',
        kind: 'table',
        columns: [
          { label: 'Parameter', width: 24 },
          { label: 'Unit', width: 10 },
          { label: 'Setting', width: 14 },
          { label: 'As found', width: 14 },
          { label: 'As left', width: 14 },
          { label: 'Result', width: 24 },
        ],
        rows: Array.from({ length: 6 }, () => [' ', ' ', ' ', ' ', ' ', ' ']),
      },
      {
        heading: 'Reference / test instruments used',
        kind: 'table',
        columns: [
          { label: 'Tag', width: 20 },
          { label: 'Certificate no.', width: 40 },
          { label: 'Due date', width: 40 },
        ],
        rows: Array.from({ length: 3 }, () => [' ', ' ', ' ']),
      },
      { heading: 'Findings / work performed / parts', kind: 'text', text: '\n\n\n\n\n' },
    ],
    notes: [
      'Working copy only. Enter the actual results in the system; this sheet is not a report or certificate.',
      'Use only reference instruments whose certificate is valid on the service date (the system checks this on entry).',
      'Additional parts or services need a variation authorized by the client before they are done or charged.',
    ],
    signatures: [
      { role: 'Performed by', name: j!.assignee_name ?? '', detail: 'Signature / date' },
      { role: 'Client contact on site', name: '', detail: 'Name / signature / date (presence only; not acceptance)' },
    ],
    templateLabel: `Record printout generated ${stamp(at)} · uncontrolled working copy`,
    templateKey: 'JOB-PRINT',
  };
}
