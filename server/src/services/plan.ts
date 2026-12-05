// How a committee works with one site manager (learnt at JAOA in December 2026).
//
// Areas: each area of responsibility has an owner on the committee. Jobs, planned checks, assets
// and contracts belong to an area by their own choice, or by their kind (app.area_for).
//
// The list: one ranked list of work for the site manager, agreed at each review. Members ask for
// work through the queue; only people with plan.steer rank the list or change it between reviews,
// and every change carries its reason. Safety work goes to the top and stays there until closed.
//
// The daily update: the site manager's end-of-day post, drafted from the day's records.
import { many, one, type Tx } from '../db.ts';
import { fail } from '../errors.ts';
import { addDays, daysBetween, localNow } from './schedule.ts';

export const OPEN = ['new', 'open', 'in_progress', 'on_hold'];
export const FINISHED = ['done', 'closed'];
export const SAFETY_STAYS = 'Safety items stay at the top until they are closed.';
export const DEFAULT_DAYS = 15;
export const MAX_ITEMS = 30;
// The site manager's update is due from this time each evening.
export const DAILY_DUE_FROM = '18:00';

// The area a job belongs to, as SQL over a work order aliased w: its own choice, its asset's kind,
// its kind of work, then the words of its title (as JAOA placed its work by keyword).
export const WORK_AREA = (w = 'w') =>
  `app.area_for(${w}.area_id, ${w}.category, (select ax.kind from app.assets ax where ax.tenant_id = ${w}.tenant_id and ax.id = ${w}.asset_id), null, ${w}.title)`;
// The area a renewal belongs to, over a contract aliased c.
export const CONTRACT_AREA = (c = 'c') =>
  `app.area_for(${c}.area_id, null, (select ax.kind from app.assets ax where ax.tenant_id = ${c}.tenant_id and ax.id = ${c}.asset_id), ${c}.kind, ${c}.title)`;

export async function siteDay(tx: Tx) {
  const tz = (await one(tx, `select timezone from app.tenants`))!.timezone as string;
  return { tz, ...localNow(tz) };
}

export async function ensureAreas(tx: Tx) {
  await tx.query(`select app.ensure_default_areas()`);
}

export async function areas(tx: Tx, opts: { includeArchived?: boolean } = {}) {
  return many(tx, `select x.id, x.number, x.name, x.scope, x.categories, x.asset_kinds as "assetKinds", x.contract_kinds as "contractKinds", x.keywords,
      x.owner_person_id as "ownerId", p.full_name as owner, x.owner_since as "ownerSince", x.archived_at as "archivedAt"
    from app.areas x left join app.people p on p.tenant_id = x.tenant_id and p.id = x.owner_person_id
    where $1 or x.archived_at is null order by x.number`, [!!opts.includeArchived]);
}

// People who hold any of these permissions somewhere in the community, for owner and coordinator lists.
export async function holders(tx: Tx, perms: string[]) {
  return many(tx, `select distinct p.id, p.full_name as name from app.memberships m
      join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id and r.archived_at is null
      join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    where m.status = 'active' and r.permissions && $1::text[] order by p.full_name`, [perms]);
}

export async function activeCycle(tx: Tx) {
  return one(tx, `select c.*, p.full_name as created_by_name from app.plan_cycles c
    join app.people p on p.tenant_id = c.tenant_id and p.id = c.created_by where c.status = 'active'`);
}

const STATUS_WORDS: Record<string, string> = { new: 'New', open: 'Open', in_progress: 'In progress', on_hold: 'On hold', done: 'Done',
  closed: 'Closed', cancelled: 'Cancelled' };

const JOB_COLUMNS = `w.id as "workOrderId", w.ref, w.title, w.kind, w.status, w.priority, w.safety, w.due_on as "jobDueOn",
  w.completed_at as "completedAt", ap.full_name as assignee, ar.id as "areaId", ar.number as "areaNumber", ar.name as area,
  ar.owner_person_id as "ownerId", op.full_name as owner`;
