// The people on duty: who should be on shift, who has checked in (with a selfie and the phone's
// location), patrol rounds scanned checkpoint by checkpoint, roster changes, and the handover at the end
// of each shift, signed off by the supervisor.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Actor } from '../actor.ts';
import type { Runner, Services } from '../app.ts';
import { many, one, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { manages, nodeRef } from '../services/operations.ts';
import { rosterChanges, SHIFT_COLS, shiftNow, siteClock, teamOf, type ShiftDef } from '../services/roster.ts';
import { isLate, normalise, versionOn, zonedInstant } from '../services/schedule.ts';
import { date, idParam, uuid, z } from './z.ts';

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const coords = { lat: z.coerce.number().min(-90).max(90).nullable().optional(), lng: z.coerce.number().min(-180).max(180).nullable().optional() };

// Distance in metres between two points (haversine).
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = 6_371_000, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * r * Math.asin(Math.sqrt(h)));
}

// The person's shift memberships (the standing roster).
async function standingShifts(tx: Tx, personIds?: string[]) {
  return many(tx, `select m.person_id, p.full_name, r.key as role_key, r.name as role, ${SHIFT_COLS()}
    from app.memberships m join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id and r.archived_at is null
    join app.shifts s on s.tenant_id = m.tenant_id and s.id = m.shift_id
    where m.status = 'active' and ($1::uuid[] is null or m.person_id = any ($1)) order by r.name, p.full_name`, [personIds ?? null]);
}
const asShift = (r: any): ShiftDef => ({ id: r.id, name: r.name, starts: r.starts, ends: r.ends, grace: r.grace });

// The person's shift now (or the one they are about to start), and their attendance for it.
export async function myDuty(tx: Tx, actor: Actor) {
  const rows = await standingShifts(tx, [actor.personId]);
  if (!rows.length) return null;
  const c = await siteClock(tx);
  const changes = (await rosterChanges(tx, [actor.personId], [c.today, c.yesterday])).get(actor.personId) ?? [];
  let current: { shift: ShiftDef; day: string } | null = null;
  for (const r of rows) { current = shiftNow(asShift(r), changes, c); if (current) break; }
  if (!current) return { onShift: false, shift: null, day: null, attendance: null, team: teamOf(rows.map(r => r.role_key)) };
  const att = await one(tx, `select id, check_in_at, check_out_at, within_site, late_minutes, check_in_distance_m from app.attendance
    where person_id = $1 and day = $2 and shift_id = $3`, [actor.personId, current.day, current.shift.id]);
  return { onShift: true, shift: current.shift, day: current.day, attendance: att ?? null, team: teamOf(rows.map(r => r.role_key)) };
}

// Everyone on the roster today: who should be on now, who has checked in, who is on leave.
export async function rosterToday(tx: Tx) {
  const c = await siteClock(tx);
  const rows = await standingShifts(tx);
  const people = [...new Set(rows.map(r => r.person_id))];
  const changes = await rosterChanges(tx, people, [c.today, c.yesterday]);
  const att = await many(tx, `select person_id, day::text as day, shift_id, check_in_at, check_out_at, within_site, late_minutes
    from app.attendance where day in ($1::date, $2::date)`, [c.today, c.yesterday]);
  const seen = new Set<string>();
  const out = [];
  for (const r of rows) {
    if (seen.has(r.person_id)) continue;
    seen.add(r.person_id);
    const mine = changes.get(r.person_id) ?? [];
    const now = shiftNow(asShift(r), mine, c);
    const todayChange = mine.find(ch => ch.day === c.today);
    const shift = now?.shift ?? (todayChange ? todayChange.shift : asShift(r));
    const day = now?.day ?? c.today;
    const a = shift ? att.find(x => x.person_id === r.person_id && x.day === day && x.shift_id === shift.id) : null;
    const startsIn = shift ? (toMin(shift.starts) - c.localMin + 1440) % 1440 : null;
    const state = todayChange && !todayChange.shift && !now ? 'leave'
      : a?.check_out_at ? 'checked_out' : a ? (a.late_minutes > 0 ? 'late' : 'present')
      : now ? (c.localMin - toMin(now.shift.starts) + 1440) % 1440 > 15 && (c.localMin - toMin(now.shift.starts) + 1440) % 1440 < 12 * 60 ? 'missing' : 'due'
      : 'off';
    out.push({ personId: r.person_id, name: r.full_name, role: r.role, roleKey: r.role_key, shift: shift ? `${shift.name} ${shift.starts}–${shift.ends}` : null,
      changed: !!todayChange, onShiftNow: !!now, state, checkedInAt: a?.check_in_at ?? null, checkedOutAt: a?.check_out_at ?? null,
      withinSite: a?.within_site ?? null, lateMinutes: a?.late_minutes ?? 0, startsInMinutes: now ? null : startsIn });
  }
  return { today: c.today, minute: `${String(Math.floor(c.localMin / 60)).padStart(2, '0')}:${String(c.localMin % 60).padStart(2, '0')}`, people: out };
}

