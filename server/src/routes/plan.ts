// The committee's areas, the site manager's ranked list and the daily update (see services/plan.ts).
//
//   areas.manage       set up areas and record who owns each (office bearers, administrators)
//   plan.view          see the list, the queue, the changes and the daily updates (committee, site staff)
//   plan.request       ask for work through the queue, or flag a job as a safety matter (committee)
//   plan.steer         rank the list at each review and change it between reviews, with a reason
//   daily_update.post  post the end-of-day update (site and facility managers)
import type { FastifyInstance } from 'fastify';
import type { Actor } from '../actor.ts';
import type { Runner, Services } from '../app.ts';
import { requestHost } from '../app.ts';
import { config } from '../config.ts';
import { linkBase, queueMessages } from '../services/messaging.ts';
import { many, one, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { manages, nodeRef } from '../services/operations.ts';
import * as plan from '../services/plan.ts';
import { ASSET_KINDS, CONTRACT_KINDS } from './assets.ts';
import { siteBrand } from './community.ts';
import { CATEGORIES } from './operations.ts';
import { loadWork } from './work.ts';
import { date, idParam, rupeesToPaise, text, uuid, z } from './z.ts';

// The list covers the whole community, so it is for people whose role covers the whole community:
// someone given a role for one block sees that block's jobs on the jobs screens, not the list.
const seesPlan = (a: Actor) => a.can('plan.view', null) || a.can('plan.steer', null);
const seesAreas = (a: Actor) => seesPlan(a) || a.can('areas.manage', null) || a.canAnywhere('operations.manage');
const reason = z.string().trim().min(2, 'Give a reason').max(400);

// Area owners and coordinators come from the committee: people who can ask for work or steer the list.
async function onCommittee(tx: Tx, personId: string) {
  const ok = (await plan.holders(tx, ['plan.request', 'plan.steer', 'areas.manage'])).some(p => p.id === personId);
  if (!ok) fail(400, 'Choose someone on the committee.', 'invalid');
  return (await one(tx, `select full_name from app.people where id = $1`, [personId]))!.full_name as string;
}

async function siteRoot(tx: Tx) {
  const n = await one(tx, `select id from app.property_nodes where parent_id is null and archived_at is null order by sort_order, created_at limit 1`);
  return nodeRef(tx, n!.id);
}

export async function planRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  // ------------------------------------------------------------------------------------ areas
  app.get('/api/areas', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesAreas(actor)) forbidden();
    const { day } = await plan.siteDay(tx);
    await plan.ensureAreas(tx);
    const list = await plan.areas(tx);
    const open = await many(tx, `select ${plan.WORK_AREA()} as area_id, count(*)::int as n,
        count(*) filter (where w.safety)::int as safety, count(*) filter (where w.due_on < $2::date)::int as late
      from app.work_orders w where w.status = any ($1::text[]) group by 1`, [plan.OPEN, day]);
    const renewals = await many(tx, `select ${plan.CONTRACT_AREA()} as area_id, count(*)::int as n from app.asset_contracts c
      where c.renewed_by is null and c.archived_at is null and c.ends_on <= $1::date + c.remind_days group by 1`, [day]);
    const history = await many(tx, `select ch.area_id, ch.effective_on as "effectiveOn", ch.reason, ch.created_at as "at",
        f.full_name as "from", t.full_name as "to", b.full_name as by
      from app.area_owner_changes ch left join app.people f on f.tenant_id = ch.tenant_id and f.id = ch.from_person_id
      left join app.people t on t.tenant_id = ch.tenant_id and t.id = ch.to_person_id
      join app.people b on b.tenant_id = ch.tenant_id and b.id = ch.changed_by order by ch.created_at desc`);
    const unplaced = open.find(o => o.area_id === null);
    return {
      areas: list.map(x => ({ ...x, mine: x.ownerId === actor.personId,
        openJobs: open.find(o => o.area_id === x.id)?.n ?? 0, safety: open.find(o => o.area_id === x.id)?.safety ?? 0,
        late: open.find(o => o.area_id === x.id)?.late ?? 0, renewalsDue: renewals.find(r => r.area_id === x.id)?.n ?? 0,
        history: history.filter(h => h.area_id === x.id).slice(0, 6).map(({ area_id, ...h }) => h) })),
      unplacedJobs: unplaced?.n ?? 0,
      committee: actor.can('areas.manage', null) ? await plan.holders(tx, ['plan.request', 'plan.steer', 'areas.manage']) : [],
      kinds: { categories: CATEGORIES, assetKinds: ASSET_KINDS, contractKinds: CONTRACT_KINDS },
      canManage: actor.can('areas.manage', null),
    };
  }));

  const areaBody = z.object({ name: text(80), scope: z.string().trim().max(400).default(''),
    categories: z.array(z.enum(CATEGORIES)).max(12).default([]), assetKinds: z.array(z.enum(ASSET_KINDS)).max(20).default([]),
    contractKinds: z.array(z.enum(CONTRACT_KINDS)).max(6).default([]),
    keywords: z.array(z.string().trim().toLowerCase().min(3, 'Use words of three letters or more').max(30)).max(40).default([]) });

  app.post('/api/areas', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('areas.manage', null);
    const b = areaBody.parse(req.body);
    const number = ((await one(tx, `select coalesce(max(number), 0)::int as n from app.areas`))!.n as number) + 1;
    if (number > 99) fail(400, 'A community can have up to 99 areas.', 'invalid');
    const x = await one(tx, `insert into app.areas (number, name, scope, categories, asset_kinds, contract_kinds, keywords) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [number, b.name, b.scope, b.categories, b.assetKinds, b.contractKinds, [...new Set(b.keywords)]]);
    await audit('area.created', 'area', x!.id, `Area ${number} added: ${b.name}`);
    return { id: x!.id, number };
  }));

  app.put('/api/areas/:id', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('areas.manage', null);
    const { id } = idParam.parse(req.params);
    const b = areaBody.extend({ archived: z.boolean().default(false) }).parse(req.body);
    const x = await one(tx, `select * from app.areas where id = $1`, [id]) ?? notFound('That area');
    await tx.query(`update app.areas set name = $2, scope = $3, categories = $4, asset_kinds = $5, contract_kinds = $6, keywords = $8,
        archived_at = case when $7 then coalesce(archived_at, now()) else null end where id = $1`,
      [id, b.name, b.scope, b.categories, b.assetKinds, b.contractKinds, b.archived, [...new Set(b.keywords)]]);
    await audit(b.archived && !x.archived_at ? 'area.archived' : 'area.updated', 'area', id, `Area ${x.number} ${b.archived && !x.archived_at ? 'archived' : 'updated'}: ${b.name}`,
      { from: { name: x.name, categories: x.categories, assetKinds: x.asset_kinds, contractKinds: x.contract_kinds, keywords: x.keywords } });
    return { ok: true };
  }));

  // A change of owner is kept with its reason, so the committee can see who looked after what, and when.
  app.post('/api/areas/:id/owner', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('areas.manage', null);
    const { id } = idParam.parse(req.params);
    const { day } = await plan.siteDay(tx);
    const b = z.object({ ownerId: uuid.nullable(), effectiveOn: date.optional(), reason }).parse(req.body);
    const x = await one(tx, `select * from app.areas where id = $1 and archived_at is null`, [id]) ?? notFound('That area');
    if ((b.ownerId ?? null) === (x.owner_person_id ?? null)) fail(400, 'That person already owns this area.', 'invalid');
    const to = b.ownerId ? await onCommittee(tx, b.ownerId) : null;
    const on = b.effectiveOn ?? day;
    await tx.query(`update app.areas set owner_person_id = $2, owner_since = $3 where id = $1`, [id, b.ownerId, b.ownerId ? on : null]);
    await tx.query(`insert into app.area_owner_changes (area_id, from_person_id, to_person_id, effective_on, reason, changed_by)
      values ($1, $2, $3, $4, $5, $6)`, [id, x.owner_person_id, b.ownerId, on, b.reason, actor.personId]);
    await audit('area.owner', 'area', id, to ? `${to} now owns area ${x.number}, ${x.name}` : `Area ${x.number}, ${x.name}, has no owner`, { reason: b.reason });
    return { ok: true };
  }));

  // Moves one job, planned check, asset or renewal into an area (or back to the area its kind suggests).
  app.post('/api/areas/assign', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ type: z.enum(['work', 'routine', 'asset', 'contract']), id: uuid, areaId: uuid.nullable() }).parse(req.body);
    const table = { work: 'work_orders', routine: 'routines', asset: 'assets', contract: 'asset_contracts' }[b.type];
    const row = await one(tx, `select t.id, t.node_id, t.ref, t.area_id from app.${table} t where t.id = $1`, [b.id]) ?? notFound('That record');
    const node = await nodeRef(tx, row.node_id);
    if (!manages(actor, node) && !actor.can('areas.manage', null) && !actor.can('plan.steer', null)) forbidden();
    const area = b.areaId ? await one(tx, `select id, number, name from app.areas where id = $1 and archived_at is null`, [b.areaId]) ?? notFound('That area') : null;
    await tx.query(`update app.${table} set area_id = $2 where id = $1`, [b.id, b.areaId]);
    if (b.type === 'work') await tx.query(`insert into app.work_updates (work_order_id, person_id, kind, body, staff_only) values ($1, $2, 'details', $3, true)`,
      [b.id, actor.personId, area ? `Moved to area ${area.number}, ${area.name}` : 'Area set back to the one its kind of work suggests']);
    await audit('area.assigned', b.type === 'contract' ? 'asset_contract' : b.type === 'work' ? 'work_order' : b.type, b.id,
      `${row.ref}: ${area ? `area ${area.number}, ${area.name}` : 'area by its kind'}`);
    return { ok: true };
  }));

  // ------------------------------------------------------------------------------------ the list
  app.get('/api/plan', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesPlan(actor)) forbidden();
    const { day, minute } = await plan.siteDay(tx);
    await plan.ensureAreas(tx);
    const cycle = await plan.activeCycle(tx);
    const past = await many(tx, `select c.id, c.number, c.starts_on as "startsOn", c.ends_on as "endsOn", c.closed_at as "closedAt", c.outcomes
      from app.plan_cycles c where c.status = 'closed' order by c.number desc limit 6`);
    return {
      today: day,
      cycle: cycle ? { id: cycle.id, number: cycle.number, startsOn: cycle.starts_on, endsOn: cycle.ends_on, startedBy: cycle.created_by_name,
        daysLeft: Math.max(0, Math.round((Date.parse(cycle.ends_on) - Date.parse(day)) / 86_400_000)), reviewDue: day >= cycle.ends_on } : null,
      items: cycle ? await plan.items(tx, cycle.id, day) : [],
      queue: await plan.queue(tx, cycle?.id ?? null, day),
      changes: cycle ? await plan.changes(tx, cycle.id) : [],
      safety: await plan.safetyOpen(tx),
      history: past.map(({ outcomes, ...c }) => {
        const o = Object.values(outcomes as Record<string, { state: string; late: boolean }>);
        return { ...c, total: o.length, done: o.filter(x => x.state === 'done').length, carried: o.filter(x => x.state === 'carried').length,
          dropped: o.filter(x => x.state === 'dropped').length, late: o.filter(x => x.late).length };
      }),
      areas: await plan.areas(tx),
      coordinators: await plan.holders(tx, ['plan.steer']),
      daily: await plan.dailyDue(tx, day, minute),
      can: { request: actor.can('plan.request', null), steer: actor.can('plan.steer', null), post: actor.can('daily_update.post', null) },
      defaultDays: plan.DEFAULT_DAYS, maxItems: plan.MAX_ITEMS,
    };
  }));

  // A member asks for work. It waits in the queue for the next review, or goes straight to the top
  // when it is a safety matter.
  app.post('/api/plan/requests', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ title: text(200), details: z.string().trim().max(4000).default(''), category: z.enum(CATEGORIES).default('general'),
      areaId: uuid.nullable().optional(), nodeId: uuid.optional(), safety: z.boolean().default(false) }).parse(req.body);
    const node = b.nodeId ? await nodeRef(tx, b.nodeId) : await siteRoot(tx);
    actor.require('plan.request', node);
    if (b.areaId && !await one(tx, `select 1 from app.areas where id = $1 and archived_at is null`, [b.areaId])) notFound('That area');
    const ref = (await one(tx, `select app.next_ref('work', 'WO') as ref`))!.ref;
    const w = (await one(tx, `insert into app.work_orders (ref, kind, title, details, category, priority, status, node_id, raised_by, area_id,
        safety, safety_at, plan_requested_by, plan_requested_at)
      values ($1, $2, $3, $4, $5, $6, 'new', $7, $8, $9, $10, case when $10 then now() end, $8, now()) returning id`,
      [ref, b.safety ? 'incident' : 'maintenance', b.title, b.details, b.category, b.safety ? 'urgent' : 'normal', node.id, actor.personId, b.areaId ?? null, b.safety]))!;
    await tx.query(`insert into app.work_updates (work_order_id, person_id, kind, body, to_status) values ($1, $2, 'created', $3, 'new')`,
      [w.id, actor.personId, b.safety ? 'Raised as a safety matter through the list' : 'Asked for through the list; waiting for the next review']);
    const placed = b.safety ? await plan.safetyToTop(tx, w.id, actor.personId, 'Raised as a safety matter') : null;
    await audit('plan.requested', 'work_order', w.id, `${ref} asked for through the list${b.safety ? ' as a safety matter' : ''}: ${b.title}`);
    return { id: w.id, ref, position: placed?.position ?? null };
  }));

  // Starts the next list at a review. The previous one is closed with what became of each item.
  app.post('/api/plan/cycles', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('plan.steer', null);
    const { day } = await plan.siteDay(tx);
    const b = z.object({ startsOn: date.optional(), days: z.coerce.number().int().min(7).max(31).default(plan.DEFAULT_DAYS),
      items: z.array(z.object({ workOrderId: uuid, commitment: text(240), dueOn: date.nullable().optional(), cost: rupeesToPaise,
        ownerId: uuid.nullable().optional() })).max(plan.MAX_ITEMS) }).parse(req.body);
    for (const i of b.items) if (i.ownerId) await onCommittee(tx, i.ownerId);
    const started = await plan.startCycle(tx, actor.personId, { startsOn: b.startsOn ?? day, days: b.days,
      entries: b.items.map(i => ({ workOrderId: i.workOrderId, commitment: i.commitment, dueOn: i.dueOn, costPaise: i.cost, ownerId: i.ownerId })) });
    await audit('plan.started', 'plan_cycle', started.id, `List ${started.number} agreed: ${started.items} jobs, ${started.startsOn} to ${started.endsOn}`,
      { closed: started.closed, addedSafety: started.addedSafety });
    return started;
  }));

  app.post('/api/plan/changes', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('plan.steer', null);
    const b = z.object({ kind: z.enum(['added', 'moved', 'removed']), workOrderId: uuid, toPosition: z.coerce.number().int().min(1).max(plan.MAX_ITEMS).nullable().optional(),
      commitment: z.string().trim().max(240).nullable().optional(), dueOn: date.nullable().optional(), cost: rupeesToPaise, reason }).parse(req.body);
    const r = await plan.changeList(tx, actor.personId, { ...b, costPaise: b.cost });
    const words = b.kind === 'added' ? `added at ${r.to}` : b.kind === 'moved' ? `moved from ${r.from} to ${r.to}` : `taken off (was ${r.from})`;
    await audit(`plan.${b.kind}`, 'work_order', b.workOrderId, `List ${r.cycleNumber}: ${r.ref} ${words}`, { reason: b.reason });
    return r;
  }));

  // Anyone on the committee, or staff working at the place, can flag a job as a safety matter.
  app.post('/api/work/:id/safety', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const a = await loadWork(tx, actor, idParam.parse(req.params).id);
    if (!actor.can('plan.request', a.node) && !a.manager && !(a.staff && actor.can('operations.update', a.node))) forbidden();
    const b = z.object({ reason }).parse(req.body);
    if (!plan.OPEN.includes(a.w.status)) fail(409, 'This job is finished. Raise a new one for the safety matter.', 'closed');
    if (a.w.safety) fail(409, 'This job is already a safety matter.', 'duplicate');
    await tx.query(`update app.work_orders set safety = true, safety_at = now(),
        priority = case when priority in ('low', 'normal') then 'high' else priority end where id = $1`, [a.w.id]);
    await tx.query(`insert into app.work_updates (work_order_id, person_id, kind, body, staff_only) values ($1, $2, 'note', $3, true)`,
      [a.w.id, actor.personId, `Flagged as a safety matter: ${b.reason}`]);
    const placed = await plan.safetyToTop(tx, a.w.id, actor.personId, b.reason);
    await audit('work.safety', 'work_order', a.w.id, `${a.w.ref} flagged as a safety matter`, { reason: b.reason, position: placed?.position ?? null });
    return { ok: true, position: placed?.position ?? null };
  }));

  // The review pack: one list from start to end, with what became of each item and why it changed.
  app.get('/api/plan/review', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesPlan(actor)) forbidden();
    const q = z.object({ number: z.coerce.number().int().min(1).optional() }).parse(req.query);
    const { day } = await plan.siteDay(tx);
    const c = q.number
      ? await one(tx, `select * from app.plan_cycles where number = $1`, [q.number])
      : await one(tx, `select * from app.plan_cycles order by (status = 'active') desc, number desc limit 1`);
    if (!c) notFound('That list');
    const list = await plan.items(tx, c.id, day, { includeRemoved: true });
    const outcomes = c.outcomes as Record<string, { state: string; late: boolean }>;
    const rows = list.map(i => ({ ...i, outcome: c.status === 'closed' ? outcomes[i.workOrderId] ?? null
      : { state: i.removedAt ? 'dropped' : i.finished ? 'done' : 'open', late: i.late } }));
    const updates = await one(tx, `select count(*)::int as n, count(distinct day)::int as days from app.daily_updates where day between $1 and $2`,
      [c.starts_on, c.ends_on]);
    const end = c.status === 'closed' ? c.ends_on : day < c.ends_on ? day : c.ends_on;
    const span = Math.max(1, Math.round((Date.parse(end) - Date.parse(c.starts_on)) / 86_400_000) + 1);
    const byArea = new Map<string, { area: string; number: number | null; owner: string | null; total: number; done: number }>();
    for (const r of rows.filter(r => !r.removedAt)) {
      const k = r.areaId ?? 'none';
      const v = byArea.get(k) ?? { area: r.area ?? 'Not in an area', number: r.areaNumber ?? null, owner: r.owner ?? null, total: 0, done: 0 };
      v.total++; if (r.outcome?.state === 'done') v.done++;
      byArea.set(k, v);
    }
    return {
      site: (await siteBrand(tx)).siteName,
      cycle: { number: c.number, startsOn: c.starts_on, endsOn: c.ends_on, status: c.status, closedAt: c.closed_at },
      items: rows,
      changes: await plan.changes(tx, c.id),
      updates: { posted: updates?.n ?? 0, expected: span },
      byArea: [...byArea.values()].sort((a, b) => (a.number ?? 99) - (b.number ?? 99)),
      // What members asked for: on this list, or asked for while it ran.
      requested: await many(tx, `select w.ref, w.title, p.full_name as by, w.plan_requested_at as at, w.status,
          exists (select 1 from app.plan_items i where i.cycle_id = $3 and i.work_order_id = w.id and i.removed_at is null) as "onList"
        from app.work_orders w join app.people p on p.tenant_id = w.tenant_id and p.id = w.plan_requested_by
        where w.plan_requested_at is not null and (w.plan_requested_at::date between $1 and $2
          or exists (select 1 from app.plan_items i where i.cycle_id = $3 and i.work_order_id = w.id))
        order by w.plan_requested_at`, [c.starts_on, c.ends_on, c.id]),
      safety: await plan.safetyOpen(tx),
      generatedAt: new Date().toISOString(),
    };
  }));

  // ------------------------------------------------------------------------------------ the daily update
  app.get('/api/daily-updates', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesPlan(actor) && !actor.can('daily_update.post', null)) forbidden();
    const q = z.object({ days: z.coerce.number().int().min(1).max(60).default(14) }).parse(req.query);
    const { day, minute } = await plan.siteDay(tx);
    return { today: day, updates: await plan.dailyUpdates(tx, actor.personId, q.days),
      due: actor.can('daily_update.post', null) ? await plan.dailyDue(tx, day, minute) : null, canPost: actor.can('daily_update.post', null) };
  }));

  app.get('/api/daily-updates/draft', async req => run.auth(req, async ({ tx, actor }) => {
    actor.require('daily_update.post', null);
    const { day } = await plan.siteDay(tx);
    const existing = await one(tx, `select note from app.daily_updates where day = $1`, [day]);
    return { ...await plan.dailyDraft(tx, day), note: existing?.note ?? '', posted: !!existing };
  }));

  // Posting again on the same day replaces the update and counts the revision; reads are kept.
  app.post('/api/daily-updates', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('daily_update.post', null);
    const b = z.object({ note: z.string().trim().max(1500).default('') }).parse(req.body);
    const { day } = await plan.siteDay(tx);
    const summary = await plan.dailyDraft(tx, day);
    const u = (await one(tx, `insert into app.daily_updates (day, note, summary, posted_by) values ($1, $2, $3, $4)
      on conflict (tenant_id, day) do update set note = excluded.note, summary = excluded.summary, posted_by = excluded.posted_by,
        posted_at = now(), revisions = app.daily_updates.revisions + 1
      returning id, revisions`, [day, b.note, JSON.stringify(summary), actor.personId]))!;
    await audit('daily_update.posted', 'daily_update', u.id, `Daily update for ${day} ${u.revisions ? 'revised' : 'posted'}`,
      { done: summary.done.length, raised: summary.raised.length });
    // The committee hears the day's update is in (the first time it is posted each day).
    if (!u.revisions) {
      const committee = (await plan.holders(tx, ['plan.request', 'plan.steer'])).filter(p => p.id !== actor.personId);
      await queueMessages(tx, 'daily_update', committee.map(p => ({ personId: p.id })),
        [(await siteBrand(tx)).siteName ?? 'the site', day, `${linkBase(config.publicUrl, requestHost(req))}/list`]);
    }
    return { id: u.id, day, revisions: u.revisions };
  }));

  app.post('/api/daily-updates/:id/read', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesPlan(actor)) forbidden();
    const { id } = idParam.parse(req.params);
    if (!await one(tx, `select 1 from app.daily_updates where id = $1`, [id])) notFound('That update');
    await tx.query(`insert into app.daily_update_reads (update_id, person_id) values ($1, $2) on conflict do nothing`, [id, actor.personId]);
    return { ok: true };
  }));
}