const JOB_JOINS = `left join app.people ap on ap.tenant_id = w.tenant_id and ap.id = w.assignee_person_id
  left join app.areas ar on ar.tenant_id = w.tenant_id and ar.id = ${WORK_AREA()}
  left join app.people op on op.tenant_id = ar.tenant_id and op.id = ar.owner_person_id`;

// The items of a list, in order, with where each job stands now.
export async function items(tx: Tx, cycleId: string, day: string, opts: { includeRemoved?: boolean } = {}) {
  const rows = await many(tx, `select i.id, i.position, i.commitment, i.due_on as "dueOn", i.cost_paise as "costPaise", i.safety as "listedAsSafety",
      i.removed_at as "removedAt", i.owner_person_id as "itemOwnerId", io.full_name as "itemOwner", ${JOB_COLUMNS}
    from app.plan_items i join app.work_orders w on w.tenant_id = i.tenant_id and w.id = i.work_order_id
    left join app.people io on io.tenant_id = i.tenant_id and io.id = i.owner_person_id
    ${JOB_JOINS}
    where i.cycle_id = $1 and ($2 or i.removed_at is null) order by i.removed_at nulls first, i.position`, [cycleId, !!opts.includeRemoved]);
  return rows.map(r => ({ ...r, statusLabel: STATUS_WORDS[r.status], safety: r.safety || r.listedAsSafety,
    owner: r.itemOwner ?? r.owner, ownerId: r.itemOwnerId ?? r.ownerId,
    finished: FINISHED.includes(r.status), late: !!r.dueOn && r.dueOn < day && OPEN.includes(r.status) }));
}

const PRIORITY_RANK = `case w.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end`;

// Work waiting for a place on the list: safety first, then what members asked for, then urgent,
// overdue and project work. Anything already on the active list is left out.
export async function queue(tx: Tx, cycleId: string | null, day: string) {
  const rows = await many(tx, `select ${JOB_COLUMNS}, w.plan_requested_at as "requestedAt", rq.full_name as "requestedBy", w.created_at as "createdAt",
      ${PRIORITY_RANK} as rank
    from app.work_orders w ${JOB_JOINS}
    left join app.people rq on rq.tenant_id = w.tenant_id and rq.id = w.plan_requested_by
    where w.status = any ($1::text[])
      and not exists (select 1 from app.plan_items i where i.cycle_id = $2 and i.work_order_id = w.id and i.removed_at is null)
      and (w.safety or w.plan_requested_at is not null or w.priority in ('high', 'urgent') or w.kind = 'project' or w.due_on < $3::date)
    order by w.safety desc, (w.plan_requested_at is not null) desc, ${PRIORITY_RANK}, w.due_on nulls last, w.created_at
    limit 40`, [OPEN, cycleId, day]);
  return rows.map(({ rank, ...r }) => ({ ...r, statusLabel: STATUS_WORDS[r.status],
    why: r.safety ? 'Safety' : r.requestedBy ? `Asked for by ${r.requestedBy}` : r.priority === 'urgent' ? 'Urgent'
      : r.jobDueOn && r.jobDueOn < day ? 'Overdue' : r.kind === 'project' ? 'Project' : r.priority === 'high' ? 'High priority' : 'Waiting' }));
}

export async function safetyOpen(tx: Tx) {
  return many(tx, `select ${JOB_COLUMNS}, w.safety_at as "safetyAt" from app.work_orders w ${JOB_JOINS}
    where w.safety and w.status = any ($1::text[]) order by w.safety_at`, [OPEN]);
}

export async function changes(tx: Tx, cycleId: string) {
  return many(tx, `select ch.id, ch.kind, ch.from_position as "fromPosition", ch.to_position as "toPosition", ch.reason, ch.changed_at as "changedAt",
      p.full_name as by, w.id as "workOrderId", w.ref, w.title
    from app.plan_changes ch join app.people p on p.tenant_id = ch.tenant_id and p.id = ch.changed_by
    join app.work_orders w on w.tenant_id = ch.tenant_id and w.id = ch.work_order_id
    where ch.cycle_id = $1 order by ch.changed_at desc`, [cycleId]);
}

