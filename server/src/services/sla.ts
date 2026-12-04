// Service levels: the two clocks every job carries, and the site scorecard read straight off the jobs
// and the planned checks.
//
//   response clock: raised → given to someone (or started)
//   fix clock:      raised → done
//
// The targets come from the live service contract covering the site (the one that includes
// management, or the earliest), or the standard targets when the site runs itself.
import { many, one, type Tx } from '../db.ts';
import { routineDays } from './operations.ts';
import { addDays, localNow } from './schedule.ts';

export type Sla = { response_minutes: Record<string, number>; fix_minutes: Record<string, number>; planned_compliance_target_pct: number };
export type ClockState = 'ok' | 'risk' | 'late' | 'met' | 'missed';
export type Clock = { dueAt: string; totalMinutes: number; minutesLeft: number; usedPct: number; state: ClockState };

export async function siteSla(tx: Tx): Promise<Sla> {
  const r = await one(tx, `select c.sla from app.contract_sites cs
      join app.service_contracts c on c.operator_id = cs.operator_id and c.id = cs.contract_id
     where app.contract_live(c.status, c.starts_on, c.ends_on)
     order by 'management' = any (c.services) desc, c.starts_on limit 1`);
  const std = (await one(tx, `select app.standard_sla() as sla`))!.sla as Sla;
  const sla = (r?.sla ?? std) as Sla;
  return { response_minutes: { ...std.response_minutes, ...sla.response_minutes }, fix_minutes: { ...std.fix_minutes, ...sla.fix_minutes },
    planned_compliance_target_pct: sla.planned_compliance_target_pct ?? std.planned_compliance_target_pct };
}

// A clock that started at `from` with `minutes` to run. Amber when less than a quarter of the time is left.
export function clock(from: Date | string, minutes: number, doneAt: Date | string | null, now = new Date()): Clock {
  const start = new Date(from).getTime();
  const due = start + minutes * 60_000;
  const end = doneAt ? new Date(doneAt).getTime() : now.getTime();
  const left = Math.round((due - end) / 60_000);
  const usedPct = Math.max(0, Math.min(100, Math.round(((end - start) / (minutes * 60_000)) * 100)));
  const state: ClockState = doneAt ? (end <= due ? 'met' : 'missed') : left < 0 ? 'late' : left < minutes / 4 ? 'risk' : 'ok';
  return { dueAt: new Date(due).toISOString(), totalMinutes: minutes, minutesLeft: left, usedPct, state };
}

// When a job was first answered: given to someone, or started, whichever came first. A job raised
// with a person already named was answered when it was raised.
export const RESPONDED_AT = (w = 'w') => `least(
  (select min(u.at) from app.work_updates u where u.tenant_id = ${w}.tenant_id and u.work_order_id = ${w}.id and u.kind = 'assigned'),
  ${w}.started_at,
  case when ${w}.assignee_person_id is not null and not exists (select 1 from app.work_updates u
         where u.tenant_id = ${w}.tenant_id and u.work_order_id = ${w}.id and u.kind = 'assigned') then ${w}.created_at end)`;

export function jobClocks(sla: Sla, w: { priority: string; created_at: Date | string; responded_at: Date | string | null;
  completed_at: Date | string | null; status: string }, now = new Date()) {
  const finished = w.completed_at ?? (['closed', 'cancelled'].includes(w.status) ? now : null);
  return {
    response: clock(w.created_at, sla.response_minutes[w.priority] ?? sla.response_minutes.normal, w.responded_at ?? finished, now),
    fix: clock(w.created_at, sla.fix_minutes[w.priority] ?? sla.fix_minutes.normal, finished, now),
  };
}

const pct = (n: number, d: number) => d ? Math.round((n / d) * 1000) / 10 : null;

// The kinds of work each contracted service covers. An operator is measured only on the work it was
// hired for: a security contract on security jobs and patrols, not on the plumbing.
const SERVICE_CATEGORIES: Record<string, string[]> = {
  security: ['security'], housekeeping: ['housekeeping', 'waste'], landscaping: ['garden'], pest_control: ['general'],
  technical: ['electrical', 'plumbing', 'lifts', 'water', 'fire_safety', 'pool'],
};
// null = every kind of work (the operator manages the whole site, or the site runs itself).
export function categoriesFor(services: string[] | null | undefined): string[] | null {
  if (!services || services.includes('management') || services.includes('helpdesk')) return null;
  return [...new Set(services.flatMap(s => SERVICE_CATEGORIES[s] ?? []))];
}

