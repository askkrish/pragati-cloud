// Phase 4: the site's monthly scorecard (each target read from the records, a module the site does not
// use never marked down), who sees it, the client's monthly report on both sides with its service
// credit, the operator's portfolio by month with what needs attention, and the AGM pack.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { addDays, localNow, zonedInstant } from '../server/src/services/schedule.ts';
import { buildCommunity, startHarness, type Harness } from './helpers.ts';

let h: Harness;
let A: Awaited<ReturnType<typeof buildCommunity>>;
let roles: any[];
let owner: ReturnType<Harness['client']>, manager: ReturnType<Harness['client']>, committee: ReturnType<Harness['client']>;
let op: ReturnType<Harness['client']>, other: ReturnType<Harness['client']>;
const TZ = 'Asia/Kolkata';
const today = localNow(TZ).day;
const thisMonth = today.slice(0, 8) + '01';
const lastMonth = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
const N = Number(addDays(thisMonth, -1).slice(8, 10));          // days in last month
const day = (n: number) => addDays(lastMonth, n - 1);
const ok = (r: { status: number; body: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const pct = (a: number, b: number) => Math.round(a / b * 1000) / 10;

async function opClient(host: string, phone: string) {
  const start = ok(await h.client(host).post('/api/auth/otp/start', { phone }));
  const v = await h.client(host).post('/api/auth/otp/verify', { challengeId: start.challengeId, code: start.devCode });
  return h.client(host, /pragati_session=([^;]+)/.exec(String(v.raw.headers['set-cookie']))![1]);
}

before(async () => {
  h = await startHarness();
  A = await buildCommunity(h, 'scorecard');
  roles = ok(await A.admin.get('/api/roles'));
  const role = (key: string) => roles.find(r => r.key === key).id;
  const sql = (q: string, p: unknown[] = []) => h.asOwner(A.id, q, p);

  // People: a resident, the operator's site manager, a committee member, a guard on the day shift.
  const res = await A.person('Rani Resident', '+919555500001');
  await sql(`insert into app.ownerships (unit_id, person_id, share_pct) values ($1, $2, 100)`, [A.unitA.id, res.id]);
  ok(await A.admin.post('/api/members', { personId: res.id, roleId: role('owner') }));
  owner = h.client(A.host, await h.sessionFor(A.id, '+919555500001'));
  const sm = await A.person('Sita Manager', '+919555500002');
  ok(await A.admin.post('/api/members', { personId: sm.id, roleId: role('site_manager') }));
  manager = h.client(A.host, await h.sessionFor(A.id, '+919555500002'));
  const cm = await A.person('Chitra Committee', '+919555500003');
  ok(await A.admin.post('/api/members', { personId: cm.id, roleId: role('committee_member') }));
  committee = h.client(A.host, await h.sessionFor(A.id, '+919555500003'));
  const guard = await A.person('Guru Guard', '+919555500004');
  ok(await A.admin.post('/api/members', { personId: guard.id, roleId: role('guard') }));
  const shift = ok(await A.admin.post('/api/shifts', { name: 'Day', startsAt: '06:00', endsAt: '18:00' }));
  await sql(`update app.memberships set shift_id = $1 where person_id = $2`, [shift.id, guard.id]);

  // Last month's jobs: ten requests, all answered in 30 minutes; eight fixed in two hours, two after three days.
  for (let i = 0; i < 10; i++) {
    const created = zonedInstant(day(5), `${String(9 + (i % 8)).padStart(2, '0')}:00`, TZ);
    const done = new Date(created.getTime() + (i < 8 ? 2 * 60 : 3 * 24 * 60) * 60_000);
    await sql(`insert into app.work_orders (ref, kind, title, category, priority, status, node_id, unit_id, raised_by, created_at, started_at, completed_at, closed_at)
      values ($1, 'request', 'Tap leaking in the kitchen', 'plumbing', 'normal', 'closed', $2, $3, $4, $5, $6, $7, $7)`,
      [`WO-T${i}`, A.blockA.id, A.unitA.id, res.id, created, new Date(created.getTime() + 30 * 60_000), done]);
  }
  // Two daily routines: lobby cleaning (missed on days 3 and 4) and a night patrol over two checkpoints
  // (every round checked, but on days 7 and 8 only the first checkpoint was scanned).
  const cp = [];
  for (const [name, token] of [['North gate', 'NORTHGATE0000001'], ['Pump room', 'PUMPROOM00000001']])
    cp.push((await sql(`insert into app.checkpoints (node_id, name, token) values ($1, $2, $3) returning id`, [A.root.id, name, token]))[0].id);
  const routine = async (title: string, category: string, start: string, end: string, checkpoints: string[]) => {
    const r = (await sql(`insert into app.routines (ref, title, category, node_id, assignee_person_id, created_by, checkpoint_ids)
      values ($1, $2, $3, $4, $5, $5, $6) returning id`, [`RT-${category}`, title, category, A.root.id, guard.id, checkpoints]))[0].id;
    await sql(`insert into app.routine_schedules (routine_id, effective_from, frequency, starts_on, start_time, end_time, created_by)
      values ($1, $2, 'daily', $2, $3, $4, $5)`, [r, lastMonth, start, end, guard.id]);
    return r;
  };
  const lobby = await routine('Lobby cleaning', 'housekeeping', '09:00', '10:00', []);
  const patrol = await routine('Night patrol', 'security', '22:00', '23:00', cp);
  for (let n = 1; n <= N; n++) {
    if (n !== 3 && n !== 4) await sql(`insert into app.routine_checks (routine_id, occurrence_on, status, performed_at, recorded_by) values ($1, $2, 'done', $3, $4)`,
      [lobby, day(n), zonedInstant(day(n), '09:30', TZ), guard.id]);
    await sql(`insert into app.routine_checks (routine_id, occurrence_on, status, performed_at, recorded_by) values ($1, $2, 'done', $3, $4)`,
      [patrol, day(n), zonedInstant(day(n), '22:30', TZ), guard.id]);
    for (const [k, c] of cp.entries()) if (k === 0 || (n !== 7 && n !== 8))
      await sql(`insert into app.patrol_scans (checkpoint_id, routine_id, day, person_id, scanned_at, method) values ($1, $2, $3, $4, $5, 'qr')`,
        [c, patrol, day(n), guard.id, zonedInstant(day(n), `22:${10 + k * 10}`, TZ)]);
  }
  // Attendance: day 10 off on the roster, absent on day 12, twenty minutes late on day 15.
  await sql(`insert into app.roster_entries (person_id, day, shift_id, reason, created_by) values ($1, $2, null, 'Leave', $1)`, [guard.id, day(10)]);
  for (let n = 1; n <= N; n++) {
    if (n === 10 || n === 12) continue;
    await sql(`insert into app.attendance (person_id, day, shift_id, check_in_at, within_site, late_minutes) values ($1, $2, $3, $4, true, $5)`,
      [guard.id, day(n), shift.id, zonedInstant(day(n), n === 15 ? '06:20' : '05:50', TZ), n === 15 ? 20 : 0]);
  }
  // The gate: three visitors let in from the app after two minutes, one on the intercom, one on a pass, one turned away.
  const visits: [string | null, string][] = [['app', 'left'], ['app', 'left'], ['app', 'left'], ['guard', 'left'], ['pass', 'left'], [null, 'turned_away']];
  for (const [i, [via, status]] of visits.entries()) {
    const at = zonedInstant(day(6), `1${i}:00`, TZ);
    const decided = new Date(at.getTime() + 2 * 60_000);
    await sql(`insert into app.gate_entries (ref, unit_id, kind, visitor_name, status, approved_via, decided_by, decided_at, logged_by, requested_at, entered_at, left_at)
      values ($1, $2, 'delivery', 'Courier', $3, $4, $5, $6, $7, $8, $9, $10)`,
      [`GT-T${i}`, A.unitA.id, status, via, res.id, decided, guard.id, at, status === 'left' ? decided : null, status === 'left' ? new Date(decided.getTime() + 600_000) : null]);
  }

  // The operator: an integrated contract over the site, ₹1,00,000 a month, 1% a point, capped at 10%.
  const q = async (s: string, p: unknown[]) => (await h.platform.query(s, p)).rows[0];
  const opId = (await q(`select platform.create_operator('ops-s', 'Ops S Services', 'Ops S Services Private Limited', true) as id`, [])).id;
  const client = (await q(`select platform.add_client($1, 'Scorecard Owners Association', 'association') as id`, [opId])).id;
  const contract = (await q(`select platform.create_contract($1, $2, 'S-IFM-01', 'Integrated facility management', array['management','security','housekeeping'],
    current_date - 200, current_date + 100, array[$3::uuid]) as id`, [opId, client, A.id])).id;
  await q(`select platform.set_contract_terms($1, $2, $3, 10000000, 18, 1, 10, 'OPS')`, [opId, contract, A.id]);
  await q(`select platform.add_operator_staff($1, 'Padma Portfolio', '+919555500100', 'portfolio_head') as id`, [opId]);
  op = await opClient('ops-s.test.local', '9555500100');
  // Another operator, with no contract here.
  const otherId = (await q(`select platform.create_operator('ops-t', 'Ops T Services', 'Ops T Services Private Limited', true) as id`, [])).id;
  await q(`select platform.add_operator_staff($1, 'Tara Portfolio', '+919555500200', 'portfolio_head') as id`, [otherId]);
  other = await opClient('ops-t.test.local', '9555500200');
});
after(() => h.close());

const month = lastMonth.slice(0, 7);

describe('the site\'s scorecard', () => {
  test('each target is read from last month\'s records', async () => {
    const s = ok(await committee.get(`/api/scorecard?month=${month}`));
    const c = s.card;
    assert.equal(s.partial, false);
    assert.equal(c.responsePct, 100, 'every request answered in 30 minutes');
    assert.equal(c.fixPct, 80, 'two of ten fixed after three days');
    assert.equal(c.fixDue, 10);
    assert.equal(c.plannedDue, 2 * N);
    assert.equal(c.plannedPct, pct(2 * N - 2, 2 * N), 'the lobby was missed twice');
    assert.equal(c.patrolDue, N);
    assert.equal(c.patrolPct, pct(N - 2, N), 'two rounds left a checkpoint unscanned');
    assert.equal(c.shiftsDue, N - 1, 'the day on leave is not due');
    assert.equal(c.attendancePct, pct(N - 2, N - 1));
    assert.equal(c.onTimePct, pct(N - 3, N - 2));
    assert.deepEqual([c.gate.visits, c.gate.turnedAway, c.gate.inApp, c.gate.byGuard, c.gate.byPass], [5, 1, 3, 1, 1]);
    assert.equal(c.gate.answeredInAppPct, 75);
    assert.equal(c.gate.answerMinutes, 2);
    const met = Object.fromEntries(s.measures.map((m: any) => [m.key, m.met]));
    assert.deepEqual(met, { response: true, fix: false, planned: true, patrols: false, attendance: false });
    assert.deepEqual(s.summary, { met: 2, measured: 5 });
    assert.equal(s.shortfalls.lateJobsCount, 2);
    const lobby = s.shortfalls.checks.find((x: any) => x.title === 'Lobby cleaning');
    assert.equal(lobby.missed, 2);
    assert.equal(s.byCategory.find((x: any) => x.category === 'plumbing').fixPct, 80);
    assert.equal(s.trend[0].month, month, 'months before the site started are left out');
    assert.ok(s.months.includes(month));
  });

  test('a module the site does not use is not marked down', async () => {
    const before = ok(await committee.get(`/api/scorecard?month=${addDays(lastMonth, -1).slice(0, 7)}`));
    assert.equal(before.card.attendancePct, null);
    assert.equal(before.card.patrolPct, null);
    assert.deepEqual(before.summary, { met: 0, measured: 0 });
  });

  test('the committee and those who run the site see it; residents do not; money only for those who see the books', async () => {
    assert.equal((await owner.get('/api/scorecard')).status, 403);
    assert.equal((await owner.get('/api/reports/monthly')).status, 403);
    const m = ok(await manager.get(`/api/scorecard?month=${month}`));
    assert.equal(m.card.money, null, 'the operator\'s site manager does not see the site\'s collections');
    const c = ok(await committee.get(`/api/scorecard?month=${month}`));
    assert.ok(c.card.money, 'the committee sees the collections');
    const next = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 7);
    assert.equal((await committee.get(`/api/scorecard?month=${next}`)).status, 400, 'not a month still to come');
  });
});

describe('the client\'s monthly report', () => {
  test('the committee sees the work under the contract and the service credit it earns', async () => {
    const r = ok(await committee.get(`/api/reports/monthly?month=${month}`));
    assert.equal(r.contract.ref, 'S-IFM-01');
    assert.equal(r.contract.wholeSite, true);
    assert.equal(r.card.fixPct, 80);
    // Requests fixed within time 80% against 95% is 15 points short; planned checks met: 15 × 1% = 15%, capped at 10%.
    assert.equal(r.credit.points, 15);
    assert.equal(r.credit.pctOfFee, 10);
    assert.equal(r.credit.paise, 1000000, '10% of ₹1,00,000');
    assert.equal(r.credit.appliesTo, thisMonth.slice(0, 7));
    const m = ok(await manager.get(`/api/reports/monthly?month=${month}`));
    assert.equal(m.credit, null, 'the fee and credit are for those who see the books');
  });

  test('the operator\'s office prints the same report; another operator cannot open the site', async () => {
    const r = ok(await op.get(`/api/operator/sites/${A.id}/report?month=${month}`));
    assert.equal(r.card.fixPct, 80);
    assert.equal(r.credit.pctOfFee, 10);
    assert.equal(r.card.money, null, 'the operator never sees the site\'s collections');
    const s = ok(await op.get(`/api/operator/sites/${A.id}/scorecard?month=${month}`));
    assert.equal(s.card.patrolPct, pct(N - 2, N));
    assert.equal((await other.get(`/api/operator/sites/${A.id}/scorecard`)).status, 404);
    assert.equal((await other.get(`/api/operator/sites/${A.id}/report`)).status, 404);
    assert.equal((await A.admin.get(`/api/operator/sites/${A.id}/report`)).status, 404, 'operator routes answer only at an operator\'s address');
  });

  test('the portfolio shows last month and this month for each site, and what needs attention', async () => {
    const p = ok(await op.get('/api/operator/portfolio'));
    const site = p.sites.find((s: any) => s.id === A.id);
    assert.equal(site.lastMonth.month, month);
    assert.equal(site.lastMonth.creditPct, 10);
    assert.equal(site.lastMonth.creditPaise, 1000000);
    assert.equal(site.lastMonth.met, 2);
    assert.equal(site.thisMonth.month, thisMonth.slice(0, 7));
    assert.ok(p.exceptions.some((e: any) => e.siteId === A.id && /short on requests fixed within time \(80%\)/.test(e.text)), JSON.stringify(p.exceptions));
    assert.ok(p.exceptions.some((e: any) => e.siteId === A.id && /invoice not raised/.test(e.text)));
  });
});

describe('the AGM pack', () => {
  test('the year\'s scorecard month by month, the contract, and a draft agenda and resolutions', async () => {
    const fy = Number(today.slice(5, 7)) >= 4 ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1;
    const p = ok(await committee.get(`/api/packs/annual?fy=${fy}`));
    const m = p.scorecard.months.find((x: any) => x.month === month);
    if (lastMonth >= `${fy}-04-01`) assert.equal(m.fixPct, 80);
    assert.equal(p.contract.ref, 'S-IFM-01');
    assert.ok(p.agm.agenda.some((a: string) => a.includes('S-IFM-01')), 'the contract is on the agenda');
    assert.ok(p.agm.agenda.some((a: string) => a.startsWith('To receive and adopt the audited accounts')));
    assert.equal(p.agm.resolutions.length, 4);
    assert.ok(p.agm.resolutions[0].text.startsWith('RESOLVED THAT the audited accounts'));
    assert.equal((await owner.get(`/api/packs/annual?fy=${fy}`)).status, 403);
  });
});
