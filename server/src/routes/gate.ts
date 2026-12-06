// The gate: visitors, deliveries, cabs, service people, daily help and vendors.
//
// A home or office approves a visitor ahead with a pass (a 6-digit code) or answers in the app when the
// guard asks. The guard sees which home or office a visitor is for, never the residents' phone numbers
// or names. Residents and office admins see only their own units' visitors.
import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Actor } from '../actor.ts';
import type { Runner, Services } from '../app.ts';
import { requestHost } from '../app.ts';
import { config } from '../config.ts';
import { linkBase, queueMessages } from '../services/messaging.ts';
import { normalisePhone } from '../auth/crypto.ts';
import { many, one, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { myHomes } from '../services/operations.ts';
import { idParam, uuid, z } from './z.ts';

export const GATE_KINDS = ['guest', 'delivery', 'cab', 'service', 'daily_help', 'vendor'] as const;
export const KIND_WORDS: Record<string, string> = { guest: 'Guest', delivery: 'Delivery', cab: 'Cab', service: 'Service', daily_help: 'Daily help', vendor: 'Vendor' };
const optPhone = z.string().trim().max(20).nullable().optional().transform(v => v ? normalisePhone(v) ?? fail(400, 'Enter a valid mobile number for the visitor.', 'invalid') : null);
const optText = (max: number) => z.string().trim().max(max).nullable().optional().transform(v => v || null);

const operates = (a: Actor) => a.canAnywhere('gate.operate');
const viewsGate = (a: Actor) => a.canAnywhere('gate.operate') || a.canAnywhere('gate.view');

// The unit's name as the gate shows it: "A-702, Tower A" or "O-301, Brightline Analytics".
const UNIT_LABEL = (u = 'u') => `${u}.label || coalesce(', ' || (select o.name from app.organisation_units ou
    join app.organisations o on o.tenant_id = ou.tenant_id and o.id = ou.organisation_id
   where ou.tenant_id = ${u}.tenant_id and ou.unit_id = ${u}.id and ou.ends_on is null limit 1),
  ', ' || (select a.name from app.property_nodes pn join app.property_nodes a on a.tenant_id = pn.tenant_id
            and a.id = any (pn.ancestor_ids || pn.id) and a.depth = 1
   where pn.tenant_id = ${u}.tenant_id and pn.id = ${u}.node_id limit 1), '')`;

const ENTRY_COLS = `e.id, e.ref, e.kind, e.unit_id, e.pass_id, e.visitor_name, e.visitor_phone, e.vehicle_no, e.company, e.purpose, e.status,
  e.approved_via, e.requested_at, e.decided_at, e.entered_at, e.left_at, e.note, ${UNIT_LABEL()} as unit`;

async function newCode(tx: Tx) {
  for (let i = 0; i < 20; i++) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    if (!await one(tx, `select 1 from app.gate_passes where code = $1 and cancelled_at is null and valid_until > now()`, [code])) return code;
  }
  return fail(503, 'Could not make a pass code. Try again.', 'busy');
}

// A pass is usable from two hours before it starts until it ends, once unless it allows many entries.
async function usablePass(tx: Tx, code: string) {
  const p = await one(tx, `select p.*, ${UNIT_LABEL()} as unit,
      exists (select 1 from app.gate_entries e where e.pass_id = p.id and e.status in ('approved', 'inside', 'left')) as used
    from app.gate_passes p left join app.units u on u.tenant_id = p.tenant_id and u.id = p.unit_id
    where p.code = $1 and p.cancelled_at is null and now() between p.valid_from - interval '2 hours' and p.valid_until
    order by p.valid_from desc limit 1`, [code]);
  if (!p) fail(404, 'No pass with that code is valid now.', 'not_found');
  if (p.used && !p.multi_entry) fail(409, 'That pass has already been used.', 'used');
  return p;
}

async function loadEntry(tx: Tx, id: string) {
  return await one(tx, `select ${ENTRY_COLS} from app.gate_entries e left join app.units u on u.tenant_id = e.tenant_id and u.id = e.unit_id
    where e.id = $1`, [id]) ?? notFound('That gate entry');
}

// Residents see their visitors without the guard's notes on other units; the gate sees everything at the gate.
const forResident = (e: any) => ({ ...e, visitor_phone: undefined });

