// "What needs me now": the items each role's home leads with, most urgent first.
//
// Every item that runs against time carries a clock (see services/sla.ts): jobs against their fix
// target, planned checks against the end of their window. Everything here is read with the person's
// own permissions, exactly as on the full screens.
import type { FastifyInstance } from 'fastify';
import { onShift, type Actor } from '../actor.ts';
import type { Ctx, Runner, Services } from '../app.ts';
import { many, one, type Tx } from '../db.ts';
import { myHomes, IN_SCOPE, PLACE, routineDays, seeScopes, visibleRoutines } from '../services/operations.ts';
import { localNow, zonedInstant } from '../services/schedule.ts';
import { clock, jobClocks, RESPONDED_AT, siteScorecard, siteSla, type Clock, type Sla } from '../services/sla.ts';
import { siteBrand } from './community.ts';
import { gateBoard, gateForMe } from './gate.ts';
import { myDuty, patrolsToday, rosterToday } from './workforce.ts';
import * as plan from '../services/plan.ts';

export type NowItem = { type: 'job' | 'check' | 'approval'; id: string; ref: string | null; title: string; place: string | null;
  who: string | null; status: string; priority?: string; kind?: string; category?: string; clock: Clock | null; response?: Clock | null;
  to: string; needs?: any };

const OPEN = ['new', 'open', 'in_progress', 'on_hold'];
const STATE_ORDER: Record<string, number> = { late: 0, risk: 1, ok: 2, missed: 3, met: 4 };
// A job nobody has taken yet runs against its response clock; everything else against its own clock.
const running = (i: NowItem) => (i.type === 'job' && !i.who && i.response ? i.response : i.clock);
const urgency = (a: NowItem, b: NowItem) => {
  const ca = running(a), cb = running(b);
  const sa = ca ? STATE_ORDER[ca.state] : 5, sb = cb ? STATE_ORDER[cb.state] : 5;
  return sa - sb || (ca?.minutesLeft ?? 1e9) - (cb?.minutesLeft ?? 1e9) || a.title.localeCompare(b.title);
};

type JobFilter = { assignedTo?: string; raisedBy?: string; scopes?: string[] | null; kinds?: string[]; unassignedOnly?: boolean; includeDone?: boolean };

async function jobs(tx: Tx, sla: Sla, f: JobFilter): Promise<NowItem[]> {
  const statuses = f.includeDone ? [...OPEN, 'done'] : OPEN;
  const rows = await many(tx, `select w.id, w.ref, w.title, w.kind, w.category, w.priority, w.status, w.created_at, w.completed_at,
      ${RESPONDED_AT()} as responded_at, ${PLACE()} as place, u.label as unit, ap.full_name as assignee,
      (select f.rating from app.work_feedback f where f.tenant_id = w.tenant_id and f.work_order_id = w.id) as rating
    from app.work_orders w join app.property_nodes n on n.tenant_id = w.tenant_id and n.id = w.node_id
    left join app.units u on u.tenant_id = w.tenant_id and u.id = w.unit_id
    left join app.people ap on ap.tenant_id = w.tenant_id and ap.id = w.assignee_person_id
   where w.status = any ($1)
     and ($2::uuid is null or w.assignee_person_id = $2)
     and ($3::uuid is null or w.raised_by = $3)
     and ($5::boolean is false or ${IN_SCOPE(4)})
     and ($6::text[] is null or w.kind = any ($6))
     and (not $7 or w.assignee_person_id is null)
   order by w.created_at limit 200`,
    [statuses, f.assignedTo ?? null, f.raisedBy ?? null, f.scopes ?? null, f.scopes !== undefined, f.kinds ?? null, !!f.unassignedOnly]);
  return rows.map(w => {
    const c = jobClocks(sla, w);
    return { type: 'job', id: w.id, ref: w.ref, title: w.title, place: w.unit ? `${w.unit}, ${w.place}` : w.place, who: w.assignee,
      status: w.status, priority: w.priority, kind: w.kind, category: w.category,
      clock: w.status === 'done' ? null : c.fix, response: w.assignee ? null : c.response, to: `/work/orders/${w.id}`,
      // On the raiser's own home: a finished request they have not rated yet.
      needs: f.raisedBy && w.kind === 'request' && w.status === 'done' ? { rateMe: w.rating === null } : undefined } as NowItem;
  });
}

