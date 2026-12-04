// The gate and the workforce: passes and in-app approval by the home, the guard's view without
// residents' details, visitor details removed after 90 days; roster changes, check-in with location,
// patrol rounds completed by scanning, and shift handovers signed off by the supervisor.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { buildCommunity, startHarness, type Harness } from './helpers.ts';

let h: Harness;
let A: Awaited<ReturnType<typeof buildCommunity>>;
const ok = (r: { status: number; body: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
// "HH:MM" this many minutes from now in India, where test communities are.
const ist = (offsetMin: number) => {
  const d = new Date(Date.now() + (330 + offsetMin) * 60_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const istDay = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
const roleId = async (key: string) => (await A.admin.get('/api/roles')).body.find((r: any) => r.key === key).id;
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP////////////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AP//Z', 'base64');
async function upload(client: ReturnType<Harness['client']>, purpose: string) {
  const b = '----x';
  const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="selfie.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), JPEG, Buffer.from(`\r\n--${b}--\r\n`)]);
  return client.call('POST', `/api/files?purpose=${purpose}`, payload, { 'content-type': `multipart/form-data; boundary=${b}` });
}

let guard: ReturnType<Harness['client']>, guard2: ReturnType<Harness['client']>, owner: ReturnType<Harness['client']>, neighbour: ReturnType<Harness['client']>;
let supervisor: ReturnType<Harness['client']>;
let guardId: string, guard2Id: string, nowShift: string, laterShift: string;

before(async () => {
  h = await startHarness();
  A = await buildCommunity(h, 'alpha');
  nowShift = ok(await A.admin.post('/api/shifts', { name: 'Now', startsAt: ist(-120), endsAt: ist(240), graceMinutes: 0 })).id;
  laterShift = ok(await A.admin.post('/api/shifts', { name: 'Later', startsAt: ist(400), endsAt: ist(600), graceMinutes: 0 })).id;
  const g = await A.person('Murugan Guard', '+919222200001');
  const g2 = await A.person('Selvam Guard', '+919222200002');
  guardId = g.id; guard2Id = g2.id;
  ok(await A.admin.post('/api/members', { personId: g.id, roleId: await roleId('guard'), shiftId: nowShift }));
  ok(await A.admin.post('/api/members', { personId: g2.id, roleId: await roleId('guard'), shiftId: nowShift }));
  guard = h.client(A.host, await h.sessionFor(A.id, '+919222200001'));
  guard2 = h.client(A.host, await h.sessionFor(A.id, '+919222200002'));
  const sup = await A.person('Karthik Supervisor', '+919222200003');
  ok(await A.admin.post('/api/members', { personId: sup.id, roleId: await roleId('supervisor') }));
  supervisor = h.client(A.host, await h.sessionFor(A.id, '+919222200003'));
  // An owner in A-101 and a neighbour in B-101.
  const o = await A.person('Lakshmi Owner', '+919222200010');
  await h.asOwner(A.id, `insert into app.ownerships (unit_id, person_id, share_pct) values ($1, $2, 100)`, [A.unitA.id, o.id]);
  ok(await A.admin.post('/api/members', { personId: o.id, roleId: await roleId('owner') }));
  owner = h.client(A.host, await h.sessionFor(A.id, '+919222200010'));
  const n = await A.person('Neighbour Owner', '+919222200011');
  await h.asOwner(A.id, `insert into app.ownerships (unit_id, person_id, share_pct) values ($1, $2, 100)`, [A.unitB.id, n.id]);
  ok(await A.admin.post('/api/members', { personId: n.id, roleId: await roleId('owner') }));
  neighbour = h.client(A.host, await h.sessionFor(A.id, '+919222200011'));
});
after(() => h.close());

describe('the gate', () => {
  test('a guest with a pass is let in with its code, once', async () => {
    const from = new Date(Date.now() - 30 * 60_000).toISOString(), until = new Date(Date.now() + 4 * 3_600_000).toISOString();
    const pass = ok(await owner.post('/api/gate/passes', { unitId: A.unitA.id, kind: 'guest', visitorName: 'Priya Guest', validFrom: from, validUntil: until }));
    assert.match(pass.code, /^\d{6}$/);
    // The guard sees the guest expected, for A-101, without the owner's name.
    const board = ok(await guard.get('/api/gate'));
    const exp = board.expected.find((p: any) => p.visitor_name === 'Priya Guest');
    assert.match(exp.unit, /^A-101/);
    assert.ok(!JSON.stringify(board).includes('Lakshmi'), 'the guard does not see who lives there');
    const e = ok(await guard.post('/api/gate/entries', { kind: 'guest', code: pass.code }));
    assert.equal(e.status, 'inside');
    assert.equal(e.approved_via, 'pass');
    assert.equal((await guard.post('/api/gate/entries', { kind: 'guest', code: pass.code })).status, 409);
    ok(await guard.post(`/api/gate/entries/${e.id}/leave`, {}));
    // A neighbour cannot make a pass for someone else's home.
    assert.equal((await neighbour.post('/api/gate/passes', { unitId: A.unitA.id, kind: 'guest', visitorName: 'X', validFrom: from, validUntil: until })).status, 403);
  });

  test('a delivery waits for the home\'s answer in the app; only that home can answer', async () => {
    const e = ok(await guard.post('/api/gate/entries', { kind: 'delivery', unitId: A.unitA.id, company: 'QuickMart', visitorName: 'Ravi' }));
    assert.equal(e.status, 'waiting');
    assert.equal((await guard.post(`/api/gate/entries/${e.id}/enter`, {})).status, 409, 'not allowed in yet');
    const mine = ok(await owner.get('/api/gate/mine'));
    assert.equal(mine.waiting[0].id, e.id);
    assert.equal(ok(await neighbour.get('/api/gate/mine')).waiting.length, 0);
    assert.equal((await neighbour.post(`/api/gate/entries/${e.id}/decide`, { decision: 'allow' })).status, 404);
    // Also on the owner's home screen.
    assert.equal(ok(await owner.get('/api/now')).visitors.waiting.length, 1);
    ok(await owner.post(`/api/gate/entries/${e.id}/decide`, { decision: 'allow' }));
    const inside = ok(await guard.post(`/api/gate/entries/${e.id}/enter`, {}));
    assert.equal(inside.status, 'inside');
    assert.equal(inside.approved_via, 'app');
    // A guard recording an answer given on the intercom must say so.
    const e2 = ok(await guard.post('/api/gate/entries', { kind: 'guest', unitId: A.unitB.id, visitorName: 'Walk-in' }));
    assert.equal((await guard.post(`/api/gate/entries/${e2.id}/decide`, { decision: 'deny' })).status, 400);
    ok(await guard.post(`/api/gate/entries/${e2.id}/decide`, { decision: 'deny', note: 'Owner said no on the intercom' }));
    ok(await guard.post(`/api/gate/entries/${e2.id}/turn-away`, {}));
  });

  test('residents and guards each see only their part; visitors\' details go after 90 days', async () => {
    assert.equal((await owner.get('/api/gate')).status, 403);
    assert.equal((await owner.get('/api/gate/units')).status, 403);
    const units = ok(await guard.get('/api/gate/units?q=A-'));
    assert.deepEqual(Object.keys(units[0]).sort(), ['id', 'label']);
    await h.asOwner(A.id, `update app.gate_entries set requested_at = now() - interval '100 days' where company = 'QuickMart'`);
    const [n] = await h.asApp(A.id, `select app.purge_gate_details(90) as n`);
    assert.equal(n.n, 1);
    const [row] = await h.asApp(A.id, `select visitor_name, company, details_purged_at from app.gate_entries where company = 'QuickMart'`);
    assert.equal(row.visitor_name, null);
    assert.ok(row.details_purged_at);
  });
});

describe('the workforce', () => {
  test('a day off puts a guard off duty; an extra shift puts someone on', async () => {
    assert.equal(ok(await guard2.get('/api/me')).home, 'gate');
    ok(await supervisor.put('/api/roster', { personId: guard2Id, day: istDay(), shiftId: null, reason: 'Leave' }));
    const me = ok(await guard2.get('/api/me'));
    assert.equal(me.home, 'off_duty');
    const roster = ok(await supervisor.get('/api/workforce/today')).roster.people;
    assert.equal(roster.find((p: any) => p.name === 'Selvam Guard').state, 'leave');
    // Back on the standing shift.
    const change = ok(await supervisor.get(`/api/roster?from=${istDay()}`)).changes[0];
    ok(await supervisor.post(`/api/roster/${change.id}/remove`, {}));
    assert.equal(ok(await guard2.get('/api/me')).home, 'gate');
    // A guard on a later shift works today's open shift when the supervisor adds it.
    const g3 = await A.person('Later Guard', '+919222200004');
    ok(await A.admin.post('/api/members', { personId: g3.id, roleId: await roleId('guard'), shiftId: laterShift }));
    const later = h.client(A.host, await h.sessionFor(A.id, '+919222200004'));
    assert.equal(ok(await later.get('/api/me')).home, 'off_duty');
    ok(await supervisor.put('/api/roster', { personId: g3.id, day: istDay(), shiftId: nowShift, reason: 'Covering for Selvam' }));
    assert.equal(ok(await later.get('/api/me')).home, 'gate');
    // Only someone who manages the workforce changes the roster.
    assert.equal((await guard.put('/api/roster', { personId: guardId, day: istDay(), shiftId: null, reason: 'x' })).status, 403);
  });

  test('check-in with a selfie and location, once per shift; the supervisor sees who is present', async () => {
    ok(await supervisor.put('/api/site/location', { lat: 13.0827, lng: 80.2707, radius: 300 }));
    const selfie = ok(await upload(guard, 'attendance'));
    assert.equal((await upload(owner, 'attendance')).status, 403, 'only shift staff take check-in selfies');
    const a = ok(await guard.post('/api/attendance/check-in', { photoFileId: selfie.id, lat: 13.0829, lng: 80.2709, accuracy: 15 }));
    assert.equal(a.within_site, true);
    assert.ok(a.check_in_distance_m < 50);
    assert.equal((await guard.post('/api/attendance/check-in', {})).status, 409);
    const far = ok(await guard2.post('/api/attendance/check-in', { lat: 13.10, lng: 80.30 }));
    assert.equal(far.within_site, false);
    const roster = ok(await supervisor.get('/api/workforce/today')).roster.people;
    assert.ok(['present', 'late'].includes(roster.find((p: any) => p.name === 'Murugan Guard').state));
    // The selfie is for the supervisor, not for other staff.
    assert.equal((await supervisor.get(`/api/files/${selfie.id}`)).status, 200);
    assert.equal((await guard2.get(`/api/files/${selfie.id}`)).status, 404);
    ok(await guard.post('/api/attendance/check-out', {}));
    assert.equal((await guard.post('/api/attendance/check-out', {})).status, 409);
  });

  test('scanning every checkpoint of a patrol round records the round', async () => {
    const cps = [];
    for (const name of ['Main gate', 'Basement ramp', 'Pump room']) cps.push(ok(await A.admin.post('/api/checkpoints', { nodeId: A.root.id, name })));
    const r = ok(await A.admin.post('/api/routines', { title: 'Perimeter patrol', category: 'security', nodeId: A.root.id, assigneeId: guardId,
      schedule: { frequency: 'daily', startsOn: istDay(-1), startTime: ist(-30) < ist(90) ? ist(-30) : '00:00', endTime: ist(-30) < ist(90) ? ist(90) : '23:59' } }));
    ok(await A.admin.put(`/api/routines/${r.id}/checkpoints`, { checkpointIds: cps.map(c => c.id) }));
    assert.equal((await guard.put(`/api/routines/${r.id}/checkpoints`, { checkpointIds: [] })).status, 403);
    const s1 = ok(await guard.post('/api/patrols/scan', { token: cps[0].token }));
    assert.equal(s1.round.title, 'Perimeter patrol');
    assert.deepEqual([s1.scanned, s1.total, s1.completed, s1.next], [1, 3, false, 'Basement ramp']);
    ok(await guard.post('/api/patrols/scan', { token: cps[1].token }));
    const s3 = ok(await guard.post('/api/patrols/scan', { token: cps[2].token }));
    assert.equal(s3.completed, true);
    const day = ok(await guard.get(`/api/ops/today`)).rows.find((x: any) => x.title === 'Perimeter patrol');
    assert.equal(day.status, 'done');
    assert.equal((await owner.post('/api/patrols/scan', { token: cps[0].token })).status, 403);
    assert.equal((await guard.post('/api/patrols/scan', { token: 'not-a-real-checkpoint-token' })).status, 404);
  });

  test('a shift handover is written, taken over by the next guard and signed off by the supervisor', async () => {
    const hv = ok(await guard.post('/api/shift-handovers', { body: 'Quiet night. Basement light near ramp flickering; job raised.', issues: 'Gate barrier slow' }));
    // Rewriting during the shift keeps one handover.
    ok(await guard.post('/api/shift-handovers', { body: 'Quiet night. Basement light near ramp flickering; job WO raised.', issues: 'Gate barrier slow' }));
    assert.equal((await guard.post(`/api/shift-handovers/${hv.id}/acknowledge`, {})).status, 409, 'not one\'s own');
    ok(await guard2.post(`/api/shift-handovers/${hv.id}/acknowledge`, {}));
    const team = ok(await supervisor.get('/api/now'));
    assert.equal(team.home, 'team');
    assert.equal(team.handovers[0].id, hv.id);
    assert.equal((await guard.post(`/api/shift-handovers/${hv.id}/sign-off`, {})).status, 403);
    ok(await supervisor.post(`/api/shift-handovers/${hv.id}/sign-off`, { note: 'Barrier vendor called' }));
    assert.equal((await guard.post('/api/shift-handovers', { body: 'Changed my mind' })).status, 409, 'signed off');
  });
});

describe('one job path', () => {
  test('a request carries its response and fix clocks and the times of each step', async () => {
    const w = ok(await owner.post('/api/work', { kind: 'request', unitId: A.unitA.id, title: 'Kitchen tap leaking', category: 'plumbing' }));
    const job = ok(await owner.get(`/api/work/${w.id}`));
    assert.ok(job.clocks.response.totalMinutes > 0 && job.clocks.fix.totalMinutes > job.clocks.response.totalMinutes);
    assert.equal(job.clocks.response.state, 'ok');
    assert.equal(job.respondedAt, null);
    assert.ok(job.createdAt);
  });
});