// Today's patrol rounds: each round's checkpoints and which have been scanned.
export async function patrolsToday(tx: Tx, actor: Actor, onlyMine: boolean) {
  const c = await siteClock(tx);
  const rounds = await many(tx, `select r.id, r.ref, r.title, r.checkpoint_ids, r.assignee_person_id, r.backup_person_id, p.full_name as assignee
    from app.routines r left join app.people p on p.tenant_id = r.tenant_id and p.id = r.assignee_person_id
    where r.archived_at is null and cardinality(r.checkpoint_ids) > 0
      and (not $1 or r.assignee_person_id = $2 or r.backup_person_id = $2) order by r.title`, [onlyMine, actor.personId]);
  if (!rounds.length) return [];
  const versions = (await many(tx, `select * from app.routine_schedules where routine_id = any ($1)`, [rounds.map(r => r.id)])).map(normalise);
  const points = new Map((await many(tx, `select c.id, c.name, n.name as place from app.checkpoints c
    join app.property_nodes n on n.tenant_id = c.tenant_id and n.id = c.node_id where c.archived_at is null`)).map(p => [p.id, p]));
  const scans = await many(tx, `select s.routine_id, s.checkpoint_id, s.scanned_at, s.method from app.patrol_scans s where s.day = $1`, [c.today]);
  const out = [];
  for (const r of rounds) {
    const v = versionOn(versions.filter(x => (x as any).routine_id === r.id), c.today);
    if (!v) continue;
    const mineScans = scans.filter(s => s.routine_id === r.id);
    out.push({ id: r.id, ref: r.ref, title: r.title, assignee: r.assignee, start: v.start_time, end: v.end_time,
      checkpoints: (r.checkpoint_ids as string[]).map(id => {
        const s = mineScans.find(x => x.checkpoint_id === id);
        return { id, name: points.get(id)?.name ?? 'Checkpoint', place: points.get(id)?.place ?? '', scannedAt: s?.scanned_at ?? null, method: s?.method ?? null };
      }) });
  }
  return out;
}

