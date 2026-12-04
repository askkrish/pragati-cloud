// A working day at Riverside Commons: the gate, attendance, patrol checkpoints and shift handovers.
//
// Added on the first run after Phase 2 and topped up on every run (hourly on the pilot), so the
// homes always show today: deliveries waiting for a home's answer, guests expected on passes,
// visitors inside, last night's handover waiting to be taken over, and 30 days of history behind
// them. The day guard, Murugan, is left to check in himself, so a presenter can show the check-in.
// Every name, number, vehicle and company is made up; visitors' mobiles use the +91 95001 range.
import { randomBytes } from 'node:crypto';
import { many, one, type Tx } from '../server/src/db.ts';
import { addDays, localNow, zonedInstant } from '../server/src/services/schedule.ts';
import { EARLY, historyStart, RECENT, steady } from './history.ts';

const TZ = 'Asia/Kolkata';
let s = 20261205;
const rand = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const at = (day: string, minutes: number) => {
  const d = addDays(day, Math.floor(minutes / 1440)), m = ((minutes % 1440) + 1440) % 1440;
  return zonedInstant(d, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, TZ);
};
const plus = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// A point in south Chennai for the made-up campus; check-in counts as at the site within 400 m.
const SITE = { lat: 12.9046, lng: 80.2275, radius: 400 };
const DEMO_GUARD = 'Murugan Sekar';

const CHECKPOINTS: [string, string, string | null][] = [
  ['Main gate', 'Riverside Commons', null], ['Service gate', 'Riverside Commons', null], ['Basement ramp', 'Riverside Commons', null],
  ['Basement level 1, east', 'Riverside Commons', null], ['Pump room', 'Riverside Commons', null], ['STP fence', 'Riverside Commons', null],
  ['Retail arcade back lane', 'Retail arcade', null], ['Clubhouse', 'Riverside Commons', null],
  // The association pays for NFC tags in the tower and office lobbies.
  ['Tower A lobby', 'Tower A', '04:A2:3B:5C:71:80:01'], ['Tower B lobby', 'Tower B', '04:A2:3B:5C:71:80:02'],
  ['Tower C lobby', 'Tower C', '04:A2:3B:5C:71:80:03'], ['Office block lobby', 'Office block', '04:A2:3B:5C:71:80:04'],
];
const ROUNDS: Record<string, string[]> = {
  'Basement parking patrol': ['Basement ramp', 'Basement level 1, east', 'Pump room'],
  'Perimeter patrol, day': ['Main gate', 'Service gate', 'STP fence', 'Retail arcade back lane'],
  'Perimeter patrol, evening': ['Main gate', 'Service gate', 'STP fence', 'Retail arcade back lane'],
  'Tower lobbies patrol': ['Tower A lobby', 'Tower B lobby', 'Tower C lobby', 'Office block lobby', 'Clubhouse'],
  'Basement and pump room patrol': ['Basement ramp', 'Basement level 1, east', 'Pump room', 'STP fence'],
};

const COURIERS = ['QuickMart', 'ParcelGo', 'Swift Eats', 'FreshCart', 'Daily Dairy', 'BoxDrop'];
const CABS = ['CityRide', 'Zoom Cabs', 'Metro Taxi'];
const VENDORS: [string, string][] = [['Elevate Lifts (AMC)', 'Lift service'], ['Shield Pest Control', 'Pest control, common areas'],
  ['AquaCare STP Services', 'STP operator visit'], ['PowerGen Services', 'DG set service'], ['Brightspark Electricals', 'Panel inspection']];
const FIRST = ['Ravi', 'Kumar', 'Suresh', 'Anbu', 'Prakash', 'Mani', 'Dinesh', 'Vijay', 'Imran', 'Salim', 'Ganesh', 'Babu', 'Senthil', 'Raja'];
const GUESTS = ['Sundar and family', 'Priya Mohan', 'Arvind Rao', 'Hema and Ravi', 'Kiran Desai', 'Lata Krishnan', 'Farhan Ali', 'Nithya S'];
const plate = () => `TN ${String(between(1, 22)).padStart(2, '0')} ${pick(['A', 'B', 'C', 'D', 'AB', 'BK', 'CX'])} ${between(1000, 9999)}`;
const phone = () => `+9195001${String(between(0, 99999)).padStart(5, '0')}`;