// Rewrites the positions of a list's live items in the given order, keeping safety on top.
async function writeOrder(tx: Tx, cycleId: string, order: { id: string; safety: boolean }[]) {
  const sorted = [...order.filter(o => o.safety), ...order.filter(o => !o.safety)];
  for (const [i, o] of sorted.entries()) await tx.query(`update app.plan_items set position = $2 where id = $1`, [o.id, i + 1]);
  return sorted;
}

async function liveOrder(tx: Tx, cycleId: string) {
  return many<{ id: string; work_order_id: string; position: number; safety: boolean; status: string }>(tx,
    `select i.id, i.work_order_id, i.position, ((i.safety or w.safety) and w.status = any ($2::text[])) as safety, w.status
       from app.plan_items i join app.work_orders w on w.tenant_id = i.tenant_id and w.id = i.work_order_id
      where i.cycle_id = $1 and i.removed_at is null order by i.position`, [cycleId, OPEN]);
}

// Puts a safety job at the top of the active list (after any safety already there), and logs why.
export async function safetyToTop(tx: Tx, workOrderId: string, personId: string, reason: string) {
  const cycle = await activeCycle(tx);
  if (!cycle) return null;
  const order = await liveOrder(tx, cycle.id);
  const existing = order.find(o => o.work_order_id === workOrderId);
  const from = existing?.position ?? null;
  let itemId = existing?.id;
  if (!existing) {
    const w = (await one(tx, `select title from app.work_orders where id = $1`, [workOrderId]))!;
    const prior = await one(tx, `select id from app.plan_items where cycle_id = $1 and work_order_id = $2`, [cycle.id, workOrderId]);
    itemId = prior
      ? (await tx.query(`update app.plan_items set removed_at = null, safety = true where id = $1`, [prior.id]), prior.id)
      : (await one(tx, `insert into app.plan_items (cycle_id, work_order_id, position, commitment, safety, added_by)
          values ($1, $2, $3, $4, true, $5) returning id`, [cycle.id, workOrderId, order.length + 1, `Make safe: ${w.title}`.slice(0, 240), personId]))!.id;
  } else await tx.query(`update app.plan_items set safety = true where id = $1`, [existing.id]);
  const rest = order.filter(o => o.id !== itemId);
  const safeCount = rest.filter(o => o.safety).length;
  const next = [...rest.slice(0, safeCount), { id: itemId!, safety: true }, ...rest.slice(safeCount)];
  const sorted = await writeOrder(tx, cycle.id, next);
  const to = sorted.findIndex(o => o.id === itemId) + 1;
  await tx.query(`insert into app.plan_changes (cycle_id, work_order_id, kind, from_position, to_position, reason, changed_by)
    values ($1, $2, 'safety', $3, $4, $5, $6)`, [cycle.id, workOrderId, from, to, reason, personId]);
  return { cycleId: cycle.id, position: to };
}

export type ListEntry = { workOrderId: string; commitment: string; dueOn?: string | null; costPaise?: string | null; ownerId?: string | null };