export async function workforceRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  // ---------------------------------------------------------------- attendance
  app.get('/api/duty', async req => run.auth(req, async ({ tx, actor }) => myDuty(tx, actor)));

  app.post('/api/attendance/check-in', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ photoFileId: uuid.nullable().optional(), accuracy: z.coerce.number().min(0).max(100_000).nullable().optional(), ...coords,
      note: z.string().trim().max(500).default('') }).parse(req.body ?? {});
    const d = await myDuty(tx, actor);
    if (!d) forbidden();
    if (!d!.onShift || !d!.shift) fail(409, 'You can check in when your shift starts.', 'off_shift');
    if (d!.attendance) fail(409, 'You have already checked in for this shift.', 'already');
    if (b.photoFileId && !await one(tx, `select 1 from app.files where id = $1 and purpose = 'attendance' and uploaded_by = $2`, [b.photoFileId, actor.personId]))
      fail(400, 'Take the selfie again.', 'invalid');
    const site = await one(tx, `select site_lat, site_lng, site_radius_m, timezone from app.tenants`);
    const distance = b.lat != null && b.lng != null && site!.site_lat != null
      ? metresBetween({ lat: b.lat, lng: b.lng }, { lat: Number(site!.site_lat), lng: Number(site!.site_lng) }) : null;
    const within = distance === null ? null : distance <= site!.site_radius_m + Math.min(b.accuracy ?? 0, 200);
    const start = zonedInstant(d!.day!, d!.shift!.starts, site!.timezone);
    const late = Math.max(0, Math.round((Date.now() - start.getTime()) / 60_000) - 10);
    const a = await one(tx, `insert into app.attendance (person_id, day, shift_id, check_in_at, check_in_photo, check_in_lat, check_in_lng,
        check_in_accuracy_m, check_in_distance_m, within_site, late_minutes, note)
      values ($1, $2, $3, now(), $4, $5, $6, $7, $8, $9, $10, $11) returning id, check_in_at, within_site, late_minutes, check_in_distance_m`,
      [actor.personId, d!.day, d!.shift!.id, b.photoFileId ?? null, b.lat ?? null, b.lng ?? null, b.accuracy != null ? Math.round(b.accuracy) : null,
        distance, within, late > 0 && late < 12 * 60 ? late : 0, b.note]);
    await audit('attendance.check_in', 'attendance', a!.id, `${actor.name} checked in for the ${d!.shift!.name} shift${within === false ? ' (away from the site)' : ''}`,
      { distance, late: a!.late_minutes });
    return a;
  }));

  app.post('/api/attendance/check-out', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object(coords).parse(req.body ?? {});
    const a = await one(tx, `select id from app.attendance where person_id = $1 and check_out_at is null and check_in_at > now() - interval '20 hours'
      order by check_in_at desc limit 1`, [actor.personId]) ?? fail(409, 'You have not checked in.', 'not_in');
    await tx.query(`update app.attendance set check_out_at = now(), check_out_lat = $2, check_out_lng = $3 where id = $1`, [a!.id, b.lat ?? null, b.lng ?? null]);
    await audit('attendance.check_out', 'attendance', a!.id, `${actor.name} checked out`);
    return { ok: true };
  }));

  app.get('/api/workforce/today', async req => run.auth(req, async ({ tx, actor }) => {
    actor.require('workforce.manage');
    const handovers = await many(tx, `select h.id, h.day::text as day, h.team, h.body, h.issues, h.written_at, h.acknowledged_at, h.signed_off_at,
        s.name as shift, w.full_name as written_by, a.full_name as acknowledged_by
      from app.shift_handovers h join app.shifts s on s.tenant_id = h.tenant_id and s.id = h.shift_id
      join app.people w on w.tenant_id = h.tenant_id and w.id = h.written_by
      left join app.people a on a.tenant_id = h.tenant_id and a.id = h.acknowledged_by
      where h.signed_off_at is null or h.written_at > now() - interval '24 hours' order by h.written_at desc limit 20`);
    return { roster: await rosterToday(tx), patrols: await patrolsToday(tx, actor, false), handovers };
  }));

  // ---------------------------------------------------------------- roster changes
  app.get('/api/roster', async req => run.auth(req, async ({ tx, actor }) => {
    actor.require('workforce.manage');
    const q = z.object({ from: date, days: z.coerce.number().int().min(1).max(31).default(7) }).parse(req.query);
    const shifts = await many(tx, `select ${SHIFT_COLS()} from app.shifts s where s.archived_at is null order by s.starts_at`);
    const people = await standingShifts(tx);
    const changes = await many(tx, `select r.id, r.person_id, r.day::text as day, r.shift_id, r.reason from app.roster_entries r
      where r.day between $1::date and $1::date + ($2 - 1)`, [q.from, q.days]);
    return { shifts, people: people.map(p => ({ personId: p.person_id, name: p.full_name, role: p.role, shiftId: p.id, shift: p.name })), changes };
  }));
  app.put('/api/roster', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('workforce.manage');
    const b = z.object({ personId: uuid, day: date, shiftId: uuid.nullable(), reason: z.string().trim().max(200).default('') }).parse(req.body);
    const p = await one(tx, `select full_name from app.people where id = $1 and archived_at is null`, [b.personId]) ?? notFound('That person');
    if (b.shiftId && !await one(tx, `select 1 from app.shifts where id = $1 and archived_at is null`, [b.shiftId])) notFound('That shift');
    if (!b.shiftId && !b.reason) fail(400, 'Give the reason for the day off (for example, leave).', 'invalid');
    await tx.query(`insert into app.roster_entries (person_id, day, shift_id, reason, created_by) values ($1, $2, $3, $4, $5)
      on conflict (tenant_id, person_id, day) do update set shift_id = excluded.shift_id, reason = excluded.reason, created_by = excluded.created_by, created_at = now()`,
      [b.personId, b.day, b.shiftId, b.reason, actor.personId]);
    await audit('roster.changed', 'person', b.personId, `${p.full_name}: ${b.shiftId ? 'shift changed' : 'day off'} on ${b.day}`, { shiftId: b.shiftId, reason: b.reason });
    return { ok: true };
  }));
  app.post('/api/roster/:id/remove', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('workforce.manage');
    const r = await one(tx, `delete from app.roster_entries where id = $1 returning person_id, day::text as day`, [idParam.parse(req.params).id]) ?? notFound('That roster change');
    await audit('roster.restored', 'person', r!.person_id, `Standing shift restored on ${r!.day}`);
    return { ok: true };
  }));

  // ---------------------------------------------------------------- checkpoints and patrols
  app.get('/api/checkpoints', async req => run.auth(req, async ({ tx, actor }) => {
    if (!actor.canAnywhere('operations.manage') && !actor.canAnywhere('workforce.manage')) forbidden();
    return many(tx, `select c.id, c.name, c.token, c.nfc_uid, n.name as place from app.checkpoints c
      join app.property_nodes n on n.tenant_id = c.tenant_id and n.id = c.node_id where c.archived_at is null order by c.name`);
  }));
  app.post('/api/checkpoints', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ nodeId: uuid, name: z.string().trim().min(2).max(80), nfcUid: z.string().trim().regex(/^[0-9A-Fa-f:]{8,40}$/).nullable().optional() }).parse(req.body);
    const node = await nodeRef(tx, b.nodeId);
    if (!manages(actor, node)) forbidden();
    const c = await one(tx, `insert into app.checkpoints (node_id, name, token, nfc_uid) values ($1, $2, $3, $4) returning id, token`,
      [b.nodeId, b.name, randomBytes(15).toString('base64url'), b.nfcUid ?? null]);
    await audit('checkpoint.created', 'checkpoint', c!.id, `Checkpoint ${b.name} added`);
    return c;
  }));
  app.put('/api/routines/:id/checkpoints', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const { id } = idParam.parse(req.params);
    const r = await one(tx, `select r.id, r.title, n.ancestor_ids, r.node_id from app.routines r join app.property_nodes n on n.tenant_id = r.tenant_id and n.id = r.node_id
      where r.id = $1`, [id]) ?? notFound('That routine');
    if (!manages(actor, { id: r.node_id, ancestor_ids: r.ancestor_ids })) forbidden();
    const b = z.object({ checkpointIds: z.array(uuid).max(40) }).parse(req.body);
    const found = await many(tx, `select id from app.checkpoints where id = any ($1) and archived_at is null`, [b.checkpointIds]);
    if (found.length !== new Set(b.checkpointIds).size) fail(400, 'Choose checkpoints of this site.', 'invalid');
    await tx.query(`update app.routines set checkpoint_ids = $2 where id = $1`, [id, b.checkpointIds]);
    await audit('routine.checkpoints', 'routine', id, `${r.title}: ${b.checkpointIds.length} checkpoints`);
    return { ok: true };
  }));

  app.get('/api/patrols/today', async req => run.auth(req, async ({ tx, actor }) =>
    patrolsToday(tx, actor, !actor.canAnywhere('workforce.manage'))));

  // A scan of a checkpoint's QR code (its token), NFC tag or printed code. The scan is counted towards a
  // round of today's that includes the checkpoint and is given to the person (or any, for a supervisor).
  // When every checkpoint of the round has been scanned, the round is recorded as done.
  app.post('/api/patrols/scan', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/).optional(), nfcUid: z.string().regex(/^[0-9A-Fa-f:]{8,40}$/).optional(),
      ...coords }).refine(x => x.token || x.nfcUid, 'scan a checkpoint').parse(req.body);
    if (!actor.canAnywhere('operations.update') && !actor.canAnywhere('workforce.manage')) forbidden();
    const cp = (b.token ? await one(tx, `select * from app.checkpoints where token = $1 and archived_at is null`, [b.token])
      : await one(tx, `select * from app.checkpoints where lower(nfc_uid) = lower($1) and archived_at is null`, [b.nfcUid])) ?? notFound('That checkpoint');
    const c = await siteClock(tx);
    const rounds = (await patrolsToday(tx, actor, !actor.canAnywhere('workforce.manage'))).filter(r => r.checkpoints.some(p => p.id === cp.id));
    // The round whose window is open now, else the first not yet complete.
    const nowMin = c.localMin;
    const inWindow = (r: any) => !r.start || (toMin(r.start) - 30 <= nowMin && nowMin <= toMin(r.end ?? '23:59') + 30);
    const round = rounds.find(r => inWindow(r) && r.checkpoints.some(p => !p.scannedAt)) ?? rounds.find(r => r.checkpoints.some(p => !p.scannedAt)) ?? rounds[0] ?? null;
    await tx.query(`insert into app.patrol_scans (checkpoint_id, routine_id, day, person_id, method, lat, lng) values ($1, $2, $3, $4, $5, $6, $7)`,
      [cp.id, round?.id ?? null, c.today, actor.personId, b.nfcUid ? 'nfc' : 'qr', b.lat ?? null, b.lng ?? null]);
    let completed = false;
    if (round) {
      const scanned = new Set([...round.checkpoints.filter(p => p.scannedAt).map(p => p.id), cp.id]);
      if (round.checkpoints.every(p => scanned.has(p.id))
        && !await one(tx, `select 1 from app.routine_checks where routine_id = $1 and occurrence_on = $2`, [round.id, c.today])) {
        const versions = (await many(tx, `select * from app.routine_schedules where routine_id = $1`, [round.id])).map(normalise);
        const v = versionOn(versions, c.today);
        const minute = `${String(Math.floor(nowMin / 60)).padStart(2, '0')}:${String(nowMin % 60).padStart(2, '0')}`;
        await tx.query(`insert into app.routine_checks (routine_id, occurrence_on, status, performed_at, note, late, recorded_by)
          values ($1, $2, 'done', now(), $3, $4, $5)`, [round.id, c.today, `All ${round.checkpoints.length} checkpoints scanned`,
          v ? isLate(v, c.today, { day: c.today, minute }) : false, actor.personId]);
        completed = true;
      }
    }
    await audit('patrol.scan', 'checkpoint', cp.id, `${cp.name} scanned${round ? ` (${round.title})` : ''}${completed ? '; round complete' : ''}`);
    const progress = round ? round.checkpoints.map(p => p.id === cp.id ? { ...p, scannedAt: p.scannedAt ?? new Date().toISOString() } : p) : [];
    return { checkpoint: cp.name, round: round ? { id: round.id, title: round.title } : null, completed,
      scanned: progress.filter(p => p.scannedAt).length, total: progress.length, next: progress.find(p => !p.scannedAt)?.name ?? null };
  }));

  // ---------------------------------------------------------------- shift handovers
  app.get('/api/shift-handovers', async req => run.auth(req, async ({ tx, actor }) => {
    const d = await myDuty(tx, actor);
    if (!d && !actor.canAnywhere('workforce.manage')) forbidden();
    const team = d?.team ?? null;
    // The last handover to this team (to acknowledge) and the person's own for this shift.
    const rows = await many(tx, `select h.id, h.day::text as day, h.team, h.body, h.issues, h.written_at, h.acknowledged_at, h.signed_off_at, h.sign_off_note,
        h.written_by = $1 as mine, s.name as shift, w.full_name as written_by, a.full_name as acknowledged_by, so.full_name as signed_off_by
      from app.shift_handovers h join app.shifts s on s.tenant_id = h.tenant_id and s.id = h.shift_id
      join app.people w on w.tenant_id = h.tenant_id and w.id = h.written_by
      left join app.people a on a.tenant_id = h.tenant_id and a.id = h.acknowledged_by
      left join app.people so on so.tenant_id = h.tenant_id and so.id = h.signed_off_by
      where ($2::text is null or h.team = $2) and h.written_at > now() - interval '7 days' order by h.written_at desc limit 20`,
      [actor.personId, actor.canAnywhere('workforce.manage') && !d?.onShift ? null : team]);
    const current = d?.onShift ? rows.find(r => r.mine && r.day === d.day && r.shift === d.shift!.name) ?? null : null;
    return { duty: d, current, handovers: rows };
  }));

  app.post('/api/shift-handovers', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ body: z.string().trim().min(3, 'Write what the next shift needs to know').max(4000), issues: z.string().trim().max(2000).default('') }).parse(req.body);
    const d = await myDuty(tx, actor);
    if (!d?.onShift || !d.shift) fail(409, 'Write the handover during your shift.', 'off_shift');
    const existing = await one(tx, `select id, written_by, signed_off_at from app.shift_handovers where shift_id = $1 and day = $2 and team = $3`,
      [d!.shift!.id, d!.day, d!.team]);
    if (existing && existing.signed_off_at) fail(409, 'This shift\'s handover has been signed off.', 'signed_off');
    if (existing && existing.written_by !== actor.personId) fail(409, 'Someone else has written this shift\'s handover; add to it with them.', 'taken');
    const h = existing
      ? await one(tx, `update app.shift_handovers set body = $2, issues = $3, written_at = now() where id = $1 returning id`, [existing.id, b.body, b.issues])
      : await one(tx, `insert into app.shift_handovers (shift_id, day, team, written_by, body, issues) values ($1, $2, $3, $4, $5, $6) returning id`,
        [d!.shift!.id, d!.day, d!.team, actor.personId, b.body, b.issues]);
    await audit('handover.written', 'shift_handover', h!.id, `${d!.shift!.name} shift handover written (${d!.team})`);
    return h;
  }));

  app.post('/api/shift-handovers/:id/acknowledge', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const h = await one(tx, `select * from app.shift_handovers where id = $1`, [idParam.parse(req.params).id]) ?? notFound('That handover');
    const d = await myDuty(tx, actor);
    if (!d?.onShift || d.team !== h.team) forbidden();
    if (h.written_by === actor.personId) fail(409, 'The next shift acknowledges a handover, not the person who wrote it.', 'own');
    if (h.acknowledged_at) fail(409, 'This handover has already been acknowledged.', 'done');
    await tx.query(`update app.shift_handovers set acknowledged_by = $2, acknowledged_at = now() where id = $1`, [h.id, actor.personId]);
    await audit('handover.acknowledged', 'shift_handover', h.id, `${actor.name} took over the shift`);
    return { ok: true };
  }));

  app.post('/api/shift-handovers/:id/sign-off', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('workforce.manage');
    const h = await one(tx, `select * from app.shift_handovers where id = $1`, [idParam.parse(req.params).id]) ?? notFound('That handover');
    if (h.signed_off_at) fail(409, 'This handover has already been signed off.', 'done');
    const b = z.object({ note: z.string().trim().max(1000).default('') }).parse(req.body ?? {});
    await tx.query(`update app.shift_handovers set signed_off_by = $2, signed_off_at = now(), sign_off_note = $3 where id = $1`, [h.id, actor.personId, b.note]);
    await audit('handover.signed_off', 'shift_handover', h.id, `${actor.name} signed off the handover`);
    return { ok: true };
  }));

  // The site's location for check-in, set by whoever manages the workforce.
  app.put('/api/site/location', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('workforce.manage');
    const b = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), radius: z.coerce.number().int().min(50).max(5000).default(300) }).parse(req.body);
    await tx.query(`update app.tenants set site_lat = $1, site_lng = $2, site_radius_m = $3`, [b.lat, b.lng, b.radius]);
    await audit('site.location', 'tenant', null, `Site location for check-in set (${b.radius} m)`);
    return { ok: true };
  }));
}

