// A site's scorecard for a calendar month: how the work was done against the targets.
//
// The same card feeds the site's scorecard page, the operator's portfolio, the client's monthly
// report and the AGM pack. Each measure is null when there was nothing to measure (an association
// that does not use check-in has no attendance), so a site is never marked down for a module it does
// not run. The month that includes today is measured up to yesterday for planned work, shifts and
// rounds, and up to now for jobs, and is marked partial.
import { many, one, type Tx } from '../db.ts';
import { routineDays } from './operations.ts';
import { addDays, localNow } from './schedule.ts';
import { jobClocks, periodScore, RESPONDED_AT, siteSla } from './sla.ts';

const pct = (n: number, d: number) => d ? Math.round((n / d) * 1000) / 10 : null;
export const monthEnd = (first: string) => addDays(new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7), 1)).toISOString().slice(0, 10), -1);
export const shiftMonth = (first: string, n: number) => new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 10);
export const monthLabel = (first: string) => new Date(first + 'T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// Attendance and patrols have their own targets, the same for every site; jobs and planned checks are
// held to the contract's (or the site's standard) target.
export const TARGETS = { attendance: 98, patrols: 95 } as const;

export type CardOptions = { categories?: string[] | null; money?: boolean };
export type MonthCard = Awaited<ReturnType<typeof rangeCard>>;

async function siteToday(tx: Tx) {
  const tz = (await one(tx, `select timezone from app.tenants`))!.timezone as string;
  return { tz, now: localNow(tz) };
}

// The month that holds today, as YYYY-MM-01, in the site's time zone.
export async function currentMonth(tx: Tx) {
  return (await siteToday(tx)).now.day.slice(0, 8) + '01';
}

export async function monthCard(tx: Tx, first: string, opts: CardOptions = {}) {
  return rangeCard(tx, first, monthEnd(first), opts);
}

// The same card for any run of days (a financial year for the AGM pack).
export async function rangeCard(tx: Tx, first: string, end: string, opts: CardOptions = {}) {
  const categories = opts.categories ?? null;
  const { tz, now } = await siteToday(tx);
  const today = now.day;
  const to = end < today ? end : today;
  const wholeTo = end < today ? end : addDays(today, -1);          // whole days only
  const base = await periodScore(tx, first, to, categories);

  // Patrol rounds: due rounds with every checkpoint scanned that day. Counted from the site's first
  // scan: before that it did not use checkpoints.
  let patrolDue = 0, patrolDone = 0;
  const scanned = (await one(tx, `select min(day)::text as d from app.patrol_scans`))?.d as string | null;
  const rounds = scanned && wholeTo >= first ? await many(tx, `select r.*, '' as place from app.routines r
    where r.archived_at is null and cardinality(r.checkpoint_ids) > 0 and ($1::text[] is null or r.category = any ($1))`, [categories]) : [];
  if (rounds.length) {
    const from = first > scanned! ? first : scanned!;
    const days = from <= wholeTo ? (await routineDays(tx, rounds, from, wholeTo, now)).filter(d => d.status !== 'upcoming') : [];
    const scans = await many(tx, `select routine_id, day::text as day, count(distinct checkpoint_id)::int as n from app.patrol_scans
      where routine_id = any ($1) and day between $2 and $3 group by 1, 2`, [rounds.map(r => r.id), from, wholeTo]);
    const need = new Map(rounds.map(r => [r.id as string, (r.checkpoint_ids as string[]).length]));
    const got = new Map(scans.map(s => [`${s.routine_id}|${s.day}`, s.n as number]));
    for (const d of days) {
      patrolDue++;
      if ((got.get(`${d.routine_id}|${d.day}`) ?? 0) >= need.get(d.routine_id)!) patrolDone++;
    }
  }

  // Attendance: each rostered shift (the standing shift, or the day's change; none on a day off)
  // against the check-ins. A person counts from their first check-in or the day they joined, whichever
  // is earlier, and only once the site has begun using check-in.
  const checkIns = (await one(tx, `select min(day)::text as d from app.attendance`))?.d as string | null;
  const att = checkIns && wholeTo >= first ? await one(tx, `with standing as (
        select distinct on (m.person_id) m.person_id, m.shift_id,
          least((m.created_at at time zone $4)::date, (select min(a.day) from app.attendance a where a.person_id = m.person_id)) as began
        from app.memberships m join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
        where m.status = 'active' and m.shift_id is not null order by m.person_id, m.created_at),
      due as (
        select s.person_id, d::date as day, case when r.id is null then s.shift_id else r.shift_id end as shift_id
        from standing s cross join generate_series(greatest($1::date, s.began, $3::date), $2::date, '1 day') d
        left join app.roster_entries r on r.person_id = s.person_id and r.day = d::date)
    select count(*)::int as due, count(a.id)::int as present, count(a.id) filter (where a.late_minutes = 0)::int as on_time,
      count(a.id) filter (where a.within_site is false)::int as away
    from due x left join app.attendance a on a.person_id = x.person_id and a.day = x.day and a.shift_id = x.shift_id
    where x.shift_id is not null`, [first, wholeTo, checkIns, tz]) : null;

  // The gate: visits, and how homes answered.
  const gate = (await one(tx, `select count(*) filter (where status in ('inside', 'left'))::int as visits,
      count(*) filter (where kind = 'delivery' and status in ('inside', 'left'))::int as deliveries,
      count(*) filter (where status = 'turned_away')::int as turned_away,
      count(*) filter (where approved_via = 'app')::int as in_app,
      count(*) filter (where approved_via = 'pass')::int as by_pass,
      count(*) filter (where approved_via = 'guard')::int as by_guard,
      percentile_cont(0.5) within group (order by extract(epoch from decided_at - requested_at) / 60)
        filter (where approved_via = 'app' and decided_at is not null) as answer_min
    from app.gate_entries where (requested_at at time zone $3)::date between $1 and $2`, [first, to, tz]))!;

  const work = (await one(tx, `select count(*) filter (where kind = 'request')::int as requests, count(*) filter (where kind = 'incident')::int as incidents,
      count(*) filter (where kind = 'maintenance')::int as maintenance
    from app.work_orders where status <> 'cancelled' and kind <> 'project' and ($3::text[] is null or category = any ($3))
      and (created_at at time zone $4)::date between $1 and $2`, [first, to, categories, tz]))!;
  const closed = (await one(tx, `select count(*)::int as n from app.work_orders where status in ('done', 'closed') and kind <> 'project'
      and ($3::text[] is null or category = any ($3)) and (coalesce(completed_at, closed_at) at time zone $4)::date between $1 and $2`, [first, to, categories, tz]))!;
  const openAtEnd = (await one(tx, `select count(*)::int as n, min(created_at) as oldest from app.work_orders
    where kind in ('request', 'incident') and status <> 'cancelled' and ($2::text[] is null or category = any ($2))
      and (created_at at time zone $3)::date <= $1
      and (coalesce(completed_at, closed_at) is null or (coalesce(completed_at, closed_at) at time zone $3)::date > $1)`, [to, categories, tz]))!;
  const bookings = (await one(tx, `select count(*)::int as n, coalesce(sum(extract(epoch from ends_at - starts_at) / 3600), 0)::float8 as hours
    from app.bookings where status = 'confirmed' and (starts_at at time zone $3)::date between $1 and $2`, [first, to, tz]))!;

  let money = null;
  if (opts.money) {
    const flow = (await one(tx, `select coalesce(sum(l.debit_paise) filter (where j.kind = 'charge'), 0)::bigint as billed,
        coalesce(sum(l.credit_paise) filter (where j.kind = 'receipt'), 0)::bigint as collected
      from app.journal_lines l join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id
      join app.ledger_accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id and a.system_key = 'receivables'
      where j.txn_date between $1 and $2`, [first, to]))!;
    const owed = (await one(tx, `select coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint as n
      from app.journal_lines l join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id
      join app.ledger_accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id and a.system_key = 'receivables'
      where j.txn_date <= $1`, [to]))!;
    money = { billed: Number(flow.billed), collected: Number(flow.collected), collectionPct: pct(Number(flow.collected), Number(flow.billed)),
      outstanding: Number(owed.n) };
  }

  return {
    month: first.slice(0, 7), from: first, to, partial: to < end, target: base.target,
    responsePct: base.responsePct, responseDue: base.responseDue, fixPct: base.fixPct, fixDue: base.fixDue,
    plannedPct: base.plannedPct, plannedDue: base.plannedDue,
    patrolPct: pct(patrolDone, patrolDue), patrolDue, patrolsIncomplete: patrolDue - patrolDone, patrolTarget: TARGETS.patrols as number,
    attendancePct: att?.due ? pct(att.present, att.due) : null, onTimePct: att?.present ? pct(att.on_time, att.present) : null,
    shiftsDue: (att?.due ?? 0) as number, shiftsMissed: att ? att.due - att.present : 0, awayFromSite: (att?.away ?? 0) as number,
    attendanceTarget: TARGETS.attendance as number,
    gate: { visits: gate.visits as number, deliveries: gate.deliveries as number, turnedAway: gate.turned_away as number, inApp: gate.in_app as number,
      byPass: gate.by_pass as number, byGuard: gate.by_guard as number, answeredInAppPct: pct(gate.in_app, gate.in_app + gate.by_guard),
      answerMinutes: gate.answer_min === null ? null : Math.round(Number(gate.answer_min) * 10) / 10 },
    work: { requests: work.requests as number, incidents: work.incidents as number, maintenance: work.maintenance as number, closed: closed.n as number,
      openAtEnd: openAtEnd.n as number, oldestOpen: openAtEnd.oldest as Date | null },
    bookings: { count: bookings.n as number, hours: Math.round(Number(bookings.hours) * 10) / 10 },
    money,
  };
}

// The measures held to a target, with their value and whether each was met.
export function measures(c: MonthCard) {
  return [
    { key: 'response', label: 'Requests answered within time', value: c.responsePct, target: c.target, count: c.responseDue, unit: 'requests' },
    { key: 'fix', label: 'Requests fixed within time', value: c.fixPct, target: c.target, count: c.fixDue, unit: 'requests' },
    { key: 'planned', label: 'Planned checks on time', value: c.plannedPct, target: c.target, count: c.plannedDue, unit: 'checks' },
    { key: 'patrols', label: 'Patrol rounds complete', value: c.patrolPct, target: c.patrolTarget, count: c.patrolDue, unit: 'rounds' },
    { key: 'attendance', label: 'Rostered shifts attended', value: c.attendancePct, target: c.attendanceTarget, count: c.shiftsDue, unit: 'shifts' },
  ].map(m => ({ ...m, met: m.value === null ? null : m.value >= m.target }));
}

// How far the month fell short overall: the points short of target, added across the measures
// (0 when every one was met).
export function pointsShort(c: MonthCard) {
  return Math.round(measures(c).reduce((s, m) => s + (m.value === null ? 0 : Math.max(0, m.target - m.value)), 0) * 10) / 10;
}

// One compact row per month, oldest first, ending with the given month. Leading months with nothing
// measured (before the site started) are dropped.
export async function trend(tx: Tx, last: string, count: number, opts: CardOptions = {}) {
  const rows = [];
  for (let i = count - 1; i >= 0; i--) {
    const c = await monthCard(tx, shiftMonth(last, -i), opts);
    rows.push({ month: c.month, partial: c.partial, target: c.target, responsePct: c.responsePct, fixPct: c.fixPct, plannedPct: c.plannedPct,
      patrolPct: c.patrolPct, attendancePct: c.attendancePct, collectionPct: c.money?.collectionPct ?? null,
      requests: c.work.requests + c.work.incidents, visits: c.gate.visits, bookings: c.bookings.count, short: pointsShort(c) });
  }
  const firstMeasured = rows.findIndex(r => [r.responsePct, r.fixPct, r.plannedPct, r.patrolPct, r.attendancePct].some(v => v !== null));
  return firstMeasured < 0 ? [] : rows.slice(firstMeasured);
}

// Jobs by kind of work: how many were raised and closed, and how many requests were fixed within time.
export async function jobsByCategory(tx: Tx, first: string, categories: string[] | null = null) {
  const { tz } = await siteToday(tx);
  const sla = await siteSla(tx);
  const jobs = await many(tx, `select w.category, w.kind, w.priority, w.status, w.created_at, w.completed_at, ${RESPONDED_AT()} as responded_at
    from app.work_orders w where w.kind in ('request', 'incident', 'maintenance') and w.status <> 'cancelled'
      and ($3::text[] is null or w.category = any ($3)) and (w.created_at at time zone $4)::date between $1 and $2`,
    [first, monthEnd(first), categories, tz]);
  const out = new Map<string, { category: string; raised: number; incidents: number; maintenance: number; closed: number; fixDue: number; fixMet: number }>();
  for (const j of jobs) {
    const r = out.get(j.category) ?? { category: j.category, raised: 0, incidents: 0, maintenance: 0, closed: 0, fixDue: 0, fixMet: 0 };
    r.raised++;
    if (j.kind === 'incident') r.incidents++;
    if (j.kind === 'maintenance') r.maintenance++;
    if (['done', 'closed'].includes(j.status)) r.closed++;
    if (j.kind !== 'maintenance') {
      const s = jobClocks(sla, j).fix.state;
      if (s !== 'ok' && s !== 'risk') { r.fixDue++; if (s === 'met') r.fixMet++; }
    }
    out.set(j.category, r);
  }
  return [...out.values()].map(r => ({ ...r, fixPct: pct(r.fixMet, r.fixDue) })).sort((a, b) => b.raised - a.raised);
}

// What fell short in a month: requests and incidents that missed their fix time, and the planned
// checks missed, skipped, blocked or done late, by routine.
export async function shortfalls(tx: Tx, first: string, categories: string[] | null = null) {
  const { tz, now } = await siteToday(tx);
  const end = monthEnd(first);
  const sla = await siteSla(tx);
  const jobs = await many(tx, `select w.id, w.ref, w.title, w.kind, w.priority, w.category, w.status, w.created_at, w.completed_at,
      ${RESPONDED_AT()} as responded_at
    from app.work_orders w where w.kind in ('request', 'incident') and w.status <> 'cancelled' and ($3::text[] is null or w.category = any ($3))
      and (w.created_at at time zone $4)::date between $1 and $2 order by w.created_at`, [first, end, categories, tz]);
  const late = jobs.map(j => ({ j, fix: jobClocks(sla, j).fix })).filter(x => x.fix.state === 'missed' || x.fix.state === 'late')
    .map(({ j, fix }) => ({ id: j.id as string, ref: j.ref as string, title: j.title as string, kind: j.kind as string, priority: j.priority as string,
      category: j.category as string, status: j.status as string, createdAt: j.created_at, completedAt: j.completed_at,
      overByMinutes: Math.max(0, Math.round(((j.completed_at ? new Date(j.completed_at).getTime() : Date.now()) - new Date(fix.dueAt).getTime()) / 60_000)) }))
    .sort((a, b) => b.overByMinutes - a.overByMinutes);
  const routines = await many(tx, `select r.*, '' as place from app.routines r where r.archived_at is null
    and ($1::text[] is null or r.category = any ($1))`, [categories]);
  const last = end < now.day ? end : addDays(now.day, -1);
  const days = last >= first ? await routineDays(tx, routines, first, last, now) : [];
  const byRoutine = new Map<string, { title: string; category: string; due: number; missed: number; skipped: number; blocked: number; late: number }>();
  for (const d of days) {
    if (d.status === 'upcoming') continue;
    const r = byRoutine.get(d.routine_id) ?? { title: d.title, category: d.category, due: 0, missed: 0, skipped: 0, blocked: 0, late: 0 };
    r.due++;
    if (d.status === 'missed') r.missed++;
    else if (d.status === 'skipped') r.skipped++;
    else if (d.status === 'blocked') r.blocked++;
    else if (d.late) r.late++;
    byRoutine.set(d.routine_id, r);
  }
  const checks = [...byRoutine.values()].map(r => ({ ...r, short: r.missed + r.skipped + r.blocked + r.late })).filter(r => r.short > 0)
    .sort((a, b) => b.short - a.short);
  return { lateJobs: late.slice(0, 12), lateJobsCount: late.length, checks: checks.slice(0, 10), checksCount: checks.length };
}