async function checksToday(tx: Tx, actor: Actor, tz: string, category?: string[]) {
  const now = { tz, ...localNow(tz) };
  const routines = (await visibleRoutines(tx, actor)).filter(r => !category || category.includes(r.category));
  const rows = await routineDays(tx, routines, now.day, now.day, now);
  return rows.map(r => {
    // A planned check runs against the end of its window, or the end of the day.
    const start = zonedInstant(now.day, r.start_time ?? '00:00', tz), end = zonedInstant(now.day, r.end_time ?? '23:59', tz);
    const minutes = Math.max(1, Math.round((end.getTime() - start.getTime()) / 60_000));
    const done = r.status === 'done' ? new Date(r.check?.performed_at ?? r.check?.recorded_at ?? end) : null;
    const c = r.status === 'upcoming' ? null : clock(start, minutes, done);
    return { type: 'check', id: `${r.routine_id}/${r.day}`, ref: r.ref, title: r.title, place: r.place, who: r.assignee,
      status: r.status, category: r.category, clock: r.status === 'missed' && c ? { ...c, state: 'late' } : c,
      to: `/work/routines/${r.routine_id}`, needs: { ...r.needs, start: r.start_time, end: r.end_time, routineId: r.routine_id, day: r.day,
        mine: r.assignee_id === actor.personId || r.backup_id === actor.personId } } as NowItem;
  });
}

async function myVotes(tx: Tx, personId: string): Promise<NowItem[]> {
  const rows = await many(tx, `select r.id, r.ref, r.title, r.amount_paise, r.created_at, p.full_name as proposer
      from app.approval_requests r
      join app.approval_stage_voters v on v.tenant_id = r.tenant_id and v.request_id = r.id and v.stage_no = r.current_stage
      left join app.approval_votes x on x.tenant_id = v.tenant_id and x.request_id = v.request_id and x.stage_no = v.stage_no and x.person_id = v.person_id
      left join app.people p on p.tenant_id = r.tenant_id and p.id = r.proposer_person_id
     where r.status = 'pending' and v.person_id = $1 and x.vote is null order by r.created_at`, [personId]);
  return rows.map(r => ({ type: 'approval', id: r.id, ref: r.ref, title: r.title, place: null, who: r.proposer, status: 'waiting',
    clock: null, to: `/approvals/${r.id}`, needs: { amountPaise: r.amount_paise, raisedAt: r.created_at } } as NowItem));
}

// The operator's people on this site, and who should be on shift now. (Attendance against the roster
// arrives with the workforce module; until then this is the roster of who is expected.)
async function staffOnDuty(tx: Tx) {
  const rows = await many(tx, `select p.id, p.full_name, r.name as role, r.key as role_key, s.name as shift,
      to_char(s.starts_at, 'HH24:MI') as starts, to_char(s.ends_at, 'HH24:MI') as ends, s.grace_minutes,
      extract(hour from now() at time zone t.timezone)::int * 60 + extract(minute from now() at time zone t.timezone)::int as local_min
    from app.memberships m join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id
    join app.tenants t on t.id = m.tenant_id
    left join app.shifts s on s.tenant_id = m.tenant_id and s.id = m.shift_id
   where m.status = 'active' and m.contract_id is not null order by r.name, p.full_name`);
  return rows.map(r => ({ id: r.id, name: r.full_name, role: r.role, roleKey: r.role_key, shift: r.shift ? `${r.shift} ${r.starts}–${r.ends}` : null,
    onShift: r.shift ? onShift(r.local_min, r.starts, r.ends, 0) : true }));
}