const HANDOVER: Record<string, string[]> = {
  security: [
    'Quiet shift. Two late deliveries for Tower B handled at the gate. Visitor log checked and signed.',
    'Water tanker came at 05:10, entry logged. All patrol checkpoints scanned on time.',
    'Resident function in the clubhouse till 22:30, about 40 guests on passes. All left by 23:15.',
    'Lift AMC technician came for A2 and left at 16:40. Parcel for C-402 kept at the gate desk.',
    'Two cabs turned away for B-604; the resident did not answer. Fire lane kept clear.',
  ],
  housekeeping: [
    'Tower A lobby mopped twice after the rain. Garbage room washed. Floor cleaner running low, two cans left.',
    'Office block washrooms done at 20:30. Clubhouse gym wiped down. Spill near R-07 in the arcade cleaned.',
    'Lobbies done by 05:40. Tower C garbage chute was blocked at floor 4; cleared and reported.',
    'Basement level 1 swept. Retail arcade bins emptied twice; the Saturday crowd was heavy.',
  ],
};
const ISSUES: Record<string, string[]> = {
  security: ['', '', '', 'Gate barrier slow to lift; reset twice', 'CCTV camera 7 at the service gate offline from 02:00', 'Visitor parking full by 19:00'],
  housekeeping: ['', '', '', 'Floor cleaner running low', 'Garbage chute door in Tower C sticking'],
};

const people = async (tx: Tx) => new Map((await many(tx, `select id, full_name from app.people where archived_at is null`)).map(p => [p.full_name as string, p.id as string]));

export async function seedCampusDay(tx: Tx) {
  const ids = await people(tx);
  if (!await one(tx, `select 1 from app.checkpoints limit 1`)) await setUp(tx);
  await rosterAhead(tx, ids);
  await topUpAttendance(tx, ids);
  await topUpPatrolScans(tx);
  await topUpHandovers(tx, ids);
  await topUpGate(tx, ids);
}

async function setUp(tx: Tx) {
  const cp: Record<string, string> = {};
  for (const [name, place, nfc] of CHECKPOINTS) {
    const node = (await one(tx, `select id from app.property_nodes where name = $1`, [place]))!.id;
    cp[name] = (await one(tx, `insert into app.checkpoints (node_id, name, token, nfc_uid) values ($1, $2, $3, $4) returning id`,
      [node, name, randomBytes(15).toString('base64url'), nfc]))!.id;
  }
  for (const [title, points] of Object.entries(ROUNDS))
    await tx.query(`update app.routines set checkpoint_ids = $2 where title = $1`, [title, points.map(p => cp[p])]);
  await tx.query(`update app.tenants set site_lat = $1, site_lng = $2, site_radius_m = $3`, [SITE.lat, SITE.lng, SITE.radius]);
  console.log('  Riverside Commons: patrol checkpoints and the site location set up');
}