// The site's scorecard over the last `days` days, read off the jobs and planned checks, for the kinds
// of work given (all of them when null).
export async function siteScorecard(tx: Tx, days = 30, categories: string[] | null = null) {
  const sla = await siteSla(tx);
  const tz = (await one(tx, `select timezone from app.tenants`))!.timezone as string;
  const now = { tz, ...localNow(tz) };
  const since = addDays(now.day, -days);
  const jobs = await many(tx, `select w.id, w.kind, w.priority, w.status, w.created_at, w.completed_at, ${RESPONDED_AT()} as responded_at
      from app.work_orders w
     where w.kind in ('request', 'incident') and w.status <> 'cancelled' and ($2::text[] is null or w.category = any ($2))
       and (w.created_at >= $1::date or w.status not in ('done', 'closed'))`, [since, categories]);
  let respDue = 0, respMet = 0, fixDue = 0, fixMet = 0, open = 0, late = 0, risk = 0, raised = 0;
  for (const j of jobs) {
    const c = jobClocks(sla, j);
    if (new Date(j.created_at) >= new Date(since)) raised++;
    if (c.response.state === 'met' || c.response.state === 'missed' || c.response.state === 'late') {
      respDue++; if (c.response.state === 'met') respMet++;
    }
    if (c.fix.state === 'met' || c.fix.state === 'missed' || c.fix.state === 'late') {
      fixDue++; if (c.fix.state === 'met') fixMet++;
    }
    if (!['done', 'closed'].includes(j.status)) {
      open++;
      if (c.fix.state === 'late') late++;
      else if (c.fix.state === 'risk') risk++;
    }
  }
  const routines = await many(tx, `select r.*, '' as place from app.routines r where r.archived_at is null
    and ($1::text[] is null or r.category = any ($1))`, [categories]);
  const planned = (await routineDays(tx, routines, since, addDays(now.day, -1), now)).filter(d => d.status !== 'upcoming');
  const plannedOnTime = planned.filter(d => d.status === 'done' && !d.late).length;
  const approvals = await one(tx, `select count(*)::int as n from app.approval_requests where status = 'pending'`);
  const staff = await one(tx, `select count(distinct m.person_id)::int as n from app.memberships m
      where m.status = 'active' and m.contract_id is not null`);
  return {
    days, sla, categories,
    responsePct: pct(respMet, respDue), fixPct: pct(fixMet, fixDue), jobsMeasured: fixDue,
    plannedPct: pct(plannedOnTime, planned.length), plannedDue: planned.length, plannedMissed: planned.filter(d => d.status === 'missed').length,
    openJobs: open, lateJobs: late, atRiskJobs: risk, raised,
    pendingApprovals: approvals?.n ?? 0, contractStaff: staff?.n ?? 0,
  };
}

// How a site did over a past period (a calendar month for an invoice's service credit): the jobs raised
// in it and whether they were answered and fixed within time, and the planned checks due in it.
export async function periodScore(tx: Tx, from: string, to: string, categories: string[] | null = null) {
  const sla = await siteSla(tx);
  const tz = (await one(tx, `select timezone from app.tenants`))!.timezone as string;
  const now = { tz, ...localNow(tz) };
  const jobs = await many(tx, `select w.id, w.priority, w.status, w.created_at, w.completed_at, ${RESPONDED_AT()} as responded_at
      from app.work_orders w join app.tenants t on t.id = w.tenant_id
     where w.kind in ('request', 'incident') and w.status <> 'cancelled' and ($3::text[] is null or w.category = any ($3))
       and (w.created_at at time zone t.timezone)::date between $1::date and $2::date`, [from, to, categories]);
  let respDue = 0, respMet = 0, fixDue = 0, fixMet = 0;
  for (const j of jobs) {
    const c = jobClocks(sla, j);
    if (c.response.state !== 'ok' && c.response.state !== 'risk') { respDue++; if (c.response.state === 'met') respMet++; }
    if (c.fix.state !== 'ok' && c.fix.state !== 'risk') { fixDue++; if (c.fix.state === 'met') fixMet++; }
  }
  const routines = await many(tx, `select r.*, '' as place from app.routines r where r.archived_at is null
    and ($1::text[] is null or r.category = any ($1))`, [categories]);
  const last = to < now.day ? to : addDays(now.day, -1);
  const planned = last >= from ? (await routineDays(tx, routines, from, last, now)).filter(d => d.status !== 'upcoming') : [];
  return { from, to, target: sla.planned_compliance_target_pct, jobs: jobs.length, fixDue, responseDue: respDue,
    fixPct: pct(fixMet, fixDue), responsePct: pct(respMet, respDue),
    plannedDue: planned.length, plannedPct: pct(planned.filter(d => d.status === 'done' && !d.late).length, planned.length) };
}

// The service credit an operator owes for a period: for each measure below the target (requests fixed
// within time, planned checks on time), the points short, times the contract's rate per point, up to
// the cap. Only measures with something to measure count.
export function serviceCredit(score: { target: number; fixPct: number | null; plannedPct: number | null },
  terms: { perPoint: number; cap: number }) {
  const short = (v: number | null) => v === null ? 0 : Math.max(0, score.target - v);
  const points = Math.round((short(score.fixPct) + short(score.plannedPct)) * 10) / 10;
  const pctOfFee = Math.min(terms.cap, Math.round(points * terms.perPoint * 100) / 100);
  return { points, pctOfFee };
}
