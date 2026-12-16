import type { Queryable } from '../db/types';
import { visitReadinessGaps } from './visitPlanning';

/** How closely a procedure fits a unit: written for its model, for its category, or for any unit. */
export type ProcedureTier = 'model' | 'category' | 'general';
export interface ProcedureChoice { id: string; code: string; revision: number; title: string; equipment_category: string; model_id: string | null; model_name: string | null; tier: ProcedureTier }
export interface UnitKind { category: string | null; model_id: string | null }
const TIER_ORDER: ProcedureTier[] = ['model', 'category', 'general'];

/** The unit's category and model, for matching procedures. */
export async function unitKind(q: Queryable, equipmentId: string | null): Promise<UnitKind> {
  if (!equipmentId) return { category: null, model_id: null };
  const [e] = await q.query<{ category: string | null; model_id: string | null }>('select m.category, e.model_id from client_equipment e left join models m on m.id = e.model_id where e.id = $1', [equipmentId]);
  return { category: e?.category ?? null, model_id: e?.model_id ?? null };
}

function tierOf(p: { equipment_category: string; model_id: string | null }, unit: UnitKind): ProcedureTier | null {
  if (p.model_id) return p.model_id === unit.model_id ? 'model' : null;
  const pc = p.equipment_category.trim().toLowerCase();
  if (!pc) return 'general';
  return pc === (unit.category ?? '').trim().toLowerCase() ? 'category' : null;
}

/**
 * Published procedures that apply to a service on a unit (docs/21 §2), most specific first. `best` is the most
 * specific tier that has any: a model's own instructions before a category procedure, before one for any unit.
 */
export async function proceduresFor(q: Queryable, serviceType: string, unit: UnitKind): Promise<{ options: ProcedureChoice[]; best: ProcedureChoice[] }> {
  const rows = await q.query<Omit<ProcedureChoice, 'tier'>>(
    `select p.id, p.code, p.revision, p.title, p.equipment_category, p.model_id, m.name as model_name
       from procedures p left join models m on m.id = p.model_id where p.status = 'active' and p.service_type = $1 order by p.code`,
    [serviceType],
  );
  const options = rows.flatMap((p) => {
    const tier = tierOf(p, unit);
    return tier ? [{ ...p, tier }] : [];
  }).sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || a.code.localeCompare(b.code));
  const top = options[0]?.tier;
  return { options, best: options.filter((p) => p.tier === top) };
}

/**
 * The one obvious procedure, or why there is none: `choices` > 1 means the office has to choose; 0 means none is
 * published for this unit and service, and the Technical reviewer has to prepare one. Nothing generic is invented.
 */
export async function defaultProcedure(q: Queryable, serviceType: string, unit: UnitKind): Promise<{ id: string | null; choices: number }> {
  const { best } = await proceduresFor(q, serviceType, unit);
  return best.length === 1 ? { id: best[0]!.id, choices: 1 } : { id: null, choices: best.length };
}

/** A procedure may be used for a unit when it is published, of the service type, and written for that unit. */
export async function procedureFits(q: Queryable, procedureId: string, serviceType: string, unit: UnitKind, opts: { anyStatus?: boolean } = {}): Promise<string | null> {
  const [p] = await q.query<{ service_type: string; status: string; equipment_category: string; model_id: string | null; model_name: string | null }>(
    'select p.service_type, p.status, p.equipment_category, p.model_id, m.name as model_name from procedures p left join models m on m.id = p.model_id where p.id = $1',
    [procedureId],
  );
  if (!p || (opts.anyStatus ? p.status === 'draft' : p.status !== 'active')) return 'Choose a published service checklist';
  if (p.service_type !== serviceType) return 'The checklist is for a different service type';
  if (!tierOf(p, unit)) return `The checklist is written for ${p.model_id ? `the ${p.model_name ?? 'other'} model` : p.equipment_category}, not this unit`;
  return null;
}

/** Why a job cannot be started yet (empty when ready). Checked by the server on start and shown to the office. */
export async function jobReadiness(q: Queryable, job: { id: string; procedure_id: string | null; assignee_user_id: string | null; status: string; service_location?: string; visit_id?: string | null }): Promise<string[]> {
  const gaps: string[] = [];
  // docs/35: on-site work needs a confirmed visit (a tentative or cancelled visit, or none, is not enough).
  gaps.push(...(await visitReadinessGaps(q, job)));
  // docs/25 §7: workshop work needs the unit actually received (an arranged or in-transit pickup is not enough).
  if (job.service_location === 'provider_workshop') {
    const [c] = await q.query<{ kind: string }>('select kind from custody_events where job_id = $1 order by at desc, created_at desc limit 1', [job.id]);
    if (c?.kind !== 'received_from_client' && c?.kind !== 'returned_to_workshop') gaps.push('The unit has not been received at the workshop');
  }
  if (!job.assignee_user_id) gaps.push('No technician assigned');
  if (!job.procedure_id) gaps.push('No service checklist attached');
  else {
    const [p] = await q.query<{ status: string }>('select status from procedures where id = $1', [job.procedure_id]);
    if (p?.status === 'draft') gaps.push('The attached checklist is not published');
  }
  const [open] = await q.query<{ n: number }>(`select count(*)::int as n from procedure_requests where job_id = $1 and status = 'open' and kind = 'job_issue'`, [job.id]);
  if (open!.n) gaps.push('A reported problem with the checklist is still open');
  return gaps;
}
