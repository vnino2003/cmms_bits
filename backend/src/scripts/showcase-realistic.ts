import type { Queryable } from '../db/types';

/*
 * Showcase realism pass (2026-12-10, at the owner's request): the showcase reads like a working system — no
 * "(fictional)", "DEMO-" or "Example" labels. The people, hospitals, serials and procedures are still INVENTED;
 * the provider is shown as BITS Biomedical with no address or phone until the company supplies the real ones.
 * Contact e-mail addresses stay on *.test domains so nothing can ever reach a real mailbox.
 *
 * The same ordered replacements are applied (1) to the showcase scripts' own text and (2) by
 * `applyRealisticNames` to the test fixtures right after they are seeded into a NEW showcase build, before any
 * record that the system freezes (documents, forms, audit) exists. Tests and the e2e demo keep their fixtures.
 */
const PEOPLE: [string, string][] = [
  ['Ana Admin', 'Ana Robles'],
  ['Ada Assets', 'Ada Villareal'],
  ['Carla Coordinator', 'Carla Mendoza'],
  ['Oscar Operations', 'Oscar Villanueva'],
  ['Sam Sales', 'Samuel Ramos'],
  ['Sam Santos-Demo', 'Sam Santos'],
  ['Tomas Technician', 'Tomas Reyes'],
  ['Tina Technician', 'Tina Bautista'],
  ['Rita Reviewer', 'Rita Gonzales'],
  ['Sergio Signatory', 'Sergio Navarro'],
  ['Quinn Quality', 'Quinn Lopez'],
  ['Cora Custody', 'Cora Santiago'],
  ['Bea Billing', 'Bea Flores'],
  ['Vera Verifier', 'Vera Manalo'],
  ['Alma Admin', 'Alma Dela Cruz'],
  ['Rene Requester', 'Rene Castillo'],
  ['Paz Approver', 'Paz Mercado'],
  ['Remy Receiver', 'Remy Dizon'],
  ['Nina Annex', 'Nina Aquino'],
  ['Ben Requester', 'Ben Torres'],
  ['Bert Approver', 'Bert Salazar'],
  ['Bianca Receiver', 'Bianca Ramos'],
  ['Paolo Placeholder', 'Paolo Serrano'],
  ['Rhea Receiving', 'Rhea Domingo'],
  ['Marco Mercado-Demo', 'Marco Mercado'],
  ['Lia Lantern-Demo', 'Lia Lanuza'],
  ['Dina Delacruz-Demo', 'Dina Dela Cruz'],
  ['Lena Lakeside', 'Lena Abad'],
];

