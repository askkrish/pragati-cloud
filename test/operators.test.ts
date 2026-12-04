// Operators, contracts and mixed-use sites: an operator sees only the sites its live contracts cover;
// its people on a site lose access with the contract and work only in their shift; each role opens to
// its own home; offices and shops sit beside homes.
process.env.PRAGATI_DEMO_HOST = 'demo.test.local';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { onShift } from '../server/src/actor.ts';
import { categoriesFor } from '../server/src/services/sla.ts';
import { buildCommunity, startHarness, type Harness } from './helpers.ts';

let h: Harness;
let A: Awaited<ReturnType<typeof buildCommunity>>;
let B: Awaited<ReturnType<typeof buildCommunity>>;
let C: Awaited<ReturnType<typeof buildCommunity>>;
let opX: string, opY: string, contractXA: string, contractYB: string;

// "HH:MM" this many minutes from now in India, where test communities are.
const ist = (offsetMin: number) => {
  const d = new Date(Date.now() + (330 + offsetMin) * 60_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const roleId = async (c: typeof A, key: string) => (await c.admin.get('/api/roles')).body.find((r: any) => r.key === key).id;

before(async () => {
  h = await startHarness();
  A = await buildCommunity(h, 'alpha');
  B = await buildCommunity(h, 'beta');
  C = await buildCommunity(h, 'gamma');
  const q = async (sql: string, p: unknown[]) => (await h.platform.query(sql, p)).rows[0];
  opX = (await q(`select platform.create_operator('ops-x', 'Ops X Services', 'Ops X Services Private Limited', true) as id`, [])).id;
  opY = (await q(`select platform.create_operator('ops-y', 'Ops Y Facility', 'Ops Y Facility LLP') as id`, [])).id;
  const clientXA = (await q(`select platform.add_client($1, 'Alpha Owners Association', 'association') as id`, [opX])).id;
  const clientXC = (await q(`select platform.add_client($1, 'Gamma Landlord Limited', 'landlord') as id`, [opX])).id;
  const clientYB = (await q(`select platform.add_client($1, 'Beta Developers', 'developer') as id`, [opY])).id;
  contractXA = (await q(`select platform.create_contract($1, $2, 'X-ALPHA-01', 'Integrated facility management', array['security','housekeeping','technical','management'],
    current_date - 100, current_date + 60, array[$3::uuid]) as id`, [opX, clientXA, A.id])).id;
  await q(`select platform.create_contract($1, $2, 'X-GAMMA-01', 'Security only', array['security'], current_date - 400, current_date - 30, array[$3::uuid]) as id`,
    [opX, clientXC, C.id]);
  contractYB = (await q(`select platform.create_contract($1, $2, 'Y-BETA-01', 'Housekeeping', array['housekeeping'], current_date - 10, null, array[$3::uuid]) as id`,
    [opY, clientYB, B.id])).id;
  await q(`select platform.add_operator_staff($1, 'Priya Portfolio', '+919111100001', 'portfolio_head') as id`, [opX]);
});
after(() => h.close());

describe('operator data stays with the operator', () => {
  test('a site sees only the contracts, clients and operators that cover it', async () => {
    const seen = await h.asApp(A.id, `select c.ref, o.name as operator, cl.name as client from app.service_contracts c
      join app.operators o on o.id = c.operator_id join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id`);
    assert.deepEqual(seen, [{ ref: 'X-ALPHA-01', operator: 'Ops X Services', client: 'Alpha Owners Association' }]);
    assert.equal((await h.asApp(A.id, `select count(*)::int as n from app.operators`))[0].n, 1);
    assert.equal((await h.asApp(A.id, `select count(*)::int as n from app.contract_sites`))[0].n, 1);
    assert.equal((await h.asApp(A.id, `select count(*)::int as n from app.operator_staff`))[0].n, 0);
    const beta = await h.asApp(B.id, `select ref from app.service_contracts`);
    assert.deepEqual(beta.map(r => r.ref), ['Y-BETA-01']);
  });

  test('with nothing selected the application sees no operator data', async () => {
    for (const t of ['operators', 'operator_clients', 'service_contracts', 'contract_sites', 'operator_staff', 'organisations', 'shifts']) {
      const [r] = await h.asApp(null, `select count(*)::int as n from app.${t}`);
      assert.equal(r.n, 0, `app.${t} leaked rows`);
    }
  });

  test('an operator\'s office sees its own contracts and sites, never another operator\'s', async () => {
    const asOp = async (op: string, sql: string) => {
      const c = await h.pool.connect();
      try {
        await c.query('begin'); await c.query(`select set_config('app.operator_id', $1, true)`, [op]);
        const r = (await c.query(sql)).rows; await c.query('commit'); return r;
      } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
    };
    assert.deepEqual((await asOp(opX, `select ref from app.service_contracts order by ref`)).map(r => r.ref), ['X-ALPHA-01', 'X-GAMMA-01']);
    assert.deepEqual((await asOp(opX, `select slug from app.tenants order by slug`)).map(r => r.slug), ['alpha', 'gamma']);
    assert.deepEqual((await asOp(opY, `select slug from app.tenants`)).map(r => r.slug), ['beta']);
    assert.equal((await asOp(opY, `select count(*)::int as n from app.operator_staff`))[0].n, 0);
    // Site data stays fenced: an operator setting opens no site's own tables.
    assert.equal((await asOp(opX, `select count(*)::int as n from app.people`))[0].n, 0);
    await assert.rejects(asOp(opX, `insert into app.service_contracts (client_id, ref, title, starts_on) select id, 'SNEAK', 'x x x', current_date from app.operator_clients limit 1`),
      /permission denied/);
  });

  test('a site cannot take on another site\'s contract for its staff', async () => {
    const guard = await A.person('Gopal Guard', '+919111100101');
    assert.ok(guard.id, JSON.stringify(guard));
    const r = await A.admin.post('/api/members', { personId: guard.id, roleId: await roleId(A, 'guard'), contractId: contractYB });
    assert.equal(r.status, 404, JSON.stringify(r.body));
  });
});

describe('access by contract and shift', () => {
  test('shift windows, including past midnight and the grace period', () => {
    assert.equal(onShift(10 * 60, '06:00', '18:00', 0), true);
    assert.equal(onShift(19 * 60, '06:00', '18:00', 0), false);
    assert.equal(onShift(18 * 60 + 30, '06:00', '18:00', 60), true);
    assert.equal(onShift(2 * 60, '22:00', '06:00', 0), true);
    assert.equal(onShift(12 * 60, '22:00', '06:00', 0), false);
    assert.equal(onShift(21 * 60 + 15, '22:00', '06:00', 60), true);
    assert.equal(onShift(5, '00:30', '08:00', 60), true);
    assert.equal(onShift(12 * 60, '06:00', '18:00', 180) && onShift(23 * 60, '08:00', '20:00', 180), true);
  });

  test('a guard on shift opens the gate; off shift, nothing but their own home screen', async () => {
    const onNow = (await A.admin.post('/api/shifts', { name: 'Now shift', startsAt: ist(-120), endsAt: ist(120), graceMinutes: 0 })).body.id;
    const later = (await A.admin.post('/api/shifts', { name: 'Later shift', startsAt: ist(300), endsAt: ist(500), graceMinutes: 30 })).body.id;
    const guardRole = await roleId(A, 'guard');
    const g1 = await A.person('Murugan Guard', '+919111100102');
    const g2 = await A.person('Selvam Guard', '+919111100103');
    assert.equal((await A.admin.post('/api/members', { personId: g1.id, roleId: guardRole, contractId: contractXA, shiftId: onNow })).status, 200);
    assert.equal((await A.admin.post('/api/members', { personId: g2.id, roleId: guardRole, contractId: contractXA, shiftId: later })).status, 200);
    const on = h.client(A.host, await h.sessionFor(A.id, '+919111100102'));
    const off = h.client(A.host, await h.sessionFor(A.id, '+919111100103'));
    const meOn = (await on.get('/api/me')).body;
    assert.equal(meOn.home, 'gate');
    assert.equal(meOn.duty.offDuty, false);
    assert.equal((await on.get('/api/now')).status, 200);
    const meOff = (await off.get('/api/me')).body;
    assert.equal(meOff.home, 'off_duty');
    assert.equal(meOff.duty.offDuty, true);
    assert.equal(meOff.duty.nextShift.name, 'Later shift');
    const blocked = await off.get('/api/property/tree');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'off_duty');
    assert.match(blocked.body.error, /Later shift shift starts at/);
    // A guard never sees the people directory or money.
    assert.equal((await on.get('/api/people')).status, 403);
    assert.equal((await on.get('/api/finance/overview')).status, 403);
  });

  test('when the operator\'s contract ends, its people lose access to the site that day', async () => {
    const tech = await A.person('Tamil Technician', '+919111100104');
    await A.admin.post('/api/members', { personId: tech.id, roleId: await roleId(A, 'technician'), contractId: contractXA });
    const t = h.client(A.host, await h.sessionFor(A.id, '+919111100104'));
    assert.equal((await t.get('/api/me')).body.home, 'jobs');
    assert.equal((await t.get('/api/property/tree')).status, 200);
    await h.platform.query(`select platform.set_contract_status($1, $2, 'ended', current_date - 1)`, [opX, contractXA]);
    const me = (await t.get('/api/me')).body;
    assert.equal(me.duty.contractEnded, true);
    assert.equal(me.permissions.length, 0);
    const r = await t.get('/api/property/tree');
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'contract_ended');
    // The association's own people are not affected.
    assert.equal((await A.admin.get('/api/property/tree')).status, 200);
    await h.platform.query(`select platform.set_contract_status($1, $2, 'live', current_date + 60)`, [opX, contractXA]);
    assert.equal((await t.get('/api/property/tree')).status, 200);
  });
});