export async function gateBoard(tx: Tx) {
  const waiting = await many(tx, `select ${ENTRY_COLS} from app.gate_entries e left join app.units u on u.tenant_id = e.tenant_id and u.id = e.unit_id
    where e.status in ('waiting', 'approved', 'denied') and e.requested_at > now() - interval '12 hours' order by e.requested_at`);
  const inside = await many(tx, `select ${ENTRY_COLS} from app.gate_entries e left join app.units u on u.tenant_id = e.tenant_id and u.id = e.unit_id
    where e.status = 'inside' order by e.entered_at desc limit 100`);
  const expected = await many(tx, `select p.id, p.kind, p.visitor_name, p.vehicle_no, p.company, p.note, p.valid_from, p.valid_until, p.multi_entry,
      ${UNIT_LABEL()} as unit
    from app.gate_passes p left join app.units u on u.tenant_id = p.tenant_id and u.id = p.unit_id
    where p.cancelled_at is null and p.valid_until > now() and p.valid_from < now() + interval '12 hours'
      and (p.multi_entry or not exists (select 1 from app.gate_entries e where e.pass_id = p.id and e.status in ('approved', 'inside', 'left')))
    order by p.valid_from limit 50`);
  const today = await one(tx, `select count(*)::int as entries,
      count(*) filter (where e.kind = 'delivery')::int as deliveries,
      count(*) filter (where e.kind in ('guest', 'cab'))::int as visitors,
      count(*) filter (where e.status = 'turned_away' or e.status = 'denied')::int as turned_away
    from app.gate_entries e join app.tenants t on t.id = e.tenant_id
    where (e.requested_at at time zone t.timezone)::date = (now() at time zone t.timezone)::date`);
  return { waiting, inside, expected, today };
}

export async function gateForMe(tx: Tx, actor: Actor) {
  const units = (await myHomes(tx, actor.personId)).map(h => h.id);
  if (!units.length) return { units: [], waiting: [], passes: [], recent: [] };
  const waiting = (await many(tx, `select ${ENTRY_COLS} from app.gate_entries e join app.units u on u.tenant_id = e.tenant_id and u.id = e.unit_id
    where e.unit_id = any ($1) and e.status = 'waiting' and e.requested_at > now() - interval '12 hours' order by e.requested_at`, [units])).map(forResident);
  const passes = await many(tx, `select p.id, p.kind, p.visitor_name, p.vehicle_no, p.company, p.note, p.code, p.valid_from, p.valid_until, p.multi_entry,
      ${UNIT_LABEL()} as unit,
      (select count(*)::int from app.gate_entries e where e.pass_id = p.id and e.status in ('inside', 'left')) as used
    from app.gate_passes p join app.units u on u.tenant_id = p.tenant_id and u.id = p.unit_id
    where p.unit_id = any ($1) and p.cancelled_at is null and p.valid_until > now() order by p.valid_from`, [units]);
  const recent = (await many(tx, `select ${ENTRY_COLS} from app.gate_entries e join app.units u on u.tenant_id = e.tenant_id and u.id = e.unit_id
    where e.unit_id = any ($1) and e.requested_at > now() - interval '30 days' order by e.requested_at desc limit 120`, [units])).map(forResident);
  return { units, waiting, passes, recent };
}

