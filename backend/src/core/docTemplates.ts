import { readFileSync } from 'node:fs';
import type { Queryable } from '../db/types';
import { renderPdf, type DocModel } from '../pdf/render';

/**
 * Company-maintained content of generated documents (docs/33), stored as append-only revisions
 * (migration 024). What staff may change without code: the letterhead (accent colour, tagline, logo),
 * extra statements added after the fixed ones, the company form reference, and the footer note.
 *
 * What stays in code on purpose: the layout, the fields drawn from the record, and the system statements
 * that depend on recorded data (decision rule, accreditation, "not clinical release", amendment
 * history). Those protect the meaning of an issued document and are shown read-only in the editor.
 *
 * Issued PDFs are stored with their SHA-256 and never re-rendered: a new revision changes only what is
 * generated afterwards, and each issued document names the content revision it used.
 */

export const BRAND_KEY = 'BRAND';

export const TEMPLATE_CATALOG: { key: string; label: string; issued: boolean; fixed: string[] }[] = [
  { key: 'QTN-TPL', label: 'Quotation', issued: true, fixed: ['Not an invoice; prices in Philippine pesos', 'Work starts only after written authorization of this revision', 'Additional parts or services are quoted separately'] },
  { key: 'CAL-TPL', label: 'Calibration certificate', issued: true, fixed: ['Results relate only to the item calibrated', 'Reproduction only in full', 'Measurement uncertainty statement', 'Not a clinical release', 'Accreditation statement (from the recorded scope only)'] },
  { key: 'TST-TPL', label: 'Electrical safety / test report', issued: true, fixed: ['Results relate only to the item tested', 'Reproduction only in full', 'Not a clinical release', 'Accreditation statement (from the recorded scope only)'] },
  { key: 'SRV-TPL', label: 'Service report (repair, PM, inspection, assessment, installation)', issued: true, fixed: ['Findings relate only to the item serviced', 'Not a clinical release', 'Limitations of the assessment'] },
  { key: 'SUM-TPL', label: 'Service summary (visit)', issued: true, fixed: ['Summary of the visit only; the reports are the technical record'] },
  { key: 'RCV-TPL', label: 'Equipment intake / return slip', issued: true, fixed: ['Records custody only; not a technical finding'] },
  { key: 'SS-TPL', label: 'Service sheet (signed on site)', issued: false, fixed: ['Acknowledges the visit and the work as written only', 'Not technical review, not a safety certification'] },
  { key: 'CMP-TPL', label: 'Service completion and receipt form', issued: false, fixed: ['Confirms receipt and completion of the listed items only', 'Not acceptance of the results, not clinical release'] },
  { key: 'ACK-TPL', label: 'Document receipt acknowledgment', issued: false, fixed: ['Receipt of delivery only'] },
  { key: 'RET-TPL', label: 'Unit return acknowledgment', issued: false, fixed: ['Receipt of the returned unit only'] },
  { key: 'JOB-PRINT', label: 'Job order / service worksheet (working copy)', issued: false, fixed: ['Uncontrolled working copy'] },
  { key: 'REQ-PRINT', label: 'Service request printout', issued: false, fixed: ['Uncontrolled copy'] },
];

export interface BrandContent {
  accent: string;
  tagline: string;
  logo: { mime: 'image/png' | 'image/jpeg'; data: string } | null;
}
export interface TemplateContent {
  extra_statements: string[];
  form_ref: string;
  footer_note: string;
}

/** The company logo already used by the website and the staff app (packages/ui/public/brand). */
let defaultLogo: BrandContent['logo'] | undefined;
function companyLogo(): BrandContent['logo'] {
  if (defaultLogo !== undefined) return defaultLogo;
  try {
    defaultLogo = { mime: 'image/png', data: readFileSync(new URL('../../../packages/ui/public/brand/client/bits-biomedical-logo.png', import.meta.url)).toString('base64') };
  } catch {
    defaultLogo = null;
  }
  return defaultLogo;
}
/** Letterhead before any revision is published: the company logo and its dark brand green (--color-brand-700). */
export const defaultBrand = (): BrandContent => ({ accent: '#1b4a2d', tagline: '', logo: companyLogo() });
export const EMPTY_BRAND: BrandContent = { accent: '#1b4a2d', tagline: '', logo: null };
export const EMPTY_CONTENT: TemplateContent = { extra_statements: [], form_ref: '', footer_note: '' };

export async function activeTemplate<T = TemplateContent>(q: Queryable, key: string): Promise<{ revision: number; content: T } | null> {
  const [r] = await q.query<{ revision: number; content: T }>(
    'select revision, content from document_template_revisions where template_key = $1 order by revision desc limit 1',
    [key],
  );
  return r ?? null;
}

/** The template key a model belongs to: explicit, else read from its footer label ("Template CAL-TPL rev 2 …"). */
export const modelKey = (m: DocModel) => m.templateKey ?? /Template ([A-Z]+-TPL)/.exec(m.templateLabel)?.[1] ?? null;

