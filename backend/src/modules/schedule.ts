import { Hono } from 'hono';
import { has, isProvider, ownJobsSql, requireProvider, scopeClause } from '../core/access';
import type { Queryable } from '../db/types';
import { invalid } from '../http/errors';
import { me, svc, tx, type AppEnv, type CurrentUser } from '../http/context';
import { isoDate, uuid } from '../http/validate';
import { manilaDate } from '@bsp/shared';

/*
 * docs/27 §4 — one planning view over the records that already carry a date: service visits (visits + their jobs) and
 * pickups / return deliveries (unit_movements). Nothing is copied into a calendar table: each row is read from its own
 * record and links back to it, so rescheduling, cancelling and assigning stay on that record.
 * Conflict warnings come from the real model: a visit has a date (and maybe a time) and the technicians of its jobs;
 * a movement has a date, maybe a time, and one collector. They warn, they never block.
 */

export interface ScheduleItem {
  kind: 'visit' | 'pickup' | 'delivery';
  id: string;
  number: string;
  date: string | null;
  time: string | null;
  status: string;
  client_name: string;
  site_id: string;
  site_name: string;
  people: { id: string; name: string }[];
  jobs: { id: string; number: string; status: string }[];
  unit: string | null;
  request_id: string | null;
  request_number: string | null;
  original_date?: string | null;
  location?: string;
  warnings: string[];
}

const OPEN_MOVES = `('to_schedule','scheduled','collected','dispatched','returning')`;

async function load(q: Queryable, u: CurrentUser, opts: { from?: string; to?: string; open?: boolean; userIds?: string[]; date?: string }) {
  const out: ScheduleItem[] = [];
  // Visits (with the technicians of their jobs).
  {
    const p: unknown[] = [];
    const w = [scopeClause(u, p, 'v.client_org_id', 'v.site_id')];
    if (isProvider(u) && !has(u, 'jobs.read_all')) w.push(`exists (select 1 from service_jobs j where j.visit_id = v.id and ${ownJobsSql(u, p)})`);
    if (opts.from) w.push(`v.planned_date >= $${p.push(opts.from)}::date`);
    if (opts.to) w.push(`v.planned_date <= $${p.push(opts.to)}::date`);
    if (opts.date) w.push(`v.planned_date = $${p.push(opts.date)}::date`);
    if (opts.open) w.push(`v.status = 'planned'`);
    if (opts.userIds) w.push(`exists (select 1 from service_jobs j where j.visit_id = v.id and j.assignee_user_id = any($${p.push(opts.userIds)}::uuid[]))`);
    const rows = await q.query<any>(
      `select v.id, v.number, to_char(v.planned_date, 'YYYY-MM-DD') as date, v.planned_time as time, v.status, v.location, to_char(v.original_planned_date, 'YYYY-MM-DD') as original_date,
              o.name as client_name, v.site_id, s.name as site_name,
              (select d.file_id from documents d where d.visit_id = v.id and d.status = 'issued' limit 1) as summary_file_id,
              coalesce((select json_agg(json_build_object('id', j.id, 'number', j.number, 'status', j.status) order by j.number) from service_jobs j where j.visit_id = v.id), '[]') as jobs,
              coalesce((select json_agg(distinct jsonb_build_object('id', au.id, 'name', au.full_name)) from service_jobs j join users au on au.id = j.assignee_user_id where j.visit_id = v.id), '[]') as people,
              (select sr.id from service_jobs j join service_requests sr on sr.id = j.request_id where j.visit_id = v.id order by j.number limit 1) as request_id,
              (select string_agg(distinct sr.number, ', ') from service_jobs j join service_requests sr on sr.id = j.request_id where j.visit_id = v.id) as request_number
         from visits v join client_orgs o on o.id = v.client_org_id join sites s on s.id = v.site_id
        where ${w.join(' and ')} order by v.planned_date, v.planned_time nulls last limit 400`,
      p,
    );
    for (const r of rows) out.push({ kind: 'visit', unit: null, warnings: [], ...r });
  }
  // Pickups and return deliveries (office staff who manage them, staff who read every job, or the collector).
  if (isProvider(u)) {
    const p: unknown[] = [];
    const w = [scopeClause(u, p, 'm.client_org_id', 'm.site_id')];
    if (!(has(u, 'custody.manage') || has(u, 'jobs.assign') || has(u, 'jobs.read_all'))) w.push(`m.collector_user_id = $${p.push(u.id)}`);
    if (opts.from) w.push(`(m.planned_date is null or m.planned_date >= $${p.push(opts.from)}::date)`);
    if (opts.to) w.push(`(m.planned_date is null or m.planned_date <= $${p.push(opts.to)}::date)`);
    if (opts.date) w.push(`m.planned_date = $${p.push(opts.date)}::date`);
    if (opts.open) w.push(`m.status in ${OPEN_MOVES}`);
    if (opts.userIds) w.push(`m.collector_user_id = any($${p.push(opts.userIds)}::uuid[])`);
    const rows = await q.query<any>(
      `select m.id, m.number, m.direction, to_char(m.planned_date, 'YYYY-MM-DD') as date, m.planned_time as time, m.status, m.location,
              o.name as client_name, m.site_id, s.name as site_name, f.name || ' ' || md.name || ' · SN ' || e.serial_no as unit,
              case when cu.id is null then '[]'::json else json_build_array(json_build_object('id', cu.id, 'name', cu.full_name)) end as people,
              coalesce((select json_agg(json_build_object('id', j.id, 'number', j.number, 'status', j.status) order by j.number) from unit_movement_jobs mj join service_jobs j on j.id = mj.job_id where mj.movement_id = m.id), '[]') as jobs,
              m.request_id, sr.number as request_number
         from unit_movements m join client_orgs o on o.id = m.client_org_id join sites s on s.id = m.site_id join client_equipment e on e.id = m.equipment_id
         join models md on md.id = e.model_id join manufacturers f on f.id = md.manufacturer_id left join users cu on cu.id = m.collector_user_id left join service_requests sr on sr.id = m.request_id
        where ${w.join(' and ')} order by m.planned_date nulls first, m.planned_time nulls last limit 400`,
      p,
    );
    for (const r of rows) out.push({ kind: r.direction === 'pickup' ? 'pickup' : 'delivery', ...r, direction: undefined, warnings: [] });
  }
  return out;
}