// Starts the next list. The list it replaces is closed, and each of its items is marked done,
// carried to the new list or dropped. Open safety work joins the top even if it was left out.
export async function startCycle(tx: Tx, personId: string, b: { startsOn: string; days: number; entries: ListEntry[] }) {
  const ids = b.entries.map(e => e.workOrderId);
  if (new Set(ids).size !== ids.length) fail(400, 'Each job can be on the list once.', 'invalid');
  const jobs = ids.length ? await many(tx, `select id, title, status, safety from app.work_orders where id = any ($1::uuid[])`, [ids]) : [];
  if (jobs.length !== ids.length) fail(400, 'Choose jobs from the queue.', 'invalid');
  if (jobs.some(j => !OPEN.includes(j.status))) fail(400, 'Only open jobs can go on the list.', 'invalid');
  const safetyLeft = await many(tx, `select id, title from app.work_orders where safety and status = any ($1::text[]) and not (id = any ($2::uuid[]))
    order by safety_at`, [OPEN, ids]);
  const entries: (ListEntry & { safety: boolean })[] = [
    ...b.entries.map(e => ({ ...e, safety: !!jobs.find(j => j.id === e.workOrderId)!.safety })),
    ...safetyLeft.map(s => ({ workOrderId: s.id, commitment: `Make safe: ${s.title}`.slice(0, 240), safety: true })),
  ];
  if (entries.length > MAX_ITEMS) fail(400, `Keep the list to ${MAX_ITEMS} jobs or fewer; the rest wait in the queue.`, 'invalid');
  if (!entries.length) fail(400, 'Put at least one job on the list.', 'invalid');
  const ordered = [...entries.filter(e => e.safety), ...entries.filter(e => !e.safety)];

  const prev = await activeCycle(tx);
  const closed = prev ? await closeCycle(tx, prev.id, personId, new Set(ids.concat(safetyLeft.map(s => s.id))), b.startsOn) : null;
  const number = ((await one(tx, `select coalesce(max(number), 0)::int as n from app.plan_cycles`))!.n as number) + 1;
  const endsOn = addDays(b.startsOn, b.days - 1);
  const cycle = (await one(tx, `insert into app.plan_cycles (number, starts_on, ends_on, created_by) values ($1, $2, $3, $4) returning id`,
    [number, b.startsOn, endsOn, personId]))!;
  for (const [i, e] of ordered.entries()) {
    await tx.query(`insert into app.plan_items (cycle_id, work_order_id, position, commitment, due_on, cost_paise, safety, owner_person_id, added_by)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [cycle.id, e.workOrderId, i + 1, e.commitment, e.dueOn ?? null, e.costPaise ?? null, e.safety, e.ownerId ?? null, personId]);
  }
  return { id: cycle.id, number, startsOn: b.startsOn, endsOn, items: ordered.length, addedSafety: safetyLeft.length, closed };
}

async function closeCycle(tx: Tx, cycleId: string, personId: string, carried: Set<string>, closedOn: string) {
  const rows = await many(tx, `select i.work_order_id, i.due_on, i.removed_at, w.status, w.completed_at
    from app.plan_items i join app.work_orders w on w.tenant_id = i.tenant_id and w.id = i.work_order_id where i.cycle_id = $1`, [cycleId]);
  const outcomes: Record<string, { state: string; late: boolean }> = {};
  for (const r of rows) {
    const finished = FINISHED.includes(r.status);
    const state = finished ? 'done' : carried.has(r.work_order_id) && !r.removed_at ? 'carried' : 'dropped';
    const doneDay = r.completed_at ? new Date(r.completed_at).toISOString().slice(0, 10) : closedOn;
    outcomes[r.work_order_id] = { state, late: !!r.due_on && (finished ? doneDay > r.due_on : closedOn > r.due_on) };
  }
  await tx.query(`update app.plan_cycles set status = 'closed', closed_by = $2, closed_at = now(), outcomes = $3 where id = $1`,
    [cycleId, personId, JSON.stringify(outcomes)]);
  const n = (s: string) => Object.values(outcomes).filter(o => o.state === s).length;
  return { done: n('done'), carried: n('carried'), dropped: n('dropped') };
}

export type Change = { kind: 'added' | 'moved' | 'removed'; workOrderId: string; toPosition?: number | null; commitment?: string | null;
  dueOn?: string | null; costPaise?: string | null; reason: string };

// A change to the active list between reviews. Safety stays on top: a safety item cannot be moved
// below other work or taken off while it is open, and nothing else can go above it.
export async function changeList(tx: Tx, personId: string, c: Change) {
  const cycle = await activeCycle(tx) ?? fail(409, 'Start a list first.', 'no_list');
  const order = await liveOrder(tx, cycle.id);
  const job = await one(tx, `select id, title, status, safety from app.work_orders where id = $1`, [c.workOrderId]) ?? fail(404, 'That job was not found.', 'not_found');
  const current = order.find(o => o.work_order_id === c.workOrderId);
  const safeCount = order.filter(o => o.safety).length;
  let from: number | null = current?.position ?? null, to: number | null = null;

  if (c.kind === 'added') {
    if (current) fail(409, 'That job is already on the list.', 'duplicate');
    if (!OPEN.includes(job.status)) fail(400, 'Only open jobs can go on the list.', 'invalid');
    if (order.length >= MAX_ITEMS) fail(400, `The list is full at ${MAX_ITEMS}; take something off first.`, 'invalid');
    if (!c.commitment) fail(400, 'Say what will be done by the next review.', 'invalid');
    const safe = !!job.safety;
    const prior = await one(tx, `select id from app.plan_items where cycle_id = $1 and work_order_id = $2`, [cycle.id, job.id]);
    const id = prior
      ? (await tx.query(`update app.plan_items set removed_at = null, commitment = $2, due_on = $3, cost_paise = $4, safety = $5 where id = $1`,
          [prior.id, c.commitment, c.dueOn ?? null, c.costPaise ?? null, safe]), prior.id)
      : (await one(tx, `insert into app.plan_items (cycle_id, work_order_id, position, commitment, due_on, cost_paise, safety, added_by)
          values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`, [cycle.id, job.id, order.length + 1, c.commitment, c.dueOn ?? null, c.costPaise ?? null, safe, personId]))!.id;
    const want = Math.min(Math.max(c.toPosition ?? order.length + 1, 1), order.length + 1);
    if (!safe && want <= safeCount && c.toPosition) fail(409, SAFETY_STAYS, 'safety_first');
    const next = [...order.map(o => ({ id: o.id, safety: o.safety }))];
    next.splice(safe ? Math.min(want, safeCount + 1) - 1 : Math.max(want, safeCount + 1) - 1, 0, { id, safety: safe });
    const sorted = await writeOrder(tx, cycle.id, next);
    to = sorted.findIndex(o => o.id === id) + 1;
  } else if (c.kind === 'moved') {
    if (!current) fail(404, 'That job is not on the list.', 'not_found');
    const want = Math.min(Math.max(c.toPosition ?? 0, 1), order.length);
    if (!c.toPosition) fail(400, 'Choose the new position.', 'invalid');
    if (want === current!.position) fail(400, 'That is where it is already.', 'invalid');
    if (current!.safety ? want > safeCount : want <= safeCount) fail(409, SAFETY_STAYS, 'safety_first');
    const rest = order.filter(o => o.id !== current!.id).map(o => ({ id: o.id, safety: o.safety }));
    rest.splice(want - 1, 0, { id: current!.id, safety: current!.safety });
    await writeOrder(tx, cycle.id, rest);
    to = want;
  } else {
    if (!current) fail(404, 'That job is not on the list.', 'not_found');
    if (current!.safety && OPEN.includes(current!.status)) fail(409, SAFETY_STAYS, 'safety_first');
    await tx.query(`update app.plan_items set removed_at = now() where id = $1`, [current!.id]);
    await writeOrder(tx, cycle.id, order.filter(o => o.id !== current!.id).map(o => ({ id: o.id, safety: o.safety })));
  }
  await tx.query(`insert into app.plan_changes (cycle_id, work_order_id, kind, from_position, to_position, reason, changed_by)
    values ($1, $2, $3, $4, $5, $6, $7)`, [cycle.id, job.id, c.kind, from, to, c.reason, personId]);
  return { cycleNumber: cycle.number as number, ref: (await one(tx, `select ref from app.work_orders where id = $1`, [job.id]))!.ref as string, from, to };
}

// What the committee sees at a glance: the list's state, its top items and what needs a decision.
export async function summary(tx: Tx, day: string) {
  const cycle = await activeCycle(tx);
  const safety = await safetyOpen(tx);
  if (!cycle) return { cycle: null, top: [], total: 0, done: 0, late: 0, safety, queued: (await queue(tx, null, day)).length };
  const list = await items(tx, cycle.id, day);
  return { cycle: { id: cycle.id, number: cycle.number, startsOn: cycle.starts_on, endsOn: cycle.ends_on,
      daysLeft: Math.max(0, daysBetween(day, cycle.ends_on)), reviewDue: day >= cycle.ends_on },
    top: list.slice(0, 5), total: list.length, done: list.filter(i => i.finished).length, late: list.filter(i => i.late).length,
    safety, queued: (await queue(tx, cycle.id, day)).length };
}

// ------------------------------------------------------------------------------------------------
// The daily update
// ------------------------------------------------------------------------------------------------
const LOCAL_DAY = (col: string) => `(${col} at time zone (select timezone from app.tenants))::date`;

export async function dailyDraft(tx: Tx, day: string) {
  const done = await many(tx, `select w.ref, w.title, ar.name as area from app.work_orders w
      left join app.areas ar on ar.tenant_id = w.tenant_id and ar.id = ${WORK_AREA()}
    where w.completed_at is not null and ${LOCAL_DAY('w.completed_at')} = $1::date order by w.completed_at limit 20`, [day]);
  const raised = await many(tx, `select w.ref, w.title, w.kind, w.safety from app.work_orders w
    where ${LOCAL_DAY('w.created_at')} = $1::date order by w.created_at limit 20`, [day]);
  const checks = await one(tx, `select count(*) filter (where status = 'done')::int as done, count(*) filter (where status in ('skipped', 'blocked'))::int as missed
    from app.routine_checks where occurrence_on = $1::date`, [day]);
  const overdue = (await one(tx, `select count(*)::int as n from app.work_orders where status = any ($1::text[]) and due_on < $2::date`, [OPEN, day]))!.n;
  const cycle = await activeCycle(tx);
  const list = cycle ? await items(tx, cycle.id, day) : [];
  const safety = await safetyOpen(tx);
  return {
    day, done, raised, checks: { done: checks?.done ?? 0, missed: checks?.missed ?? 0 }, overdue,
    list: cycle ? { number: cycle.number, total: list.length, done: list.filter(i => i.finished).length, late: list.filter(i => i.late).length,
      moving: list.filter(i => !i.finished).slice(0, 5).map(i => ({ position: i.position, ref: i.ref, title: i.title, status: i.statusLabel })) } : null,
    safety: safety.map(s => ({ ref: s.ref, title: s.title, status: STATUS_WORDS[s.status] })),
  };
}

export async function dailyUpdates(tx: Tx, personId: string, days: number) {
  const rows = await many(tx, `select d.id, d.day, d.note, d.summary, d.revisions, d.posted_at as "postedAt", p.full_name as "postedBy",
      coalesce((select json_agg(json_build_object('name', rp.full_name, 'at', r.read_at) order by r.read_at)
         from app.daily_update_reads r join app.people rp on rp.tenant_id = r.tenant_id and rp.id = r.person_id where r.update_id = d.id), '[]') as "readBy",
      exists (select 1 from app.daily_update_reads r where r.update_id = d.id and r.person_id = $1) as "readByMe"
    from app.daily_updates d join app.people p on p.tenant_id = d.tenant_id and p.id = d.posted_by
    order by d.day desc limit $2`, [personId, days]);
  return rows;
}

export async function dailyDue(tx: Tx, day: string, minute: string) {
  const posted = await one(tx, `select id, posted_at, revisions from app.daily_updates where day = $1`, [day]);
  return { due: !posted && minute >= DAILY_DUE_FROM, posted: !!posted, postedAt: posted?.posted_at ?? null, from: DAILY_DUE_FROM };
}