/** Applies the active company content (letterhead, extra statements, form reference) to a model. */
export function applyTemplate(model: DocModel, brand: BrandContent | null, t: { revision: number; content: TemplateContent } | null, key: string | null): DocModel {
  const out: DocModel = { ...model };
  if (brand) out.brand = { accent: brand.accent, tagline: brand.tagline, logo: brand.logo ? Buffer.from(brand.logo.data, 'base64') : null };
  if (t && key) {
    const extra = (t.content.extra_statements ?? []).map((x) => x.trim()).filter(Boolean);
    out.notes = [...model.notes, ...extra];
    const parts = [t.content.form_ref?.trim() ? `Company form ${t.content.form_ref.trim()}` : model.templateLabel, t.content.footer_note?.trim(), `content rev ${t.revision}`].filter(Boolean);
    out.templateLabel = parts.join(' · ');
  }
  return out;
}

/** Render with the active company content. Every generated document goes through here. */
export async function renderDoc(q: Queryable, model: DocModel): Promise<Buffer> {
  const key = modelKey(model);
  const brand = (await activeTemplate<BrandContent>(q, BRAND_KEY))?.content ?? defaultBrand();
  const t = key ? await activeTemplate(q, key) : null;
  return renderPdf(applyTemplate(model, brand, t, key));
}

/** The content revision a document of this template is generated with (0 = code defaults only). */
export async function templateContentRevision(q: Queryable, key: string): Promise<number> {
  return (await activeTemplate(q, key))?.revision ?? 0;
}

/* ------------------------------------------------------------------ sample documents (preview and layout tests) */

const LONG =
  'Unit received with the rear housing cracked near the mains inlet; the mains cord strain relief is loose and the label on the base is partly unreadable. The client reports intermittent shutdowns during transport between wards. ';

/** A sample model for a template: SAMPLE data only, never a real record. `long` stresses wrapping and page breaks. */
export function sampleModel(key: string, long = false): DocModel {
  const cat = TEMPLATE_CATALOG.find((t) => t.key === key);
  const rows = long ? 34 : 3;
  const text = (s: string) => (long ? `${s} ${LONG.repeat(3)}`.trim() : s);
  return {
    title: `${cat?.label.split(' (')[0] ?? 'Document'}`,
    number: 'SAMPLE-0000',
    revision: 0,
    draft: true,
    issuedAt: null,
    provider: { name: 'Provider name', address: '', contact: '' },
    meta: [
      ['Customer', long ? 'Saint Elsewhere Regional Medical Center and Teaching Hospital Foundation, Inc.' : 'Sample Hospital'],
      ['Request / job', 'SR-0000 / JOB-0000'],
      ['Item', long ? 'Very Long Manufacturer Name Medical Systems Model XR-9000 Multi-parameter Patient Monitor with Extended Module Rack' : 'Infusion pump'],
      ['Serial / asset tag', long ? 'SN-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 / ASSET-TAG-000000000001' : 'SN0001'],
      ['Date of issue', '—'],
      ['Result version', 'v1'],
    ],
    result: { label: 'Sample outcome', value: 'Pass (per stated decision rule)', detail: 'Sample preview: not a real result.', tone: 'pass' },
    sections: [
      { heading: 'Details', kind: 'kv', rows: [['Location of work', 'On site'], ['Method', text('Sample method v1')], ['Environmental conditions', 'Not recorded']] },
      {
        heading: 'Results',
        kind: 'table',
        columns: [
          { label: 'Parameter', width: 3 },
          { label: 'Unit', width: 1 },
          { label: 'Nominal', width: 1.2, align: 'right' },
          { label: 'Measured', width: 1.2, align: 'right' },
          { label: 'Limit', width: 1.6 },
          { label: 'Result', width: 1, align: 'center' },
          { label: 'Instrument', width: 1.4 },
        ],
        rows: Array.from({ length: rows }, (_, i) => [long && i % 5 === 0 ? `Parameter ${i + 1} with a long descriptive name that wraps` : `Parameter ${i + 1}`, 'mL/h', String(25 * (i + 1)), (25 * (i + 1) * 0.99).toFixed(1), '± 5 %', i === 7 ? 'fail' : 'pass', 'SAMPLE-01']),
      },
      { heading: 'Findings', kind: 'text', text: text('Sample findings.') },
      { heading: 'Recommendation', kind: 'text', text: '' },
    ],
    notes: ['Sample statement fixed in the system.'],
    signatures: [
      { role: 'Performed by', name: 'Sample Technician', detail: 'Biomedical Technician · date' },
      { role: 'Reviewed by', name: 'Sample Reviewer', detail: 'Technical Reviewer · date' },
      { role: 'Received by (client)', name: ' ', detail: '' },
    ],
    templateLabel: `Template ${key} · sample preview`,
    templateKey: key,
  };
}