const ACTIVE = (i: ScheduleItem) => (i.kind === 'visit' ? i.status === 'planned' : ['scheduled', 'collected', 'dispatched', 'returning'].includes(i.status));
const tag = (i: ScheduleItem) => `${i.kind === 'visit' ? 'visit' : i.kind === 'pickup' ? 'pickup' : 'delivery'} ${i.number}`;

/** Same person, same day: same time on two tasks, or two different client sites. Warnings only. */
export function addWarnings(items: ScheduleItem[]) {
  const byDayPerson = new Map<string, ScheduleItem[]>();
  for (const i of items) {
    if (!i.date || !ACTIVE(i)) continue;
    for (const p of i.people) {
      const k = `${i.date}|${p.id}`;
      byDayPerson.set(k, [...(byDayPerson.get(k) ?? []), i]);
    }
  }
  for (const [k, list] of byDayPerson) {
    if (list.length < 2) continue;
    const pid = k.split('|')[1];
    for (const i of list) {
      const name = i.people.find((p) => p.id === pid)?.name ?? 'The same person';
      for (const o of list) {
        if (o === i) continue;
        if (i.time && o.time && i.time === o.time) i.warnings.push(`${name} has ${tag(o)} at the same time (${o.time})`);
        else if (o.site_id !== i.site_id) i.warnings.push(`${name} is also on ${tag(o)} at ${o.site_name} that day`);
      }
    }
  }
  for (const i of items) i.warnings = [...new Set(i.warnings)];
  return items;
}

/** Warnings for planning one person on one date (used by the scheduling dialogs before saving). */
export async function dayWarnings(q: Queryable, u: CurrentUser, userIds: string[], date: string, draft: { site_id: string; time: string | null; exclude?: string }) {
  const items = (await load(q, u, { date, userIds, open: true })).filter((i) => i.id !== draft.exclude);
  const probe: ScheduleItem = { kind: 'pickup', id: 'draft', number: 'this task', date, time: draft.time, status: 'scheduled', client_name: '', site_id: draft.site_id, site_name: '', people: [], jobs: [], unit: null, request_id: null, request_number: null, warnings: [] };
  const people = new Map<string, string>();
  for (const i of items) for (const p of i.people) if (userIds.includes(p.id)) people.set(p.id, p.name);
  for (const id of userIds) if (!people.has(id)) people.set(id, '');
  probe.people = [...people].map(([id, name]) => ({ id, name }));
  addWarnings([...items, probe]);
  return { warnings: probe.warnings, same_day: items.map((i) => ({ kind: i.kind, id: i.id, number: i.number, time: i.time, site_name: i.site_name, people: i.people.map((p) => p.name) })) };
}

export const scheduleRoutes = new Hono<AppEnv>()
  .use('*', async (c, next) => {
    requireProvider(me(c));
    await next();
  })
  .get('/', async (c) => {
    const u = me(c);
    const view = c.req.query('view') ?? 'upcoming';
    const today = manilaDate(svc(c).now());
    return tx(c, async (q) => {
      const items = await load(q, u, view === 'upcoming' ? { from: today } : view === 'past' ? { to: today } : {});
      // Upcoming also shows tasks still to arrange (no date yet) and those under way.
      const shown = view === 'upcoming' ? items.filter((i) => ACTIVE(i) || i.status === 'to_schedule') : items;
      addWarnings(shown);
      shown.sort((a, b) => (a.date ?? '0000').localeCompare(b.date ?? '0000') || (a.time ?? '99').localeCompare(b.time ?? '99'));
      return c.json({ today, items: view === 'past' ? shown.reverse() : shown });
    });
  })
  /** Who is already busy that day: shown in the scheduling dialogs before saving. */
  .get('/day', async (c) => {
    const u = me(c);
    const date = c.req.query('date') ?? '';
    const users = (c.req.query('user_ids') ?? '').split(',').filter(Boolean);
    const site = c.req.query('site_id') ?? '';
    if (!isoDate.safeParse(date).success || !users.length || users.some((x) => !uuid.safeParse(x).success) || !uuid.safeParse(site).success) throw invalid('date, user_ids and site_id are required');
    return tx(c, async (q) => c.json(await dayWarnings(q, u, users, date, { site_id: site, time: c.req.query('time') || null, exclude: c.req.query('exclude') || undefined })));
  });