// The areas a committee member owns, with what is open in each and the renewals coming due.
async function myAreas(tx: Tx, personId: string, day: string) {
  const owned = await many(tx, `select id, number, name from app.areas where owner_person_id = $1 and archived_at is null order by number`, [personId]);
  if (!owned.length) return [];
  const ids = owned.map(a => a.id);
  const open = await many(tx, `select ${plan.WORK_AREA()} as area_id, count(*)::int as n, count(*) filter (where w.due_on < $3::date)::int as late
    from app.work_orders w where w.status = any ($1::text[]) and ${plan.WORK_AREA()} = any ($2::uuid[]) group by 1`, [plan.OPEN, ids, day]);
  const renewals = await many(tx, `select c.id, c.ref, c.title, c.ends_on as "endsOn", (c.ends_on - $1::date) as "daysLeft", ${plan.CONTRACT_AREA()} as area_id
    from app.asset_contracts c where c.renewed_by is null and c.archived_at is null and c.ends_on <= $1::date + c.remind_days
      and ${plan.CONTRACT_AREA()} = any ($2::uuid[]) order by c.ends_on`, [day, ids]);
  return owned.map(a => ({ ...a, openJobs: open.find(o => o.area_id === a.id)?.n ?? 0, late: open.find(o => o.area_id === a.id)?.late ?? 0,
    renewals: renewals.filter(r => r.area_id === a.id).map(({ area_id, ...r }) => r) }));
}

