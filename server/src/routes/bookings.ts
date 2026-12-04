// Facility bookings: the party hall, courts, a meeting room.
//
// Each bookable facility has its hours, slot length, longest booking, how far ahead and how often a
// home or office may book, a fee (per booking or per hour), a refundable deposit, whether the desk
// approves first, and how late a booking can be cancelled with a full refund. Homes see the
// facilities open to them and when a facility is free, never who booked it. A confirmed booking's fee
// and deposit are charged to the unit's dues through the ledger; a cancellation reverses the charge,
// or keeps the fee when it is late; after the booking the desk returns the deposit, keeping part of
// it with a reason if something was damaged. The database refuses overlapping bookings (0015).
import type { FastifyInstance } from 'fastify';
import type { Actor } from '../actor.ts';
import type { Runner, Services } from '../app.ts';
import { many, one, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { financeToday, post, reverse, rupee, systemAccount } from '../services/ledger.ts';
import { myHomes, nodeRef, PLACE } from '../services/operations.ts';
import { addDays, localNow, zonedInstant } from '../services/schedule.ts';
import { date, idParam, rupeesToPaise, text, uuid, z } from './z.ts';

const desk = (a: Actor) => a.canAnywhere('bookings.manage');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const FACILITY_COLS = `f.id, f.name, f.kind, f.capacity, f.notes, ${PLACE()} as place, f.open_to, to_char(f.opens_at, 'HH24:MI') as opens_at,
  to_char(f.closes_at, 'HH24:MI') as closes_at, f.slot_minutes, f.max_hours, f.days_ahead, f.per_month, f.fee_paise, f.fee_per, f.deposit_paise,
  f.needs_approval, f.cancel_hours, f.rules`;

async function tz(tx: Tx) { return (await one(tx, `select timezone from app.tenants`))!.timezone as string; }

// The homes, shops and offices a person may book for, with what each is.
async function myUnits(tx: Tx, actor: Actor) {
  const homes = await myHomes(tx, actor.personId);
  if (!homes.length) return [];
  return many(tx, `select u.id, u.label, t.space_use from app.units u join app.unit_types t on t.tenant_id = u.tenant_id and t.id = u.unit_type_id
    where u.id = any ($1) order by u.label`, [homes.map(h => h.id)]);
}

async function loadBooking(tx: Tx, id: string) {
  return await one(tx, `select b.*, f.name as facility, f.cancel_hours, f.deposit_paise as facility_deposit, u.label as unit, u.node_id, p.full_name as person
    from app.bookings b join app.facilities f on f.tenant_id = b.tenant_id and f.id = b.facility_id
    join app.units u on u.tenant_id = b.tenant_id and u.id = b.unit_id join app.people p on p.tenant_id = b.tenant_id and p.id = b.person_id
    where b.id = $1`, [id]) ?? notFound('That booking');
}

const when = (b: any, zone: string) => {
  const s = localNow(zone, new Date(b.starts_at)), e = localNow(zone, new Date(b.ends_at));
  return `${new Date(s.day + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}, ${s.minute}–${e.minute}`;
};

// The fee and deposit go on the unit's dues when the booking is confirmed.
async function charge(tx: Tx, actor: Actor, b: any, zone: string) {
  const fee = Number(b.fee_paise), deposit = Number(b.deposit_paise);
  if (fee + deposit === 0) return null;
  const recv = await systemAccount(tx, 'receivables');
  const today = await financeToday(tx);
  const day = localNow(zone, new Date(b.starts_at)).day;
  const j = await post(tx, actor, { kind: 'charge', date: today, dueOn: day < today ? today : day, narration: `${b.facility}: ${when(b, zone)} (${b.ref})`,
    unitId: b.unit_id, source: 'booking',
    lines: [{ accountId: recv.id, debit: fee + deposit, unitId: b.unit_id, nodeId: b.node_id, memo: deposit ? `Fee ${rupee(fee)}, deposit ${rupee(deposit)}` : 'Fee' },
      ...(fee ? [{ accountId: (await systemAccount(tx, 'bookings')).id, credit: fee, memo: b.ref }] : []),
      ...(deposit ? [{ accountId: (await systemAccount(tx, 'deposits_held')).id, credit: deposit, unitId: b.unit_id, memo: `Deposit, ${b.ref}` }] : [])] });
  await tx.query(`update app.bookings set charge_journal_id = $2 where id = $1`, [b.id, j.id]);
  return j;
}

export async function bookingRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  // ---------------------------------------------------------------- what can be booked, and when it is free
  app.get('/api/bookings/facilities', async req => run.auth(req, async ({ tx, actor }) => {
    const units = await myUnits(tx, actor);
    const uses = [...new Set(units.map(u => u.space_use))];
    const isDesk = desk(actor);
    if (!isDesk && !units.length) return { facilities: [], units: [], desk: false };
    const facilities = await many(tx, `select ${FACILITY_COLS} from app.facilities f join app.property_nodes n on n.tenant_id = f.tenant_id and n.id = f.node_id
      where f.bookable and f.archived_at is null and ($1 or f.open_to && $2::text[]) order by f.name`, [isDesk, uses]);
    return { facilities, units, desk: isDesk, today: localNow(await tz(tx)).day };
  }));

  app.get('/api/bookings/day', async req => run.auth(req, async ({ tx, actor }) => {
    const q = z.object({ facilityId: uuid, date }).parse(req.query);
    const f = await one(tx, `select ${FACILITY_COLS} from app.facilities f join app.property_nodes n on n.tenant_id = f.tenant_id and n.id = f.node_id
      where f.id = $1 and f.bookable and f.archived_at is null`, [q.facilityId]) ?? notFound('That facility');
    const isDesk = desk(actor);
    const mine = (await myUnits(tx, actor)).map(u => u.id);
    if (!isDesk && !mine.length) forbidden();
    const zone = await tz(tx);
    const from = zonedInstant(q.date, '00:00', zone), to = zonedInstant(addDays(q.date, 1), '00:00', zone);
    const rows = await many(tx, `select b.id, b.ref, b.starts_at, b.ends_at, b.status, b.unit_id, u.label as unit, p.full_name as person
      from app.bookings b join app.units u on u.tenant_id = b.tenant_id and u.id = b.unit_id join app.people p on p.tenant_id = b.tenant_id and p.id = b.person_id
      where b.facility_id = $1 and b.status in ('requested', 'confirmed') and b.starts_at < $3 and b.ends_at > $2 order by b.starts_at`, [f.id, from, to]);
    // Homes see that a time is taken, not by whom; the desk sees the unit and person.
    const taken = rows.map(r => ({ start: localNow(zone, new Date(r.starts_at)).minute, end: localNow(zone, new Date(r.ends_at)).minute, status: r.status,
      mine: mine.includes(r.unit_id), ...(isDesk ? { id: r.id, ref: r.ref, unit: r.unit, person: r.person } : {}) }));
    return { facility: f, date: q.date, taken, now: localNow(zone) };
  }));

  // ---------------------------------------------------------------- booking
  app.post('/api/bookings', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ facilityId: uuid, unitId: uuid, date, start: hhmm, hours: z.coerce.number().positive().max(16),
      guests: z.coerce.number().int().min(1).max(1000).nullable().optional(), purpose: z.string().trim().max(200).default('') }).parse(req.body);
    const f = await one(tx, `select f.*, to_char(f.opens_at, 'HH24:MI') as opens, to_char(f.closes_at, 'HH24:MI') as closes from app.facilities f
      where f.id = $1 and f.bookable and f.archived_at is null`, [b.facilityId]) ?? notFound('That facility');
    const isDesk = desk(actor);
    const unit = await one(tx, `select u.id, u.label, u.node_id, t.space_use from app.units u join app.unit_types t on t.tenant_id = u.tenant_id and t.id = u.unit_type_id
      where u.id = $1 and u.archived_at is null`, [b.unitId]) ?? notFound('That home');
    if (!isDesk && !(await myHomes(tx, actor.personId)).some(h => h.id === unit.id)) forbidden();
    if (!(f.open_to as string[]).includes(unit.space_use)) fail(400, `${f.name} is not open to ${unit.label}.`, 'invalid');
    const zone = await tz(tx);
    const now = localNow(zone);
    if (b.date < now.day) fail(400, 'Choose a day from today on.', 'invalid');
    if (b.date > addDays(now.day, f.days_ahead)) fail(400, `${f.name} can be booked up to ${f.days_ahead} days ahead.`, 'invalid');
    const start = toMin(b.start), minutes = Math.round(b.hours * 60), end = start + minutes;
    if (start < toMin(f.opens) || end > toMin(f.closes)) fail(400, `${f.name} is open ${f.opens}–${f.closes}.`, 'invalid');
    if ((start - toMin(f.opens)) % f.slot_minutes || minutes % f.slot_minutes) fail(400, `Book ${f.name} in slots of ${f.slot_minutes} minutes from ${f.opens}.`, 'invalid');
    if (minutes > f.max_hours * 60) fail(400, `${f.name} can be booked for up to ${f.max_hours} hours at a time.`, 'invalid');
    if (b.date === now.day && start <= toMin(now.minute)) fail(400, 'That time has passed.', 'invalid');
    if (f.capacity && b.guests && b.guests > f.capacity) fail(400, `${f.name} holds up to ${f.capacity} people.`, 'invalid');
    const startsAt = zonedInstant(b.date, b.start, zone), endsAt = zonedInstant(b.date, fromMin(end), zone);
    const monthStart = b.date.slice(0, 8) + '01';
    const used = (await one(tx, `select count(*)::int as n from app.bookings where unit_id = $1 and facility_id = $2 and status in ('requested', 'confirmed')
      and starts_at >= $3 and starts_at < $4`, [unit.id, f.id, zonedInstant(monthStart, '00:00', zone),
      zonedInstant(new Date(Date.UTC(+monthStart.slice(0, 4), +monthStart.slice(5, 7), 1)).toISOString().slice(0, 10), '00:00', zone)]))!.n;
    if (used >= f.per_month) fail(409, `${unit.label} already has ${used} booking${used === 1 ? '' : 's'} of ${f.name} this month, the most allowed.`, 'limit');
    if (await one(tx, `select 1 from app.bookings where facility_id = $1 and status in ('requested', 'confirmed') and starts_at < $3 and ends_at > $2`,
      [f.id, startsAt, endsAt])) fail(409, 'That time is already booked. Choose another.', 'taken');
    const fee = f.fee_per === 'hour' ? Math.round(Number(f.fee_paise) * minutes / 60) : Number(f.fee_paise);
    const status = f.needs_approval && !isDesk ? 'requested' : 'confirmed';
    const ref = (await one(tx, `select app.next_ref('booking', 'BK') as ref`))!.ref;
    const row = await one(tx, `insert into app.bookings (ref, facility_id, unit_id, person_id, starts_at, ends_at, guests, purpose, status, fee_paise, deposit_paise,
        decided_by, decided_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
      [ref, f.id, unit.id, actor.personId, startsAt, endsAt, b.guests ?? null, b.purpose, status, fee, f.deposit_paise,
        status === 'confirmed' ? actor.personId : null, status === 'confirmed' ? new Date() : null]);
    const bk = await loadBooking(tx, row!.id);
    const j = status === 'confirmed' ? await charge(tx, actor, bk, zone) : null;
    await audit('booking.made', 'booking', bk.id, `${ref}: ${f.name} for ${unit.label}, ${when(bk, zone)}${status === 'requested' ? ', waiting for the desk' : ''}`
      + `${j ? `; ${rupee(fee + Number(f.deposit_paise))} added to the dues` : ''}`);
    return { id: bk.id, ref, status, fee, deposit: Number(f.deposit_paise) };
  }));

  app.post('/api/bookings/:id/approve', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!desk(actor)) forbidden();
    const b = await loadBooking(tx, idParam.parse(req.params).id);
    if (b.status !== 'requested') fail(409, 'This booking has already been decided.', 'closed');
    if (new Date(b.starts_at).getTime() < Date.now()) fail(409, 'This booking\'s time has passed.', 'closed');
    await tx.query(`update app.bookings set status = 'confirmed', decided_by = $2, decided_at = now() where id = $1`, [b.id, actor.personId]);
    const zone = await tz(tx);
    await charge(tx, actor, b, zone);
    await audit('booking.approved', 'booking', b.id, `${b.ref}: ${b.facility} for ${b.unit} confirmed`);
    return { ok: true };
  }));

  app.post('/api/bookings/:id/reject', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!desk(actor)) forbidden();
    const n = z.object({ note: text(500) }).parse(req.body).note;
    const b = await loadBooking(tx, idParam.parse(req.params).id);
    if (b.status !== 'requested') fail(409, 'This booking has already been decided.', 'closed');
    await tx.query(`update app.bookings set status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 where id = $1`, [b.id, actor.personId, n]);
    await audit('booking.rejected', 'booking', b.id, `${b.ref}: ${b.facility} for ${b.unit} not approved: ${n}`);
    return { ok: true };
  }));

  // Cancelling in time reverses the charge; later, the fee is kept and the deposit goes back. The
  // desk may refund in full whenever (a facility closed for repairs).
  app.post('/api/bookings/:id/cancel', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const p = z.object({ note: z.string().trim().max(500).default(''), fullRefund: z.boolean().default(false) }).parse(req.body ?? {});
    const b = await loadBooking(tx, idParam.parse(req.params).id);
    const isDesk = desk(actor);
    if (!isDesk && !(await myHomes(tx, actor.personId)).some(h => h.id === b.unit_id)) notFound('That booking');
    if (!['requested', 'confirmed'].includes(b.status)) fail(409, 'This booking is already closed.', 'closed');
    if (new Date(b.starts_at).getTime() <= Date.now()) fail(409, 'A booking cannot be cancelled once it has started.', 'closed');
    const inTime = new Date(b.starts_at).getTime() - Date.now() >= b.cancel_hours * 3_600_000;
    let refund = null, kept = 0;
    if (b.charge_journal_id) {
      if (inTime || (isDesk && p.fullRefund)) refund = await reverse(tx, actor, b.charge_journal_id, `${b.ref} cancelled${p.note ? `: ${p.note}` : ''}`);
      else {
        kept = Number(b.fee_paise);
        if (Number(b.deposit_paise)) refund = await post(tx, actor, { kind: 'journal', date: await financeToday(tx), narration: `${b.ref} cancelled late: deposit returned, fee kept`,
          unitId: b.unit_id, source: 'booking', lines: [{ accountId: (await systemAccount(tx, 'deposits_held')).id, debit: Number(b.deposit_paise), unitId: b.unit_id },
            { accountId: (await systemAccount(tx, 'receivables')).id, credit: Number(b.deposit_paise), unitId: b.unit_id, nodeId: b.node_id }] });
      }
    }
    await tx.query(`update app.bookings set status = 'cancelled', cancelled_by = $2, cancelled_at = now(), cancel_note = $3, refund_journal_id = $4 where id = $1`,
      [b.id, actor.personId, p.note || null, refund?.id ?? null]);
    await audit('booking.cancelled', 'booking', b.id, `${b.ref}: ${b.facility} for ${b.unit} cancelled${kept ? `, late: fee ${rupee(kept)} kept` : refund ? ', charge reversed' : ''}`);
    return { ok: true, feeKept: kept };
  }));

  // After the booking: the deposit back to the unit's dues, less anything kept for damage, with the reason.
  app.post('/api/bookings/:id/deposit', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!desk(actor)) forbidden();
    const p = z.object({ kept: rupeesToPaise, note: z.string().trim().max(500).default('') }).parse(req.body ?? {});
    const b = await loadBooking(tx, idParam.parse(req.params).id);
    const deposit = Number(b.deposit_paise), kept = Number(p.kept ?? 0);
    if (b.status !== 'confirmed' || !deposit || b.deposit_journal_id) fail(409, 'There is no deposit to return on this booking.', 'closed');
    if (new Date(b.ends_at).getTime() > Date.now()) fail(409, 'Return the deposit after the booking ends.', 'closed');
    if (kept > deposit) fail(400, `At most the deposit, ${rupee(deposit)}, can be kept.`, 'invalid');
    if (kept && p.note.length < 3) fail(400, 'Say why part of the deposit is kept.', 'invalid');
    const j = await post(tx, actor, { kind: 'journal', date: await financeToday(tx), narration: `${b.ref}: deposit ${kept ? `returned, ${rupee(kept)} kept: ${p.note}` : 'returned in full'}`,
      unitId: b.unit_id, source: 'booking', lines: [{ accountId: (await systemAccount(tx, 'deposits_held')).id, debit: deposit, unitId: b.unit_id },
        ...(deposit - kept ? [{ accountId: (await systemAccount(tx, 'receivables')).id, credit: deposit - kept, unitId: b.unit_id, nodeId: b.node_id }] : []),
        ...(kept ? [{ accountId: (await systemAccount(tx, 'bookings')).id, credit: kept, memo: `Kept from the deposit: ${p.note}` }] : [])] });
    await tx.query(`update app.bookings set deposit_journal_id = $2, deposit_kept_paise = $3 where id = $1`, [b.id, j.id, kept]);
    await audit('booking.deposit', 'booking', b.id, `${b.ref}: deposit ${rupee(deposit - kept)} returned${kept ? `, ${rupee(kept)} kept: ${p.note}` : ''}`);
    return { ok: true };
  }));

  // ---------------------------------------------------------------- lists
  const LIST = `select b.id, b.ref, b.starts_at, b.ends_at, b.status, b.guests, b.purpose, b.fee_paise, b.deposit_paise, b.deposit_kept_paise,
      b.deposit_journal_id is not null as deposit_settled, b.decision_note, b.cancel_note, b.created_at,
      f.id as facility_id, f.name as facility, f.cancel_hours, u.id as unit_id, u.label as unit, p.full_name as person
    from app.bookings b join app.facilities f on f.tenant_id = b.tenant_id and f.id = b.facility_id
    join app.units u on u.tenant_id = b.tenant_id and u.id = b.unit_id join app.people p on p.tenant_id = b.tenant_id and p.id = b.person_id`;

  app.get('/api/bookings/mine', async req => run.auth(req, async ({ tx, actor }) => {
    const units = (await myHomes(tx, actor.personId)).map(h => h.id);
    if (!units.length) return { upcoming: [], past: [] };
    const rows = await many(tx, `${LIST} where b.unit_id = any ($1) and b.ends_at > now() - interval '60 days' order by b.starts_at desc limit 60`, [units]);
    const now = Date.now();
    return { upcoming: rows.filter(r => new Date(r.ends_at).getTime() > now && ['requested', 'confirmed'].includes(r.status)).reverse(),
      past: rows.filter(r => new Date(r.ends_at).getTime() <= now || !['requested', 'confirmed'].includes(r.status)) };
  }));

  app.get('/api/bookings/desk', async req => run.auth(req, async ({ tx, actor }) => {
    if (!desk(actor)) forbidden();
    const zone = await tz(tx);
    const today = localNow(zone).day;
    return {
      today,
      requests: await many(tx, `${LIST} where b.status = 'requested' and b.starts_at > now() order by b.starts_at`),
      day: await many(tx, `${LIST} where b.status = 'confirmed' and b.starts_at < $2 and b.ends_at > $1 order by b.starts_at`,
        [zonedInstant(today, '00:00', zone), zonedInstant(addDays(today, 1), '00:00', zone)]),
      deposits: await many(tx, `${LIST} where b.status = 'confirmed' and b.deposit_paise > 0 and b.deposit_journal_id is null and b.ends_at <= now()
        order by b.ends_at`),
      upcoming: await many(tx, `${LIST} where b.status = 'confirmed' and b.starts_at >= $1 and b.starts_at < $2 order by b.starts_at limit 100`,
        [zonedInstant(addDays(today, 1), '00:00', zone), zonedInstant(addDays(today, 8), '00:00', zone)]),
    };
  }));

  // ---------------------------------------------------------------- the desk sets what can be booked
  const RULES = z.object({ name: z.string().trim().min(1).max(80).optional(), bookable: z.boolean().optional(),
    openTo: z.array(z.enum(['home', 'shop', 'office', 'other'])).min(1).optional(), opensAt: hhmm.optional(), closesAt: hhmm.optional(),
    slotMinutes: z.coerce.number().refine(v => [30, 60, 120, 240].includes(v), 'is 30, 60, 120 or 240 minutes').optional(),
    maxHours: z.coerce.number().int().min(1).max(16).optional(), daysAhead: z.coerce.number().int().min(1).max(180).optional(),
    perMonth: z.coerce.number().int().min(1).max(60).optional(), fee: rupeesToPaise, feePer: z.enum(['booking', 'hour']).optional(), deposit: rupeesToPaise,
    needsApproval: z.boolean().optional(), cancelHours: z.coerce.number().int().min(0).max(168).optional(), rules: z.string().trim().max(2000).optional(),
    capacity: z.coerce.number().int().min(1).max(5000).nullable().optional() });

  app.post('/api/bookings/facilities', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!desk(actor)) forbidden();
    const b = RULES.extend({ name: z.string().trim().min(1).max(80), nodeId: uuid,
      kind: z.enum(['clubhouse', 'pool', 'gym', 'court', 'golf_course', 'park', 'hall', 'play_area', 'parking_area', 'other']) }).parse(req.body);
    await nodeRef(tx, b.nodeId);
    const f = await one(tx, `insert into app.facilities (node_id, name, kind, bookable, capacity) values ($1, $2, $3, true, $4) returning id`,
      [b.nodeId, b.name, b.kind, b.capacity ?? null]);
    await applyRules(tx, f!.id, b);
    await audit('facility.created', 'facility', f!.id, `${b.name} can be booked`);
    return { id: f!.id };
  }));

  app.patch('/api/bookings/facilities/:id', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!desk(actor)) forbidden();
    const { id } = idParam.parse(req.params);
    const b = RULES.parse(req.body);
    if (!await one(tx, `select 1 from app.facilities where id = $1`, [id])) notFound('That facility');
    await applyRules(tx, id, b);
    await audit('facility.rules', 'facility', id, `Booking rules changed`, { changed: Object.keys(b) });
    return { ok: true };
  }));
}

async function applyRules(tx: Tx, id: string, b: Record<string, any>) {
  const cur = await one(tx, `select to_char(opens_at, 'HH24:MI') as o, to_char(closes_at, 'HH24:MI') as c from app.facilities where id = $1`, [id]);
  if (toMin(b.closesAt ?? cur!.c) <= toMin(b.opensAt ?? cur!.o)) fail(400, 'The facility must close after it opens.', 'invalid');
  await tx.query(`update app.facilities set name = coalesce($2, name), bookable = coalesce($3, bookable), open_to = coalesce($4, open_to),
      opens_at = coalesce($5::time, opens_at), closes_at = coalesce($6::time, closes_at), slot_minutes = coalesce($7, slot_minutes), max_hours = coalesce($8, max_hours),
      days_ahead = coalesce($9, days_ahead), per_month = coalesce($10, per_month), fee_paise = coalesce($11, fee_paise), fee_per = coalesce($12, fee_per),
      deposit_paise = coalesce($13, deposit_paise), needs_approval = coalesce($14, needs_approval), cancel_hours = coalesce($15, cancel_hours),
      rules = coalesce($16, rules), capacity = case when $17 then $18 else capacity end where id = $1`,
    [id, b.name ?? null, b.bookable ?? null, b.openTo ?? null, b.opensAt ?? null, b.closesAt ?? null, b.slotMinutes ?? null, b.maxHours ?? null, b.daysAhead ?? null,
      b.perMonth ?? null, b.fee ?? null, b.feePer ?? null, b.deposit ?? null, b.needsApproval ?? null, b.cancelHours ?? null, b.rules ?? null,
      b.capacity !== undefined, b.capacity ?? null]);
}