// Leave and swapped shifts over the next week, so the roster always has some.
async function rosterAhead(tx: Tx, ids: Map<string, string>) {
  const today = localNow(TZ).day;
  if (await one(tx, `select 1 from app.roster_entries where day > $1::date and day <= $1::date + 7`, [today])) return;
  const shift = new Map((await many(tx, `select id, name from app.shifts`)).map(x => [x.name as string, x.id as string]));
  const by = ids.get('Karthik Selvaraj')!;
  for (const [who, d, sh, reason] of [
    ['Valli Perumal', 3, null, 'Leave: family function'], ['Bala Subramani', 5, 'Day', 'Swapped with Arun'], ['Arun Kumar', 5, 'Night', 'Swapped with Bala'],
    ['Selvam Rajan', 6, null, 'Weekly off moved'],
  ] as const)
    await tx.query(`insert into app.roster_entries (person_id, day, shift_id, reason, created_by) values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [ids.get(who), addDays(today, d), sh ? shift.get(sh) : null, reason, by]);
}

// Check-ins for every shift that has started, mostly a few minutes early, now and then late, and now
// and then not at all (a day off not put on the roster); check-outs as shifts end. Today's day guard
// is left to check in himself. The days before the earliest check-in are filled once, back to the
// start of the history.
async function topUpAttendance(tx: Tx, ids: Map<string, string>) {
  const today = localNow(TZ).day, now = Date.now(), start = historyStart(today);
  const staff = await many(tx, `select m.person_id, p.full_name, s.id as shift_id, to_char(s.starts_at, 'HH24:MI') as starts, to_char(s.ends_at, 'HH24:MI') as ends
    from app.memberships m join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    join app.shifts s on s.tenant_id = m.tenant_id and s.id = m.shift_id where m.status = 'active'`);
  const shifts = new Map((await many(tx, `select id, to_char(starts_at, 'HH24:MI') as starts, to_char(ends_at, 'HH24:MI') as ends from app.shifts`)).map(x => [x.id, x]));
  const span = (await one(tx, `select min(day)::text as first, max(day)::text as last from app.attendance`))!;
  const ranges: [string, string, number][] = [];
  if (span.first && span.first > addDays(start, 1)) ranges.push([start, addDays(span.first, -1), EARLY.absent]);
  ranges.push([span.last && span.last > start ? addDays(span.last, -1) : start, today, RECENT.absent]);
  const changes = await many(tx, `select person_id, day::text as day, shift_id from app.roster_entries where day >= $1`, [start]);
  const end = (day: string, sh: any) => at(day, toMin(sh.ends) + (toMin(sh.ends) <= toMin(sh.starts) ? 1440 : 0));
  let added = 0;
  for (const [from, to, absent] of ranges) for (let day = from; day <= to; day = addDays(day, 1)) {
    for (const p of staff) {
      if (day === today && p.full_name === DEMO_GUARD) continue;
      if (day < today && steady(`${p.person_id}|${day}`) < absent) continue;
      const ch = changes.find(c => c.person_id === p.person_id && c.day === day);
      if (ch && !ch.shift_id) continue;
      const sh = shifts.get(ch?.shift_id ?? p.shift_id)!;
      const begins = at(day, toMin(sh.starts));
      if (begins.getTime() > now) continue;
      const late = rand() < 0.06 ? between(4, 25) : 0;
      const inAt = late ? plus(begins, 10 + late) : plus(begins, -between(2, 14));
      if (inAt.getTime() > now) continue;
      const out = plus(end(day, sh), between(2, 20));
      const jitter = () => (rand() - 0.5) * 0.0014;
      const lat = SITE.lat + jitter(), lng = SITE.lng + jitter();
      const metres = Math.round(Math.hypot((lat - SITE.lat) * 111_000, (lng - SITE.lng) * 108_000));
      const r = await tx.query(`insert into app.attendance (person_id, day, shift_id, check_in_at, check_in_lat, check_in_lng, check_in_accuracy_m,
          check_in_distance_m, within_site, late_minutes, check_out_at) values ($1, $2, $3, $4, $5, $6, $7, $8, true, $9, $10) on conflict do nothing`,
        [p.person_id, day, sh.id, inAt, lat.toFixed(6), lng.toFixed(6), between(8, 35), metres, late, out.getTime() < now ? out : null]);
      added += r.rowCount ?? 0;
    }
  }
  // Shifts that have ended since: check out, a few minutes after the end.
  for (const a of await many(tx, `select id, day::text as day, shift_id, check_in_at from app.attendance where check_out_at is null and shift_id is not null`)) {
    const out = plus(end(a.day, shifts.get(a.shift_id)), between(2, 15));
    if (out.getTime() < now - 10 * 60_000 && out > new Date(a.check_in_at)) await tx.query(`update app.attendance set check_out_at = $2 where id = $1`, [a.id, out]);
  }
  if (added) console.log(`  Riverside Commons: ${added} check-ins added`);
  void ids;
}

// Scans for each patrol round recorded since the last run: every checkpoint for a round done, the
// first one or two for a round skipped or blocked.
async function topUpPatrolScans(tx: Tx) {
  const today = localNow(TZ).day;
  const rounds = await many(tx, `select r.id, r.checkpoint_ids, r.assignee_person_id, s.start_time::text as start
    from app.routines r join lateral (select start_time from app.routine_schedules x where x.routine_id = r.id order by effective_from desc limit 1) s on true
    where cardinality(r.checkpoint_ids) > 0 and r.archived_at is null`);
  if (!rounds.length) return;
  const nfc = new Set((await many(tx, `select id from app.checkpoints where nfc_uid is not null`)).map(x => x.id));
  const checks = await many(tx, `select c.routine_id, c.occurrence_on::text as day, c.status, c.performed_at, c.recorded_by from app.routine_checks c
    where c.routine_id = any ($1) and c.occurrence_on >= $2
      and not exists (select 1 from app.patrol_scans p where p.routine_id = c.routine_id and p.day = c.occurrence_on)`, [rounds.map(r => r.id), historyStart(today)]);
  let added = 0;
  for (const c of checks) {
    const r = rounds.find(x => x.id === c.routine_id)!;
    const points = r.checkpoint_ids as string[];
    const who = c.recorded_by ?? r.assignee_person_id;
    const done = c.status === 'done';
    const n = done ? points.length : Math.min(points.length - 1, between(1, 2));
    const gap = between(5, 9);
    const startAt = done && c.performed_at ? plus(new Date(c.performed_at), -gap * (points.length - 1)) : at(c.day, toMin(r.start ?? '09:00') + between(2, 10));
    for (let i = 0; i < n; i++) {
      const when = plus(startAt, i * gap + between(0, 2));
      if (when.getTime() > Date.now()) break;
      await tx.query(`insert into app.patrol_scans (checkpoint_id, routine_id, day, person_id, scanned_at, method) values ($1, $2, $3, $4, $5, $6)`,
        [points[i], r.id, c.day, who, when, nfc.has(points[i]) ? 'nfc' : 'qr']);
      added++;
    }
  }
  if (added) console.log(`  Riverside Commons: ${added} checkpoint scans added`);
}

// One handover per shift and team, written as the shift ends, taken over by the next shift and
// signed off by the supervisor. Last night's stays open: the guard takes it over and the supervisor
// signs off the housekeeping one in the demo.
async function topUpHandovers(tx: Tx, ids: Map<string, string>) {
  const today = localNow(TZ).day, now = Date.now();
  const shift = new Map((await many(tx, `select id, name, to_char(starts_at, 'HH24:MI') as starts, to_char(ends_at, 'HH24:MI') as ends from app.shifts
    where name in ('Day', 'Night')`)).map(x => [x.name as string, x]));
  if (shift.size < 2) return;
  const crew: Record<string, Record<string, string>> = {
    security: { Day: 'Murugan Sekar', Night: 'Selvam Rajan' }, housekeeping: { Day: 'Meena Kannan', Night: 'Valli Perumal' },
  };
  const signer: Record<string, string> = { Day: 'Joseph Dass', Night: 'Karthik Selvaraj' };
  const start = historyStart(today);
  const span = (await one(tx, `select min(day)::text as first, max(day)::text as last from app.shift_handovers`))!;
  const ranges: [string, string][] = [];
  if (span.first && span.first > addDays(start, 1)) ranges.push([start, addDays(span.first, -1)]);
  ranges.push([span.last && span.last > start ? addDays(span.last, -1) : start, today]);
  // The night shift that ended most recently is the one the demo leaves open.
  const nightEnds = (day: string) => at(day, toMin(shift.get('Night')!.ends) + 1440);
  const openNight = nightEnds(addDays(today, -1)).getTime() <= now ? addDays(today, -1) : addDays(today, -2);
  let added = 0;
  for (const [from, to] of ranges) for (let day = from; day <= to; day = addDays(day, 1)) {
    for (const name of ['Day', 'Night']) {
      const sh = shift.get(name)!;
      const ends = name === 'Night' ? nightEnds(day) : at(day, toMin(sh.ends));
      const written = plus(ends, -between(5, 15));
      if (written.getTime() > now) continue;
      for (const team of ['security', 'housekeeping']) {
        const other = name === 'Day' ? 'Night' : 'Day';
        const demo = name === 'Night' && day === openNight;
        const body = demo && team === 'security'
          ? 'Quiet night. Basement ramp light near pillar 14 flickering; job raised. Parcel for B-402 kept at the gate desk.'
          : pick(HANDOVER[team]);
        const issues = demo && team === 'security' ? 'Gate barrier slow to lift; reset twice at 04:10' : pick(ISSUES[team]);
        const ack = plus(ends, between(3, 12)), signed = plus(ends, name === 'Night' ? between(200, 240) : between(50, 80));
        const acked = !(demo && team === 'security') && ack.getTime() < now;
        const signedOff = !demo && signed.getTime() < now;
        const r = await tx.query(`insert into app.shift_handovers (shift_id, day, team, written_by, written_at, body, issues, acknowledged_by, acknowledged_at,
            signed_off_by, signed_off_at, sign_off_note) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict do nothing`,
          [sh.id, day, team, ids.get(crew[team][name]), written, body, issues, acked ? ids.get(crew[team][other]) : null, acked ? ack : null,
            signedOff ? ids.get(signer[name]) : null, signedOff ? signed : null, signedOff && issues ? pick(['Vendor called', 'Noted; job raised', 'Ordered']) : '']);
        added += r.rowCount ?? 0;
      }
    }
  }
  // Earlier handovers left open (a demo night that has passed) are taken over and signed off as they would have been.
  for (const h of await many(tx, `select h.id, h.team, s.name as shift, h.written_at, h.acknowledged_at from app.shift_handovers h
      join app.shifts s on s.tenant_id = h.tenant_id and s.id = h.shift_id where (h.acknowledged_at is null or h.signed_off_at is null)
      and h.day < $1 and s.name in ('Day', 'Night')`, [openNight])) {
    const other = h.shift === 'Day' ? 'Night' : 'Day';
    const written = new Date(h.written_at);
    await tx.query(`update app.shift_handovers set acknowledged_by = coalesce(acknowledged_by, $2), acknowledged_at = coalesce(acknowledged_at, $3),
        signed_off_by = coalesce(signed_off_by, $4), signed_off_at = coalesce(signed_off_at, $5) where id = $1`,
      [h.id, ids.get(crew[h.team]?.[other] ?? 'Karthik Selvaraj'), plus(written, 15), ids.get(signer[h.shift]), plus(written, 200)]);
  }
  if (added) console.log(`  Riverside Commons: ${added} handovers added`);
}

// ---------------------------------------------------------------- the gate
type Visit = { at: Date; kind: string; unit: { id: string; person: string } | null; name: string | null; company: string | null; phone: string | null;
  vehicle: string | null; purpose: string; how: 'app' | 'guard' | 'pass' | 'denied'; stay: number; pass?: { from: Date; until: Date; multi: boolean } };
// The waiting visitors the guard and the homes see; raised again when they go stale.
const LIVE: [string, string, string, string, number][] = [
  ['delivery', 'Ravi', 'QuickMart', 'A-702', 3], ['delivery', 'Prakash', 'ParcelGo', 'O-301', 7],
];

async function topUpGate(tx: Tx, ids: Map<string, string>) {
  const today = localNow(TZ).day, now = Date.now();
  const homes = await many(tx, `select u.id, u.label, coalesce(
      (select o.person_id from app.ownerships o where o.unit_id = u.id and o.ends_on is null limit 1),
      (select oc.person_id from app.occupancies oc where oc.unit_id = u.id and oc.ends_on is null limit 1),
      (select op.person_id from app.organisation_units ou join app.organisation_people op on op.tenant_id = ou.tenant_id and op.organisation_id = ou.organisation_id
        and op.position = 'admin' and op.ends_on is null where ou.unit_id = u.id and ou.ends_on is null limit 1)) as person
    from app.units u where u.archived_at is null`);
  const withPeople = homes.filter(h => h.person);
  const unit = (label: string) => { const h = homes.find(x => x.label === label)!; return { id: h.id as string, person: h.person as string }; };
  const guardAt = (d: Date) => { const m = (d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440; return ids.get(m >= 360 && m < 1080 ? 'Murugan Sekar' : 'Selvam Rajan')!; };
  const livePairs = LIVE.map(l => `${l[1]}|${l[2]}`);
  const last = (await one(tx, `select max(requested_at) as at from app.gate_entries where not ((coalesce(visitor_name, '') || '|' || coalesce(company, '')) = any ($1))`,
    [livePairs]))?.at as Date | null;
  const start = historyStart(today);
  const since = last ? new Date(last).getTime() : at(start, 0).getTime();
  // [first day, last day, after, up to]: the days before the earliest visit are filled once, back to the
  // start of the history; then the days since the last run.
  const ranges: [string, string, number, number][] = [];
  const first = (await one(tx, `select min(requested_at) as at from app.gate_entries where not ((coalesce(visitor_name, '') || '|' || coalesce(company, '')) = any ($1))`,
    [livePairs]))?.at as Date | null;
  if (first && localNow(TZ, new Date(first)).day > addDays(start, 1))
    ranges.push([start, localNow(TZ, new Date(first)).day, at(start, 0).getTime() - 1, new Date(first).getTime() - 1]);
  ranges.push([localNow(TZ, new Date(since)).day, today, since, now - 10 * 60_000]);
  // Standing passes for daily help, renewed monthly.
  const help: [string, string, string][] = [['A-702', 'Kamala', 'daily_help'], ['O-301', 'Raju (office assistant)', 'daily_help']];
  const helpPass = new Map<string, string>(), helpFrom = new Map<string, number>();
  for (const [label, name, kind] of help) {
    const u = unit(label);
    let p = await one(tx, `select id, valid_from from app.gate_passes where unit_id = $1 and visitor_name = $2 and cancelled_at is null and valid_until > now() + interval '2 days'`, [u.id, name]);
    if (!p) p = await one(tx, `insert into app.gate_passes (unit_id, kind, visitor_name, code, valid_from, valid_until, multi_entry, created_by, note)
        values ($1, $2, $3, $4, $5, $6, true, $7, 'Comes every morning') returning id, valid_from`,
      [u.id, kind, name, String(between(100000, 999999)), at(addDays(today, -31), 0), at(addDays(today, 30), 0), u.person]);
    helpPass.set(label, p!.id);
    helpFrom.set(label, new Date(p!.valid_from).getTime());
  }
  let added = 0;
  for (const [fromDay, toDay, after, upTo] of ranges) for (let day = fromDay; day <= toDay; day = addDays(day, 1)) {
    const visits: Visit[] = [];
    const t = (a: number, b: number) => at(day, between(a, b));
    for (let i = 0, n = between(6, 10); i < n; i++) {
      const h = pick(withPeople);
      visits.push({ at: t(8 * 60, 22 * 60), kind: 'delivery', unit: { id: h.id, person: h.person }, name: pick(FIRST), company: pick(COURIERS), phone: rand() < 0.4 ? phone() : null,
        vehicle: null, purpose: '', how: rand() < 0.05 ? 'denied' : rand() < 0.15 ? 'guard' : 'app', stay: between(4, 15) });
    }
    for (let i = 0, n = between(2, 4); i < n; i++) {
      const h = pick(withPeople), when = t(10 * 60, 20 * 60);
      visits.push({ at: when, kind: 'guest', unit: { id: h.id, person: h.person }, name: pick(GUESTS), company: null, phone: rand() < 0.5 ? phone() : null,
        vehicle: rand() < 0.5 ? plate() : null, purpose: '', how: 'pass', stay: between(60, 240), pass: { from: plus(when, -60), until: plus(when, 180), multi: false } });
    }
    for (let i = 0, n = between(1, 3); i < n; i++) {
      const h = pick(withPeople);
      visits.push({ at: t(6 * 60, 23 * 60), kind: 'cab', unit: { id: h.id, person: h.person }, name: pick(FIRST), company: pick(CABS), phone: null, vehicle: plate(),
        purpose: 'Pick-up', how: 'app', stay: between(2, 6) });
    }
    for (let i = 0, n = between(0, 2); i < n; i++) {
      const [company, purpose] = pick(VENDORS);
      visits.push({ at: t(9 * 60 + 30, 16 * 60), kind: 'vendor', unit: null, name: pick(FIRST), company, phone: phone(), vehicle: rand() < 0.5 ? plate() : null,
        purpose, how: 'guard', stay: between(45, 180) });
    }
    for (const [label, name] of help) visits.push({ at: t(7 * 60 + 10, 7 * 60 + 45), kind: 'daily_help', unit: unit(label), name, company: null, phone: null,
      vehicle: null, purpose: '', how: 'pass', stay: between(150, 200), pass: undefined });
    visits.sort((a, b) => a.at.getTime() - b.at.getTime());
    for (const v of visits) {
      if (v.at.getTime() <= after || v.at.getTime() > upTo) continue;
      const decided = plus(v.at, v.how === 'pass' ? 0 : between(1, 4));
      const entered = v.how === 'denied' ? null : plus(decided, v.how === 'pass' ? 0 : 1);
      const left = entered ? plus(entered, v.stay) : null;
      const status = v.how === 'denied' ? 'turned_away' : left!.getTime() < now ? 'left' : 'inside';
      const helpLabel = v.kind === 'daily_help' ? homes.find(h => h.id === v.unit!.id)!.label as string : null;
      // Before the standing pass began, daily help was let in on the guard's word.
      let passId: string | null = helpLabel && v.at.getTime() >= (helpFrom.get(helpLabel) ?? 0) ? helpPass.get(helpLabel) ?? null : null;
      if (helpLabel && !passId) v.how = 'guard';
      if (v.pass) passId = (await one(tx, `insert into app.gate_passes (unit_id, kind, visitor_name, visitor_phone, vehicle_no, code, valid_from, valid_until, created_by, created_at)
        values ($1, 'guest', $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [v.unit!.id, v.name, v.phone, v.vehicle, String(between(100000, 999999)), v.pass.from, v.pass.until, v.unit!.person, plus(v.pass.from, -between(60, 1440))]))!.id;
      const guard = guardAt(v.at);
      await tx.query(`insert into app.gate_entries (ref, unit_id, pass_id, kind, visitor_name, visitor_phone, vehicle_no, company, purpose, status, approved_via,
          decided_by, decided_at, logged_by, requested_at, entered_at, left_at, left_logged_by, note)
        values (app.next_ref('gate', 'GT'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [v.unit?.id ?? null, passId, v.kind, v.name, v.phone, v.vehicle, v.company, v.purpose, status, v.how === 'denied' ? null : v.how,
          v.how === 'app' || v.how === 'denied' ? v.unit!.person : v.how === 'pass' ? v.unit!.person : guard, decided, guard, v.at, entered,
          status === 'left' ? left : null, status === 'left' ? guardAt(left!) : null,
          v.how === 'guard' && v.unit ? 'Answered on the intercom' : v.how === 'denied' ? 'The home said no in the app' : '']);
      added++;
    }
  }
  // Visitors still inside from earlier runs leave after their usual stay.
  await tx.query(`update app.gate_entries set status = 'left', left_at = entered_at + case kind when 'guest' then interval '3 hours' when 'vendor' then interval '2 hours'
      when 'daily_help' then interval '3 hours' else interval '10 minutes' end, left_logged_by = logged_by
    where status = 'inside' and entered_at < now() - case kind when 'guest' then interval '3 hours' when 'vendor' then interval '2 hours'
      when 'daily_help' then interval '3 hours' else interval '10 minutes' end
      and not ((coalesce(visitor_name, '') || '|' || coalesce(company, '')) = any ($1))`, [livePairs]);

  // The visitors waiting at the gate now, and this evening's guest for A-702.
  for (const [kind, name, company, label, ago] of LIVE) {
    const u = unit(label);
    const open = await one(tx, `select id, status, requested_at from app.gate_entries where visitor_name = $1 and company = $2 and status in ('waiting', 'approved', 'denied', 'inside')
      order by requested_at desc limit 1`, [name, company]);
    if (open && now - new Date(open.requested_at).getTime() < 50 * 60_000) continue;
    if (open) await tx.query(`update app.gate_entries set status = case when status = 'inside' then 'left' else 'turned_away' end,
        left_at = case when status = 'inside' then now() else left_at end, note = case when status = 'inside' then note else 'Left without waiting' end where id = $1`, [open.id]);
    await tx.query(`insert into app.gate_entries (ref, unit_id, kind, visitor_name, company, status, logged_by, requested_at)
      values (app.next_ref('gate', 'GT'), $1, $2, $3, $4, 'waiting', $5, $6)`, [u.id, kind, name, company, guardAt(new Date()), new Date(now - ago * 60_000)]);
    added++;
  }
  const lakshmi = unit('A-702');
  if (!await one(tx, `select 1 from app.gate_passes p where p.unit_id = $1 and p.kind = 'guest' and not p.multi_entry and p.cancelled_at is null
      and p.valid_until > now() and p.valid_from < now() + interval '20 hours'
      and not exists (select 1 from app.gate_entries e where e.pass_id = p.id)`, [lakshmi.id])) {
    const evening = at(today, 17 * 60 + 30).getTime() > now ? today : addDays(today, 1);
    await tx.query(`insert into app.gate_passes (unit_id, kind, visitor_name, visitor_phone, vehicle_no, code, valid_from, valid_until, created_by, note)
      values ($1, 'guest', 'Sundar and family', '+919500100777', 'TN 09 BK 4521', $2, $3, $4, $5, 'Dinner')`,
      [lakshmi.id, String(between(100000, 999999)), at(evening, 17 * 60 + 30), at(evening, 22 * 60), lakshmi.person]);
  }
  if (added) console.log(`  Riverside Commons: ${added} gate entries added`);
}