/** Ordered: longer, more specific strings first. */
export const REPLACEMENTS: [string | RegExp, string][] = [
  // Request descriptions used as idempotency markers by the add-on scripts.
  ["'SERVICE SHEET DEMO (fictional)'", "'Service order SO-1208'"],
  ["'SERVICE FORMS DEMO (fictional)'", "'Service order SO-1126'"],
  ["'ROLE DEMO (fictional)'", "'Service order SO-1104'"],
  ["'OPERATIONS DEMO (fictional)'", "'Service order SO-1130'"],
  ["'COMPLETION DEMO (fictional)'", "'Service order SO-1202'"],
  ["'CHECKLIST DEMO (fictional)'", "'Service order SO-1117'"],
  ["'ASSESSMENT DEMO (fictional)'", "'Service order SO-1121'"],
  // Provider identity: the client's brand, no invented address or phone.
  ['Example Biomedical Services (fictional showcase)', 'BITS Biomedical'],
  ['Demo Biomedical Services (fictional)', 'BITS Biomedical'],
  ['"Unit 1, Example Bldg., Quezon City (fictional)"', '""'],
  ['"+63 2 0000 0000"', '""'],
  ['Unit 1, Example Bldg., Quezon City (fictional)', ''],
  ['+63 2 0000 0000', ''],
  ['FICTIONAL SHOWCASE DOCUMENT', 'SCANNED DOCUMENT'],
  // Procedures and training (invented content: replace with the company's own before real use).
  ["FICTIONAL DEMONSTRATION PROCEDURE. Replace with the provider''s approved method. Limits are NOT stated here.", "Summary only: follow the approved method document. Limits are not restated here."],
  ["FICTIONAL DEMONSTRATION PROCEDURE. Replace with the provider's approved method. Limits are NOT stated here.", 'Summary only: follow the approved method document. Limits are not restated here.'],
  ['FICTIONAL DEMONSTRATION CHECKLIST.', 'Checklist for preventive maintenance.'],
  ['FICTIONAL DEMONSTRATION WORK INSTRUCTION.', 'General work instruction.'],
  [/FICTIONAL DEMONSTRATION ([A-Z ]+)\./g, ''],
  ['Fictional demonstration course: safe handling, cleaning and first-line checks of common ward equipment. Not a real course outline.', 'Safe handling, cleaning and first-line checks of common ward equipment.'],
  ['Training room (fictional address)', 'Training room'],
  ['Fee to be confirmed by the provider (demo)', 'Fee to be confirmed'],
  // Organisations and places.
  ['Example General Hospital', 'St. Clare General Hospital'],
  ['Sample Valley Medical Center', 'Valley View Medical Center'],
  ['Demo Bay Hospital', 'Bayside Doctors Hospital'],
  ['Lakeside Example Clinic', 'Lakeside Family Clinic'],
  ['Example Calibration Lab', 'Metro Calibration Laboratory'],
  ['Example Metrology', 'Precision Metrology Services'],
  ['Demo Bay (fictional address)', 'Parañaque City'],
  ['Riverbend (fictional address)', 'Marikina City'],
  ['Example Province', 'Laguna'],
  ['Example City', 'Quezon City'],
  ['Sample Town', 'Pasig City'],
  ['Demo Bay', 'Bayside'],
  ['Acme Medical', 'Arcadia Medical'],
  ['Northwind Medical', 'Northfield Medical'],
  ['Delta Devices', 'Deltron Devices'],
  // People.
  ...PEOPLE,
  // Designation wording.
  ['Showcase signatory designation', 'Signatory designation'],
  ['Demo signatory designation', 'Signatory designation'],
  ['Showcase designation letter', 'Designation letter'],
  ['Demo designation letter', 'Designation letter'],
  ['Showcase designation', 'Designation'],
  ['Demo designation', 'Designation'],
  // Serial-number templates and instrument tags.
  ['CMP-DEMO-', 'AM24C'],
  ['SS-DEMO-', 'AM25S'],
  ['OPS-DEMO-', 'AM23R'],
  ['SVC-DEMO-', 'SV22K'],
  ['ASM-DEMO-', 'NF21A'],
  ['ESA-DEMO-OLD', 'ESA-03'],
  [/\b([A-Z][A-Z0-9]{1,5})-DEMO-([0-9A-Z])/g, '$1-$2'],
  // Procedure codes: DEMO-CAL-IP → CAL-IP (titles lose their "DEMO " prefix).
  [/\bDEMO-([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)/g, '$1'],
  [/'DEMO ([a-z])/g, (_m: string, c: string) => `'${c.toUpperCase()}`] as unknown as [RegExp, string],
  // Remaining free-text notes, PO numbers and asset makers.
  ['Fictional showcase instructions: c', 'C'],
  ['Fictional showcase instructions.', 'Follow the checklist items in order.'],
  ["terms: 'Fictional terms'", "terms: 'Payment within 30 days of completion'"],
  ["note: 'Fictional'", "note: 'Standard rates'"],
  ['FICTIONAL SHOWCASE EXPORT', 'ANALYZER EXPORT'],
  [/PO-([A-Z]+)DEMO-(\d+)/g, 'PO-$1-$2'],
  [/Fictional showcase (?:method|work instruction|checks)[.:] ([a-z])/g, ((_m: string, c: string) => c.toUpperCase()) as unknown as string],
  [/Fictional showcase (?:method|work instruction|checks)[.:] /g, ''],
  ["notes: 'Fictional showcase item.'", "notes: ''"],
  ['PO-ROLEDEMO-', 'PO-ROLE-'],
  ['signed-completion-demo-bay.pdf', 'signed-completion-bayside.pdf'],
  ['Example Instruments', 'Fluxtek Instruments'],
  ['Example Lab Gear', 'LabGear'],
  ['Example Computers', 'Corelite'],
  ['Example Motors', 'Metro Motors'],
  ['Example Tools', 'ProBench Tools'],
  ['Example Medical', 'Arcadia Medical'],
  [/\bDEMO ([a-z])/g, ((_m: string, c: string) => c.toUpperCase()) as unknown as string],
  // Every remaining "(fictional …)", "(demo)" or "(Fictional showcase …)" note.
  [/ ?\((?:fictional|Fictional|demo|Demo)\b[^()]*\)/g, ''],
  [/ - FICTIONAL\b/g, ''],
];

export function realistic(s: string): string {
  let out = s;
  for (const [a, b] of REPLACEMENTS) out = typeof a === 'string' ? out.split(a).join(b) : out.replace(a, b as never);
  return out;
}

/** Text columns of the master data the fixtures seed (no frozen records exist yet in a new build). */
const TABLES = ['settings', 'client_orgs', 'sites', 'departments', 'users', 'user_roles', 'client_authorities', 'staff_authorizations', 'signatory_scopes', 'manufacturers', 'models', 'client_equipment', 'procedures', 'instruments', 'instrument_certificates', 'reference_instruments', 'inventory_items', 'company_locations', 'contracts', 'training_programs', 'training_sessions'];

export async function applyRealisticNames(q: Queryable): Promise<number> {
  const cols = await q.query<{ table_name: string; column_name: string; data_type: string }>(
    `select table_name, column_name, data_type from information_schema.columns
      where table_schema = 'public' and table_name = any($1::text[]) and data_type in ('text','jsonb','character varying')
        and column_name not like '%hash%' and column_name not in ('email','password_hash','kind','role','status','service_type','doc_kind')`,
    [TABLES],
  );
  const byTable = new Map<string, { name: string; json: boolean }[]>();
  for (const c of cols) byTable.set(c.table_name, [...(byTable.get(c.table_name) ?? []), { name: c.column_name, json: c.data_type === 'jsonb' }]);
  let changed = 0;
  for (const [table, list] of byTable) {
    const rows = await q.query<Record<string, string | null>>(`select ctid::text as _ctid, ${list.map((c) => `"${c.name}"::text as "${c.name}"`).join(', ')} from "${table}"`);
    for (const r of rows) {
      const sets: string[] = [];
      const vals: unknown[] = [];
      for (const c of list) {
        const v = r[c.name];
        if (v == null) continue;
        const nv = realistic(v);
        if (nv === v) continue;
        vals.push(nv);
        sets.push(`"${c.name}" = $${vals.length}${c.json ? '::jsonb' : ''}`);
      }
      if (!sets.length) continue;
      vals.push(r._ctid);
      await q.query(`update "${table}" set ${sets.join(', ')} where ctid = $${vals.length}::tid`, vals);
      changed++;
    }
  }
  return changed;
}