export async function gateRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  // ---------------------------------------------------------------- at the gate
  app.get('/api/gate', async req => run.auth(req, async ({ tx, actor }) => {
    if (!viewsGate(actor)) forbidden();
    return gateBoard(tx);
  }));

  // Homes, shops and offices to choose from at the gate: labels only, never who lives there.
  app.get('/api/gate/units', async req => run.auth(req, async ({ tx, actor }) => {
    if (!operates(actor)) forbidden();
    const q = z.object({ q: z.string().trim().max(40).default('') }).parse(req.query);
    return many(tx, `select u.id, ${UNIT_LABEL()} as label from app.units u
      where u.archived_at is null and ($1 = '' or u.label ilike $1 || '%' or u.label ilike '%' || $1 || '%')
      order by u.label limit 20`, [q.q]);
  }));

  app.post('/api/gate/entries', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!operates(actor)) forbidden();
    const b = z.object({ kind: z.enum(GATE_KINDS), unitId: uuid.nullable().optional(), code: z.string().regex(/^\d{6}$/, 'is 6 digits').optional(),
      visitorName: optText(120), visitorPhone: optPhone, vehicleNo: optText(20), company: optText(80), purpose: z.string().trim().max(200).default('') }).parse(req.body);
    const ref = (await one(tx, `select app.next_ref('gate', 'GT') as ref`))!.ref;
    let entry;
    if (b.code) {
      // A pass: the home or office already said yes.
      const p = await usablePass(tx, b.code);
      entry = await one(tx, `insert into app.gate_entries (ref, unit_id, pass_id, kind, visitor_name, visitor_phone, vehicle_no, company, purpose,
          status, approved_via, decided_by, decided_at, entered_at, logged_by)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'inside', 'pass', $10, now(), now(), $11) returning id`,
        [ref, p.unit_id, p.id, p.kind, b.visitorName ?? p.visitor_name, b.visitorPhone ?? p.visitor_phone, b.vehicleNo ?? p.vehicle_no,
          b.company ?? p.company, b.purpose || p.note, p.created_by, actor.personId]);
      await audit('gate.entered', 'gate_entry', entry!.id, `${ref}: ${KIND_WORDS[p.kind]} let in with a pass for ${p.unit ?? 'the site'}`);
    } else if (b.unitId) {
      // Ask the home or office.
      if (!await one(tx, `select 1 from app.units where id = $1 and archived_at is null`, [b.unitId])) notFound('That unit');
      if (!b.visitorName && !b.company) fail(400, 'Give the visitor\'s name or company.', 'invalid');
      entry = await one(tx, `insert into app.gate_entries (ref, unit_id, kind, visitor_name, visitor_phone, vehicle_no, company, purpose, status, logged_by)
        values ($1, $2, $3, $4, $5, $6, $7, $8, 'waiting', $9) returning id`,
        [ref, b.unitId, b.kind, b.visitorName, b.visitorPhone, b.vehicleNo, b.company, b.purpose, actor.personId]);
      await audit('gate.asked', 'gate_entry', entry!.id, `${ref}: ${KIND_WORDS[b.kind]} waiting for the unit's answer`);
      // The people of the home get a WhatsApp or SMS, when the community has switched that on.
      const home = (await one(tx, `select label from app.units where id = $1`, [b.unitId]))!.label;
      const people = await many(tx, `select person_id from app.occupancies where unit_id = $1 and ends_on is null
        union select person_id from app.ownerships where unit_id = $1 and ends_on is null`, [b.unitId]);
      await queueMessages(tx, 'visitor_waiting', people.map(p => ({ personId: p.person_id })),
        [b.visitorName ?? b.company ?? 'A visitor', home, `${linkBase(config.publicUrl, requestHost(req))}/visitors`]);
    } else {
      // For the site itself: a vendor or service visit the guard lets in.
      if (!['vendor', 'service', 'delivery'].includes(b.kind)) fail(400, 'Choose the home or office the visitor is for.', 'invalid');
      if (!b.visitorName && !b.company) fail(400, 'Give the visitor\'s name or company.', 'invalid');
      entry = await one(tx, `insert into app.gate_entries (ref, kind, visitor_name, visitor_phone, vehicle_no, company, purpose, status, approved_via,
          decided_by, decided_at, entered_at, logged_by)
        values ($1, $2, $3, $4, $5, $6, $7, 'inside', 'guard', $8, now(), now(), $8) returning id`,
        [ref, b.kind, b.visitorName, b.visitorPhone, b.vehicleNo, b.company, b.purpose, actor.personId]);
      await audit('gate.entered', 'gate_entry', entry!.id, `${ref}: ${KIND_WORDS[b.kind]} for the site let in`);
    }
    return loadEntry(tx, entry!.id);
  }));

  // The guard moves a visitor through the gate: in once allowed, out when they leave, or turned away.
  for (const [action, from, to] of [['enter', ['approved'], 'inside'], ['leave', ['inside'], 'left'], ['turn-away', ['waiting', 'denied', 'approved'], 'turned_away']] as const) {
    app.post(`/api/gate/entries/:id/${action}`, async req => run.auth(req, async ({ tx, actor, audit }) => {
      if (!operates(actor)) forbidden();
      const e = await loadEntry(tx, idParam.parse(req.params).id);
      if (!(from as readonly string[]).includes(e.status)) fail(409, action === 'enter' ? 'This visitor has not been allowed in.' : `This visitor is ${e.status.replace('_', ' ')}.`, 'state');
      const note = z.object({ note: z.string().trim().max(500).default('') }).parse(req.body ?? {}).note;
      await tx.query(`update app.gate_entries set status = $2, entered_at = case when $2 = 'inside' then now() else entered_at end,
          left_at = case when $2 = 'left' then now() else left_at end, left_logged_by = case when $2 = 'left' then $3::uuid else left_logged_by end,
          note = case when $4 <> '' then $4 else note end where id = $1`, [e.id, to, actor.personId, note]);
      await audit(`gate.${to}`, 'gate_entry', e.id, `${e.ref}: ${to === 'inside' ? 'let in' : to === 'left' ? 'left' : 'turned away'}`);
      return loadEntry(tx, e.id);
    }));
  }

  // The home or office answers. A guard may record an answer given in person or on the intercom, with a note.
  app.post('/api/gate/entries/:id/decide', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const e = await loadEntry(tx, idParam.parse(req.params).id);
    const b = z.object({ decision: z.enum(['allow', 'deny']), note: z.string().trim().max(500).default('') }).parse(req.body);
    const mine = e.unit_id && (await myHomes(tx, actor.personId)).some(h => h.id === e.unit_id);
    if (!mine && !operates(actor)) notFound('That gate entry');
    if (!mine && !b.note) fail(400, 'Say how the home or office answered (for example, on the intercom).', 'invalid');
    if (e.status !== 'waiting') fail(409, 'This visitor has already been answered.', 'state');
    await tx.query(`update app.gate_entries set status = $2, approved_via = $3, decided_by = $4, decided_at = now(),
        note = case when $5 <> '' then $5 else note end where id = $1`,
      [e.id, b.decision === 'allow' ? 'approved' : 'denied', mine ? 'app' : 'guard', actor.personId, b.note]);
    await audit(`gate.${b.decision === 'allow' ? 'allowed' : 'denied'}`, 'gate_entry', e.id,
      `${e.ref}: ${b.decision === 'allow' ? 'allowed' : 'not allowed'} by ${mine ? 'the unit' : 'the guard, on the unit\'s word'}`);
    return { ok: true };
  }));

  app.get('/api/gate/log', async req => run.auth(req, async ({ tx, actor }) => {
    if (!viewsGate(actor)) forbidden();
    const q = z.object({ days: z.coerce.number().int().min(1).max(90).default(1) }).parse(req.query);
    return many(tx, `select ${ENTRY_COLS}, lp.full_name as logged_by from app.gate_entries e
      left join app.units u on u.tenant_id = e.tenant_id and u.id = e.unit_id
      left join app.people lp on lp.tenant_id = e.tenant_id and lp.id = e.logged_by
      where e.requested_at > now() - make_interval(days => $1) order by e.requested_at desc limit 500`, [q.days]);
  }));

  // ---------------------------------------------------------------- for homes and offices
  app.get('/api/gate/mine', async req => run.auth(req, async ({ tx, actor }) => gateForMe(tx, actor)));

  app.post('/api/gate/passes', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ unitId: uuid, kind: z.enum(GATE_KINDS), visitorName: optText(120), visitorPhone: optPhone, vehicleNo: optText(20),
      company: optText(80), note: z.string().trim().max(500).default(''), validFrom: z.coerce.date(), validUntil: z.coerce.date(),
      multiEntry: z.boolean().default(false) }).parse(req.body);
    if (!(await myHomes(tx, actor.personId)).some(h => h.id === b.unitId)) forbidden();
    if (!b.visitorName && !b.company) fail(400, 'Give the visitor\'s name or company.', 'invalid');
    if (b.validUntil <= b.validFrom) fail(400, 'The pass must end after it starts.', 'invalid');
    if (b.validUntil.getTime() < Date.now()) fail(400, 'The pass would already have ended.', 'invalid');
    if (b.validUntil.getTime() - b.validFrom.getTime() > 366 * 86_400_000) fail(400, 'A pass can last up to a year.', 'invalid');
    if (b.multiEntry && b.kind !== 'daily_help' && b.validUntil.getTime() - b.validFrom.getTime() > 31 * 86_400_000)
      fail(400, 'A pass for many visits can last up to a month, except for daily help.', 'invalid');
    const code = await newCode(tx);
    const p = await one(tx, `insert into app.gate_passes (unit_id, kind, visitor_name, visitor_phone, vehicle_no, company, note, code, valid_from, valid_until,
        multi_entry, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id, code`,
      [b.unitId, b.kind, b.visitorName, b.visitorPhone, b.vehicleNo, b.company, b.note, code, b.validFrom, b.validUntil, b.multiEntry, actor.personId]);
    await audit('gate.pass', 'gate_pass', p!.id, `Pass for a ${KIND_WORDS[b.kind].toLowerCase()} created`);
    return p;
  }));

  app.post('/api/gate/passes/:id/cancel', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const p = await one(tx, `select * from app.gate_passes where id = $1 and cancelled_at is null`, [idParam.parse(req.params).id]) ?? notFound('That pass');
    const mine = p.created_by === actor.personId || (p.unit_id && (await myHomes(tx, actor.personId)).some(h => h.id === p.unit_id));
    if (!mine) notFound('That pass');
    await tx.query(`update app.gate_passes set cancelled_at = now() where id = $1`, [p.id]);
    await audit('gate.pass_cancelled', 'gate_pass', p.id, 'Pass cancelled');
    return { ok: true };
  }));
}