describe('homes and mixed use', () => {
  test('each role opens to its own home', async () => {
    const make = async (key: string, phone: string) => {
      const p = await A.person(`Person ${key}`, phone);
      await A.admin.post('/api/members', { personId: p.id, roleId: await roleId(A, key), contractId: ['site_manager', 'supervisor', 'helpdesk', 'housekeeping'].includes(key) ? contractXA : null });
      return (await h.client(A.host, await h.sessionFor(A.id, phone)).get('/api/me')).body.home;
    };
    assert.equal(await make('site_manager', '+919111100201'), 'site');
    assert.equal(await make('supervisor', '+919111100202'), 'team');
    assert.equal(await make('helpdesk', '+919111100203'), 'inbox');
    assert.equal(await make('housekeeping', '+919111100204'), 'rounds');
    assert.equal(await make('treasurer', '+919111100205'), 'money');
    assert.equal(await make('committee_member', '+919111100206'), 'decisions');
    assert.equal((await A.admin.get('/api/me')).body.home, 'decisions');
  });

  test('offices and shops are units; the company\'s admin opens to their premises and can raise a request', async () => {
    const types = (await A.admin.get('/api/unit-types')).body;
    assert.equal(types.find((t: any) => t.code === 'office').space_use, 'office');
    assert.equal(types.find((t: any) => t.code === 'shop').space_use, 'shop');
    assert.equal(types.find((t: any) => t.code === '2bhk').space_use, 'home');
    const office = (await A.admin.post('/api/units', { nodeId: A.blockB.id, unitTypeId: types.find((t: any) => t.code === 'office').id, label: 'OF-201' })).body;
    const org = (await A.admin.post('/api/organisations', { name: 'Brightline Analytics', kind: 'company' })).body;
    assert.equal((await A.admin.post(`/api/organisations/${org.id}/units`, { unitId: office.id })).status, 200);
    const admin = await A.person('Kiran Officeadmin', '+919111100301');
    await A.admin.post(`/api/organisations/${org.id}/people`, { personId: admin.id, position: 'admin' });
    await A.admin.post('/api/members', { personId: admin.id, roleId: await roleId(A, 'occupier_admin') });
    const k = h.client(A.host, await h.sessionFor(A.id, '+919111100301'));
    const me = (await k.get('/api/me')).body;
    assert.equal(me.home, 'premises');
    assert.deepEqual(me.premises.map((p: any) => [p.label, p.organisation, p.space_use]), [['OF-201', 'Brightline Analytics', 'office']]);
    const r = await k.post('/api/work', { kind: 'request', title: 'Air conditioning not cooling', unitId: office.id, category: 'electrical', priority: 'urgent' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const now = (await k.get('/api/now')).body;
    const item = now.items.find((i: any) => i.title === 'Air conditioning not cooling');
    assert.ok(item, 'the request is on their home');
    assert.equal(item.clock.totalMinutes, 240, 'an urgent fix target comes from the operator\'s contract');
    assert.equal(now.operator.name, 'Ops X Services');
  });

  test('the technician\'s jobs carry their clocks, most urgent first', async () => {
    const tech = (await A.admin.get('/api/people')).body.people.find((p: any) => p.full_name === 'Tamil Technician');
    const unit = A.unitA.id;
    const mk = async (title: string, priority: string) => (await A.admin.post('/api/work', { kind: 'request', title, unitId: unit, priority,
      assigneeId: tech.id, category: 'plumbing' })).body;
    await mk('Dripping tap in kitchen', 'low');
    const urgent = await mk('Water pouring from ceiling', 'urgent');
    await h.asOwner(A.id, `update app.work_orders set created_at = now() - interval '5 hours' where id = $1`, [urgent.id]);
    const t = h.client(A.host, await h.sessionFor(A.id, '+919111100104'));
    const now = (await t.get('/api/now')).body;
    assert.equal(now.home, 'jobs');
    assert.equal(now.items[0].title, 'Water pouring from ceiling');
    assert.equal(now.items[0].clock.state, 'late');
    const tap = now.items.find((i: any) => i.title === 'Dripping tap in kitchen');
    assert.equal(tap.clock.state, 'ok');
  });
});

describe('the operator\'s portfolio', () => {
  test('an operator is measured only on the services it was hired for', () => {
    assert.equal(categoriesFor(['management', 'security']), null);
    assert.deepEqual(categoriesFor(['security']), ['security']);
    assert.deepEqual(categoriesFor(['security', 'housekeeping']), ['security', 'housekeeping', 'waste']);
  });

  const OP = 'ops-x.test.local';
  test('office staff sign in at the operator\'s address and see only sites under a live contract', async () => {
    const op = h.client(OP);
    const pub = (await op.get('/api/public/community')).body;
    assert.equal(pub.kind, 'operator');
    assert.equal(pub.operatorName, 'Ops X Services');
    const start = (await op.post('/api/auth/otp/start', { phone: '9111100001' })).body;
    assert.ok(start.devCode, 'demo operators show the code');
    const v = await op.post('/api/auth/otp/verify', { challengeId: start.challengeId, code: start.devCode });
    assert.equal(v.status, 200);
    const token = /pragati_session=([^;]+)/.exec(String(v.raw.headers['set-cookie']))![1];
    const signed = h.client(OP, token);
    const p = (await signed.get('/api/operator/portfolio')).body;
    assert.deepEqual(p.sites.map((s: any) => s.name), ['alpha Towers'], 'gamma\'s contract has ended, beta belongs to another operator');
    assert.equal(p.sites[0].client, 'Alpha Owners Association');
    assert.ok('fixPct' in p.sites[0] && 'plannedPct' in p.sites[0]);
    assert.equal(p.renewals[0].ref, 'X-ALPHA-01');
    assert.equal(p.renewals[0].due, true);
    // The operator session does not open a site, and site pages are not served at the operator's address.
    assert.equal((await h.client(A.host, token).get('/api/me')).status, 401);
    assert.equal((await signed.get('/api/people')).status, 404);
    // Someone not on the operator's staff gets no code.
    const nobody = (await op.post('/api/auth/otp/start', { phone: '9111100999' })).body;
    assert.equal(nobody.devCode, undefined);
  });

  test('a site session is refused at the operator\'s address', async () => {
    assert.equal((await h.client(OP, A.adminToken).get('/api/operator/portfolio')).status, 401);
    assert.equal((await A.admin.get('/api/operator/portfolio')).status, 404);
  });
});

describe('the pilot\'s shared demo address', () => {
  test('visitors can choose a demo operator or demo site, never a real one', async () => {
    await h.platform.query(`select platform.set_demo($1, true)`, [B.id]);
    (await import('../server/src/app.ts')).clearTenantCache();
    const d = h.client('demo.test.local');
    const list = (await d.get('/api/public/demo')).body.places.map((p: any) => p.place);
    assert.ok(list.includes('op:ops-x'));
    assert.ok(list.includes('site:beta'));
    assert.ok(!list.includes('site:alpha'), 'not a demo');
    assert.ok(!list.includes('op:ops-y'), 'not a demo');
    assert.equal((await d.post('/api/public/demo', { place: 'site:alpha' })).status, 404);
    const pick = await d.post('/api/public/demo', { place: 'site:beta' });
    assert.equal(pick.status, 200);
    const cookie = /pragati_demo=([^;]+)/.exec(String(pick.raw.headers['set-cookie']))![1];
    const asBeta = await d.call('GET', '/api/public/community', undefined, { cookie: `pragati_demo=${cookie}` });
    assert.equal(asBeta.body.platformName, 'BETA Pragati', JSON.stringify([cookie, asBeta.status, asBeta.body]));
    // A forged choice of a real site is ignored.
    const forged = await d.call('GET', '/api/public/community', undefined, { cookie: 'pragati_demo=site:alpha' });
    assert.equal(forged.status, 404);
    // Elsewhere the cookie means nothing.
    const elsewhere = await h.client(A.host).call('GET', '/api/public/community', undefined, { cookie: 'pragati_demo=site:beta' });
    assert.equal(elsewhere.body.platformName, 'ALPHA Pragati');
  });
});