export async function nowFor(c: Ctx) {
  const { tx, actor } = c;
  const homes = await myHomes(tx, actor.personId);
  const premises = await one(tx, `select count(*)::int as n from app.organisation_people where person_id = $1 and ends_on is null`, [actor.personId]);
  const home = actor.home({ homes: homes.length > 0, premises: (premises?.n ?? 0) > 0 });
  const tz = (await one(tx, `select timezone from app.tenants`))!.timezone as string;
  const local = localNow(tz);
  const brand = await siteBrand(tx);
  const sla = await siteSla(tx);
  const out: Record<string, any> = { home, today: local.day, minute: local.minute, site: brand.siteName,
    operator: brand.operator ? { name: brand.operator.name, contractRef: brand.operator.contract_ref, client: brand.operator.client } : null,
    duty: actor.duty, items: [] as NowItem[] };
  if (home === 'off_duty') return out;
  // People on shifts see their shift and whether they have checked in.
  if (['gate', 'rounds', 'jobs', 'team', 'inbox', 'site'].includes(home)) out.myDuty = await myDuty(tx, actor);
  const scopes = actor.canAnywhere('operations.view') || actor.canAnywhere('operations.manage') ? seeScopes(actor) : undefined;
  const add = (xs: NowItem[]) => (out.items as NowItem[]).push(...xs);

  switch (home) {
    case 'gate': {
      const patrols = await checksToday(tx, actor, tz);
      add(patrols);
      add(await jobs(tx, sla, { raisedBy: actor.personId }));
      out.counts = { patrolsDone: patrols.filter(p => p.status === 'done').length, patrols: patrols.length };
      out.gate = await gateBoard(tx);
      out.patrols = await patrolsToday(tx, actor, true);
      break;
    }
    case 'rounds': {
      const rounds = await checksToday(tx, actor, tz);
      add(rounds);
      add(await jobs(tx, sla, { raisedBy: actor.personId }));
      out.counts = { roundsDone: rounds.filter(p => p.status === 'done').length, rounds: rounds.length };
      break;
    }
    case 'jobs': {
      const mine = await jobs(tx, sla, { assignedTo: actor.personId });
      const checks = (await checksToday(tx, actor, tz)).filter(x => x.needs?.mine);
      add(mine); add(checks);
      out.counts = { jobs: mine.length, late: mine.filter(j => j.clock?.state === 'late').length, checks: checks.length,
        checksDone: checks.filter(x => x.status === 'done').length };
      break;
    }
    case 'team': {
      const checks = await checksToday(tx, actor, tz);
      const work = await jobs(tx, sla, { scopes });
      add(checks.filter(x => ['missed', 'due', 'blocked'].includes(x.status)));
      add(work.filter(j => j.clock?.state === 'late' || j.clock?.state === 'risk' || !j.who));
      out.staff = await staffOnDuty(tx);
      if (actor.canAnywhere('workforce.manage')) {
        out.roster = await rosterToday(tx);
        out.patrols = await patrolsToday(tx, actor, false);
        out.handovers = await many(tx, `select h.id, h.day::text as day, h.team, h.body, h.issues, h.written_at, h.acknowledged_at,
            s.name as shift, w.full_name as written_by, a.full_name as acknowledged_by
          from app.shift_handovers h join app.shifts s on s.tenant_id = h.tenant_id and s.id = h.shift_id
          join app.people w on w.tenant_id = h.tenant_id and w.id = h.written_by
          left join app.people a on a.tenant_id = h.tenant_id and a.id = h.acknowledged_by
          where h.signed_off_at is null order by h.written_at desc limit 10`);
      }
      out.counts = { checks: checks.length, checksDone: checks.filter(x => x.status === 'done').length,
        missed: checks.filter(x => x.status === 'missed').length, unassigned: work.filter(j => !j.who).length,
        late: work.filter(j => j.clock?.state === 'late').length };
      break;
    }
    case 'inbox': {
      const work = await jobs(tx, sla, { scopes, kinds: ['request', 'incident'] });
      add(work);
      out.counts = { open: work.length, unassigned: work.filter(j => !j.who).length, late: work.filter(j => j.clock?.state === 'late').length,
        risk: work.filter(j => j.clock?.state === 'risk').length };
      break;
    }
    case 'site': {
      const work = await jobs(tx, sla, { scopes, includeDone: true });
      add(work.filter(j => j.status !== 'done' && (j.clock?.state === 'late' || j.clock?.state === 'risk' || !j.who)));
      add(await myVotes(tx, actor.personId));
      out.scorecard = await siteScorecard(tx);
      out.steps = { raised: work.filter(j => !j.who && j.status !== 'done').length,
        assigned: work.filter(j => j.who && ['new', 'open'].includes(j.status)).length,
        inProgress: work.filter(j => ['in_progress', 'on_hold'].includes(j.status)).length,
        toCheck: work.filter(j => j.status === 'done').length };
      out.staff = await staffOnDuty(tx);
      if (actor.canAnywhere('workforce.manage')) out.roster = await rosterToday(tx);
      if (actor.canAnywhere('gate.view') || actor.canAnywhere('gate.operate')) {
        const g = await gateBoard(tx);
        out.gate = { today: g.today, inside: g.inside.length, waiting: g.waiting.filter((e: any) => e.status === 'waiting').length, expected: g.expected.length };
      }
      // The list the committee agreed, and the end-of-day update the committee is waiting for.
      if (actor.can('plan.view', null)) out.plan = await plan.summary(tx, local.day);
      if (actor.can('daily_update.post', null)) out.dailyUpdate = await plan.dailyDue(tx, local.day, local.minute);
      break;
    }
    case 'decisions':
    case 'money': {
      add(await myVotes(tx, actor.personId));
      if (actor.canAnywhere('operations.view')) out.scorecard = await siteScorecard(tx);
      out.counts = { pendingApprovals: (await one(tx, `select count(*)::int as n from app.approval_requests where status = 'pending'`))?.n ?? 0 };
      if (actor.can('plan.view', null)) {
        out.plan = await plan.summary(tx, local.day);
        out.latestUpdate = (await plan.dailyUpdates(tx, actor.personId, 1))[0] ?? null;
        out.myAreas = await myAreas(tx, actor.personId, local.day);
      }
      break;
    }
    case 'premises':
    case 'my_home': {
      add(await jobs(tx, sla, { raisedBy: actor.personId, includeDone: true }));
      add(await myVotes(tx, actor.personId));
      out.counts = { homes: homes.length };
      out.visitors = await gateForMe(tx, actor);
      break;
    }
  }
  out.items = (out.items as NowItem[]).sort(urgency).slice(0, 60);
  return out;
}

export async function nowRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  app.get('/api/now', async req => run.auth(req, nowFor));
}
