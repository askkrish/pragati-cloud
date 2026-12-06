// The community's voice: ratings of finished requests by the person who raised them, and polls.
//
//   Ratings: one per request, 1 to 5 stars and a comment, by whoever raised it, once it is done.
//   Staff and the committee (operations.view) see the average, the spread and recent comments.
//   Polls: office bearers (polls.manage) ask a question with 2 to 10 answers, for everyone, owners or
//   the committee, in the whole community or one block. One vote a person, which they can change
//   until the poll closes. Results show as votes come in, or only after it closes.
import type { FastifyInstance } from 'fastify';
import type { Actor } from '../actor.ts';
import type { Runner, Services } from '../app.ts';
import { requestHost } from '../app.ts';
import { config } from '../config.ts';
import { many, one, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { linkBase, peopleFor, queueMessages } from '../services/messaging.ts';
import { nodeRef } from '../services/operations.ts';
import { siteBrand } from './community.ts';
import { audienceOf, reaches } from './notices.ts';
import { loadWork } from './work.ts';
import { idParam, uuid, z } from './z.ts';

const STARS = z.coerce.number().int().min(1).max(5);

// What the person can see of a poll: its audience, in its place. Polls are for the people of the
// homes and the committee; staff do not vote.
type Who = Awaited<ReturnType<typeof audienceOf>>;
const placeOf = (p: any) => p.scope_node_id ? { id: p.scope_node_id, ancestor_ids: p.ancestor_ids ?? [] } : null;
function seesPoll(w: Who, actor: Actor, p: any) {
  if (actor.can('polls.manage', placeOf(p))) return true;
  const audience = p.audience === 'everyone' ? (w.homes.length > 0 || w.committee) : p.audience === 'owners' ? (w.owner || w.committee) : w.committee;
  return audience && reaches(w, placeOf(p));
}

async function pollView(tx: Tx, actor: Actor, p: any) {
  const open = !p.closed_at && new Date(p.closes_at) > new Date();
  const options = await many(tx, `select o.id, o.position, o.label, count(v.person_id)::int as votes
    from app.poll_options o left join app.poll_votes v on v.tenant_id = o.tenant_id and v.option_id = o.id
    where o.poll_id = $1 group by o.id order by o.position`, [p.id]);
  const mine = await one(tx, `select option_id from app.poll_votes where poll_id = $1 and person_id = $2`, [p.id, actor.personId]);
  const total = options.reduce((n, o) => n + o.votes, 0);
  const manager = actor.can('polls.manage', placeOf(p));
  const showCounts = manager || p.show_results === 'always' || !open;
  return {
    id: p.id, ref: p.ref, question: p.question, details: p.details, audience: p.audience, place: p.place ?? null,
    closesAt: p.closes_at, closedAt: p.closed_at, open, showResults: p.show_results, createdBy: p.created_by_name, createdAt: p.created_at,
    options: options.map(o => ({ id: o.id, label: o.label, votes: showCounts ? o.votes : null })),
    total: showCounts ? total : null, myVote: mine?.option_id ?? null, canManage: manager,
  };
}

const POLL_SQL = `select p.*, n.name as place, n.ancestor_ids, c.full_name as created_by_name from app.polls p
  left join app.property_nodes n on n.tenant_id = p.tenant_id and n.id = p.scope_node_id
  join app.people c on c.tenant_id = p.tenant_id and c.id = p.created_by`;

export async function voiceRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  // ---------------------------------------------------------------- ratings
  app.post('/api/work/:id/rating', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const { id } = idParam.parse(req.params);
    const b = z.object({ rating: STARS, comment: z.string().trim().max(500).default('') }).parse(req.body);
    // Seen only by those who may see the request (others are told it does not exist).
    const { w } = await loadWork(tx, actor, id);
    if (w.kind !== 'request' || w.raised_by !== actor.personId) fail(403, 'Only the person who raised the request can rate it.', 'forbidden');
    if (!['done', 'closed'].includes(w.status)) fail(409, 'You can rate a request once it is done.', 'state');
    await tx.query(`insert into app.work_feedback (work_order_id, person_id, rating, comment) values ($1, $2, $3, $4)
      on conflict (tenant_id, work_order_id) do update set rating = excluded.rating, comment = excluded.comment, updated_at = now()`,
      [w.id, actor.personId, b.rating, b.comment]);
    await audit('work.rated', 'work_order', w.id, `${w.ref} rated ${b.rating} of 5`, { comment: b.comment || null });
    return { ok: true };
  }));

  // How residents rate the work: for staff, the committee and the operator's people on site.
  app.get('/api/ratings', async req => run.auth(req, async ({ tx, actor }) => {
    if (!actor.canAnywhere('operations.view') && !actor.canAnywhere('committees.view')) forbidden();
    const q = z.object({ days: z.coerce.number().int().min(7).max(365).default(30) }).parse(req.query);
    const s = await one(tx, `select count(*)::int as count, round(avg(rating)::numeric, 1)::float as average,
        count(*) filter (where rating >= 4)::int as happy, count(*) filter (where rating <= 2)::int as unhappy
      from app.work_feedback where created_at > now() - make_interval(days => $1)`, [q.days]);
    const spread = await many(tx, `select rating, count(*)::int as n from app.work_feedback where created_at > now() - make_interval(days => $1)
      group by rating order by rating desc`, [q.days]);
    const done = (await one(tx, `select count(*)::int as n from app.work_orders where kind = 'request' and status in ('done', 'closed')
      and completed_at > now() - make_interval(days => $1)`, [q.days]))!.n;
    const recent = await many(tx, `select f.rating, f.comment, f.created_at as at, w.id as "workOrderId", w.ref, w.title, w.category, p.full_name as by
      from app.work_feedback f join app.work_orders w on w.tenant_id = f.tenant_id and w.id = f.work_order_id
      join app.people p on p.tenant_id = f.tenant_id and p.id = f.person_id order by f.created_at desc limit 20`);
    return { days: q.days, ...s, spread, finishedRequests: done, recent };
  }));

  // ---------------------------------------------------------------- polls
  app.get('/api/polls', async req => run.auth(req, async ({ tx, actor }) => {
    const w = await audienceOf(tx, actor);
    const rows = await many(tx, `${POLL_SQL} order by (p.closed_at is null and p.closes_at > now()) desc, p.closes_at desc limit 40`);
    const out = [];
    for (const p of rows.filter(p => seesPoll(w, actor, p))) out.push(await pollView(tx, actor, p));
    return { polls: out, canCreate: actor.canAnywhere('polls.manage') };
  }));

  app.post('/api/polls', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ question: z.string().trim().min(5).max(200), details: z.string().trim().max(2000).default(''),
      options: z.array(z.string().trim().min(1).max(120)).min(2, 'Give at least two answers').max(10),
      audience: z.enum(['everyone', 'owners', 'committee']).default('everyone'), scopeNodeId: uuid.nullable().optional(),
      closesOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), showResults: z.enum(['always', 'after_close']).default('always') }).parse(req.body);
    const node = b.scopeNodeId ? await nodeRef(tx, b.scopeNodeId) : null;
    actor.require('polls.manage', node ?? null);
    if (new Set(b.options.map(o => o.toLowerCase())).size !== b.options.length) fail(400, 'Each answer must be different.', 'invalid');
    const tz = (await one(tx, `select timezone from app.tenants`))!.timezone;
    const closes = (await one(tx, `select ($1::date + time '23:59') at time zone $2 as at, ($1::date + time '23:59') at time zone $2 > now() as future`, [b.closesOn, tz]))!;
    if (!closes.future) fail(400, 'The closing date must be today or later.', 'invalid');
    const ref = (await one(tx, `select app.next_ref('poll', 'PL') as ref`))!.ref;
    const p = (await one(tx, `insert into app.polls (ref, question, details, audience, scope_node_id, closes_at, show_results, created_by)
      values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`, [ref, b.question, b.details, b.audience, node?.id ?? null, closes.at, b.showResults, actor.personId]))!;
    for (const [i, label] of b.options.entries())
      await tx.query(`insert into app.poll_options (poll_id, position, label) values ($1, $2, $3)`, [p.id, i + 1, label]);
    await audit('poll.created', 'poll', p.id, `${ref} opened: ${b.question}`, { audience: b.audience, closesOn: b.closesOn });
    const community = (await siteBrand(tx)).siteName ?? 'Your community';
    await queueMessages(tx, 'poll', await peopleFor(tx, b.audience, node?.id ?? null), [community, b.question, `${linkBase(config.publicUrl, requestHost(req))}/notices`]);
    return { id: p.id, ref };
  }));

  app.post('/api/polls/:id/vote', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const { id } = idParam.parse(req.params);
    const b = z.object({ optionId: uuid }).parse(req.body);
    const p = await one(tx, `${POLL_SQL} where p.id = $1`, [id]) ?? notFound('That poll');
    if (!seesPoll(await audienceOf(tx, actor), actor, p)) notFound('That poll');
    if (p.closed_at || new Date(p.closes_at) <= new Date()) fail(409, 'This poll has closed.', 'closed');
    if (!await one(tx, `select 1 from app.poll_options where id = $1 and poll_id = $2`, [b.optionId, p.id])) fail(400, 'Choose one of the answers.', 'invalid');
    const before = await one(tx, `select option_id from app.poll_votes where poll_id = $1 and person_id = $2`, [p.id, actor.personId]);
    await tx.query(`insert into app.poll_votes (poll_id, person_id, option_id) values ($1, $2, $3)
      on conflict (tenant_id, poll_id, person_id) do update set option_id = excluded.option_id, voted_at = now()`, [p.id, actor.personId, b.optionId]);
    await audit(before ? 'poll.vote_changed' : 'poll.voted', 'poll', p.id, `${p.ref}: ${before ? 'vote changed' : 'voted'}`);
    return pollView(tx, actor, p);
  }));

  app.post('/api/polls/:id/close', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const { id } = idParam.parse(req.params);
    const p = await one(tx, `${POLL_SQL} where p.id = $1`, [id]) ?? notFound('That poll');
    actor.require('polls.manage', placeOf(p));
    if (p.closed_at) fail(409, 'This poll is already closed.', 'closed');
    await tx.query(`update app.polls set closed_at = now(), closed_by = $2 where id = $1`, [p.id, actor.personId]);
    await audit('poll.closed', 'poll', p.id, `${p.ref} closed: ${p.question}`);
    return { ok: true };
  }));
}
