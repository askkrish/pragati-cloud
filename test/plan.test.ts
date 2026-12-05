// How a committee works with one site manager (learnt at JAOA): areas with owners, one ranked list
// agreed at each review, safety first, every change with its reason, the review pack, the daily
// update with read receipts, renewals reaching the area owner, and nothing left with someone who left.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { buildCommunity, startHarness, type Harness } from './helpers.ts';

let h: Harness;
let C: Awaited<ReturnType<typeof buildCommunity>>;
let roles: any[];
type Client = ReturnType<Harness['client']>;
let fm: Client, member1: Client, member2: Client, coord: Client, tech: Client;
let fmPerson: any, m1Person: any, m2Person: any, coordPerson: any, techPerson: any;
const ok = (r: { status: number; body: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

async function member(name: string, phone: string, roleKey: string) {
  const p = await C.person(name, phone);
  ok(await C.admin.post('/api/members', { personId: p.id, roleId: roles.find(r => r.key === roleKey).id }));
  return { person: p, client: h.client(C.host, await h.sessionFor(C.id, phone)) };
}
const job = async (title: string, extra: Record<string, unknown> = {}) =>
  ok(await fm.post('/api/work', { kind: 'maintenance', title, nodeId: C.root.id, ...extra }));

before(async () => {
  h = await startHarness();
  C = await buildCommunity(h, 'pln');
  roles = (await C.admin.get('/api/roles')).body;
  ({ client: fm, person: fmPerson } = await member('Site Manager', '+919000900001', 'facility_manager'));
  ({ client: member1, person: m1Person } = await member('Member One', '+919000900002', 'committee_member'));
  ({ client: member2, person: m2Person } = await member('Member Two', '+919000900003', 'committee_member'));
  ({ client: coord, person: coordPerson } = await member('Coordinator', '+919000900004', 'coordinator'));
  ({ client: tech, person: techPerson } = await member('Technician', '+919000900005', 'technician'));
});
after(() => h.close());

test('a new community starts with twelve areas, and work falls into an area by its kind', async () => {
  const a = ok(await C.admin.get('/api/areas'));
  assert.equal(a.areas.length, 12);
  assert.equal(a.canManage, true);
  const lifts = a.areas.find((x: any) => x.name === 'Lifts');
  const lift = ok(await fm.post('/api/assets', { name: 'Lift 1, Block A', kind: 'lift', nodeId: C.blockA.id }));
  // A general job on a lift belongs to Lifts by its asset; a plumbing job to Water & Plumbing by its kind.
  const j1 = await job('Lift 1 door sensor', { assetId: lift.id });
  const j2 = await job('Overhead tank valve leaking', { category: 'plumbing' });
  assert.equal(ok(await fm.get(`/api/work/${j1.id}`)).area.name, 'Lifts');
  assert.equal(ok(await fm.get(`/api/work/${j2.id}`)).area.name, 'Water & Plumbing');
  // A job of no particular kind falls into the area with the most of its words in its title, as JAOA placed work.
  const j3 = await job('Terrace waterproofing and crack filling above A-1204');
  assert.equal(ok(await fm.get(`/api/work/${j3.id}`)).area.name, 'Civil & Structural');
  const j4 = await job('Something unusual');
  assert.equal(ok(await fm.get(`/api/work/${j4.id}`)).area, null);
  // An explicit choice wins, and can be undone.
  const civil = a.areas.find((x: any) => x.number === 3);
  ok(await fm.post('/api/areas/assign', { type: 'work', id: j2.id, areaId: civil.id }));
  assert.equal(ok(await fm.get(`/api/work/${j2.id}`)).area.name, 'Civil & Structural');
  ok(await fm.post('/api/areas/assign', { type: 'work', id: j2.id, areaId: null }));
  assert.equal(ok(await fm.get(`/api/work/${j2.id}`)).area.name, 'Water & Plumbing');
  const amenities = a.areas.find((x: any) => x.number === 8);
  ok(await C.admin.put(`/api/areas/${amenities.id}`, { ...amenities, keywords: [...amenities.keywords, 'unusual'] }));
  assert.equal(ok(await fm.get(`/api/work/${j4.id}`)).area.name, 'Amenities & Assets');
  ok(await C.admin.put(`/api/areas/${amenities.id}`, { ...amenities, keywords: ['ab'] }), 400);
  // Only people who run the site or the areas can move work between areas.
  ok(await member1.post('/api/areas/assign', { type: 'work', id: j2.id, areaId: civil.id }), 403);
  assert.ok(lifts);
});

test('owners come from the committee, and every change of owner keeps its reason', async () => {
  const { areas } = ok(await C.admin.get('/api/areas'));
  const lifts = areas.find((x: any) => x.name === 'Lifts');
  ok(await C.admin.post(`/api/areas/${lifts.id}/owner`, { ownerId: techPerson.id, reason: 'Knows the lifts' }), 400);
  ok(await C.admin.post(`/api/areas/${lifts.id}/owner`, { ownerId: m1Person.id }), 400);
  ok(await C.admin.post(`/api/areas/${lifts.id}/owner`, { ownerId: m1Person.id, reason: 'Agreed at the committee meeting' }));
  ok(await C.admin.post(`/api/areas/${lifts.id}/owner`, { ownerId: m2Person.id, reason: 'Member One is travelling till March' }));
  ok(await member1.post(`/api/areas/${lifts.id}/owner`, { ownerId: m1Person.id, reason: 'Taking it back' }), 403);
  const after1 = ok(await member2.get('/api/areas')).areas.find((x: any) => x.id === lifts.id);
  assert.equal(after1.owner, 'Member Two');
  assert.equal(after1.mine, true);
  assert.deepEqual(after1.history.map((x: any) => x.reason), ['Member One is travelling till March', 'Agreed at the committee meeting']);
  assert.equal(after1.history[0].from, 'Member One');
  // People with no part in the list or the areas do not see them.
  ok(await tech.get('/api/areas'), 403);
});

test('members ask through the queue; only people who steer the list rank it, and every change has a reason', async () => {
  ok(await tech.get('/api/plan'), 403);
  const asked = ok(await member1.post('/api/plan/requests', { title: 'Repaint the clubhouse railings', category: 'general' }));
  ok(await tech.post('/api/plan/requests', { title: 'Something' }), 403);
  const p0 = ok(await member1.get('/api/plan'));
  assert.equal(p0.cycle, null);
  assert.deepEqual(p0.can, { request: true, steer: false, post: false });
  const q = p0.queue.find((x: any) => x.workOrderId === asked.id);
  assert.equal(q.why, 'Asked for by Member One');

  const a = await job('Clean the sump', { priority: 'high', category: 'water' });
  const b = await job('Replace corridor lights, Block B', { priority: 'high', category: 'electrical' });
  ok(await member1.post('/api/plan/cycles', { items: [] }), 403);
  ok(await fm.post('/api/plan/cycles', { items: [] }), 403);
  const items = [
    { workOrderId: a.id, commitment: 'Sump cleaned and photos shared', dueOn: addDays(today, 5) },
    { workOrderId: b.id, commitment: 'All 14 fittings replaced', dueOn: addDays(today, 10), cost: '18500' },
    { workOrderId: asked.id, commitment: 'Quotes from two painters' },
  ];
  const started = ok(await coord.post('/api/plan/cycles', { items }));
  assert.equal(started.number, 1);
  assert.equal(started.endsOn, addDays(today, 14));
  const p1 = ok(await member2.get('/api/plan'));
  assert.deepEqual(p1.items.map((i: any) => i.ref), [a.ref, b.ref, asked.ref]);
  assert.equal(p1.items[1].costPaise, '1850000');
  assert.equal(p1.queue.some((x: any) => x.workOrderId === asked.id), false, 'a job on the list leaves the queue');

  ok(await member1.post('/api/plan/changes', { kind: 'moved', workOrderId: asked.id, toPosition: 1, reason: 'Painters free this week' }), 403);
  ok(await coord.post('/api/plan/changes', { kind: 'moved', workOrderId: asked.id, toPosition: 1 }), 400);
  const moved = ok(await coord.post('/api/plan/changes', { kind: 'moved', workOrderId: asked.id, toPosition: 1, reason: 'Painters free this week' }));
  assert.deepEqual([moved.from, moved.to], [3, 1]);
  const p2 = ok(await coord.get('/api/plan'));
  assert.deepEqual(p2.items.map((i: any) => i.ref), [asked.ref, a.ref, b.ref]);
  assert.equal(p2.changes[0].reason, 'Painters free this week');
  assert.equal(p2.changes[0].by, 'Coordinator');
});

test('safety goes to the top and stays there until it is closed', async () => {
  const before = ok(await coord.get('/api/plan')).items;
  // A member flags a job already on the list: it moves to the top.
  const third = before[2];
  ok(await member1.post(`/api/work/${third.workOrderId}/safety`, { reason: 'Exposed wiring at the fitting' }));
  ok(await member1.post(`/api/work/${third.workOrderId}/safety`, { reason: 'Again' }), 409);
  let p = ok(await coord.get('/api/plan'));
  assert.equal(p.items[0].workOrderId, third.workOrderId);
  assert.equal(p.items[0].safety, true);
  assert.equal(p.safety.length, 1);
  // Nothing goes above it, it cannot be moved down, and it cannot be taken off while open.
  const SAFE = 'Safety items stay at the top until they are closed.';
  assert.equal(ok(await coord.post('/api/plan/changes', { kind: 'moved', workOrderId: p.items[1].workOrderId, toPosition: 1, reason: 'Urgent' }), 409).error, SAFE);
  assert.equal(ok(await coord.post('/api/plan/changes', { kind: 'moved', workOrderId: third.workOrderId, toPosition: 3, reason: 'Later' }), 409).error, SAFE);
  assert.equal(ok(await coord.post('/api/plan/changes', { kind: 'removed', workOrderId: third.workOrderId, reason: 'Done elsewhere' }), 409).error, SAFE);
  // A safety incident raised by staff joins the top straight away, after the safety already there.
  const inc = ok(await fm.post('/api/work', { kind: 'incident', title: 'Loose manhole cover near gate 2', nodeId: C.root.id, safety: true }));
  p = ok(await coord.get('/api/plan'));
  assert.deepEqual(p.items.slice(0, 2).map((i: any) => i.workOrderId), [third.workOrderId, inc.id]);
  assert.ok(p.changes.some((c: any) => c.kind === 'safety' && c.ref === inc.ref));
  // Once closed, it can come off like anything else.
  for (const s of ['in_progress', 'done']) ok(await fm.post(`/api/work/${inc.id}/status`, { to: s, note: 'Cover fixed and checked' }));
  ok(await coord.post('/api/plan/changes', { kind: 'removed', workOrderId: inc.id, reason: 'Fixed on the day' }));
});

test('the next review closes the list with what became of each item, and the pack shows why it changed', async () => {
  const extra = await job('Gym treadmill belt', { category: 'pool' });
  ok(await coord.post('/api/plan/changes', { kind: 'added', workOrderId: extra.id, reason: 'Residents complaining' }), 400);
  ok(await coord.post('/api/plan/changes', { kind: 'added', workOrderId: extra.id, commitment: 'Belt replaced', reason: 'Residents complaining' }));
  const p = ok(await coord.get('/api/plan'));
  assert.equal(p.items.length, 4);
  const [safe, x, y, z] = p.items;
  assert.equal(z.workOrderId, extra.id);
  // The member's request is accepted, then finished.
  if (x.status === 'new') ok(await fm.post(`/api/work/${x.workOrderId}/status`, { to: 'open' }));
  ok(await fm.post(`/api/work/${x.workOrderId}/status`, { to: 'done', note: 'Railings painted' }));
  const next = ok(await coord.post('/api/plan/cycles', { startsOn: addDays(today, 1), items: [{ workOrderId: y.workOrderId, commitment: 'Carried over: finish it' }] }));
  assert.equal(next.number, 2);
  // The open safety item joins the new list on its own, at the top.
  assert.equal(next.addedSafety, 1);
  const p2 = ok(await coord.get('/api/plan'));
  assert.deepEqual(p2.items.map((i: any) => i.workOrderId), [safe.workOrderId, y.workOrderId]);
  assert.equal(p2.history[0].number, 1);
  const pack = ok(await member2.get('/api/plan/review?number=1'));
  const state = (id: string) => pack.items.find((i: any) => i.workOrderId === id).outcome.state;
  assert.equal(state(x.workOrderId), 'done');
  assert.equal(state(y.workOrderId), 'carried');
  assert.equal(state(z.workOrderId), 'dropped');
  assert.equal(state(safe.workOrderId), 'carried');
  assert.ok(pack.changes.some((c: any) => c.reason === 'Painters free this week'));
  assert.ok(pack.byArea.length >= 2);
  assert.ok(pack.requested.some((r: any) => r.title === 'Repaint the clubhouse railings'));
  ok(await tech.get('/api/plan/review'), 403);
});

test('the site manager posts the daily update; the committee reads it and the reads are kept', async () => {
  const draft = ok(await fm.get('/api/daily-updates/draft'));
  assert.ok(draft.done.length >= 1, 'jobs finished today are in the draft');
  assert.ok(draft.list.total >= 1);
  ok(await member1.get('/api/daily-updates/draft'), 403);
  ok(await member1.post('/api/daily-updates', { note: 'x' }), 403);
  const u = ok(await fm.post('/api/daily-updates', { note: 'Sump done. Painters coming Friday.' }));
  assert.equal(u.revisions, 0);
  const again = ok(await fm.post('/api/daily-updates', { note: 'Sump done. Painters confirmed for Friday 10am.' }));
  assert.equal(again.id, u.id);
  assert.equal(again.revisions, 1);
  ok(await member1.post(`/api/daily-updates/${u.id}/read`));
  ok(await member1.post(`/api/daily-updates/${u.id}/read`));
  const seen = ok(await member2.get('/api/daily-updates'));
  assert.equal(seen.updates[0].note, 'Sump done. Painters confirmed for Friday 10am.');
  assert.deepEqual(seen.updates[0].readBy.map((r: any) => r.name), ['Member One']);
  assert.equal(seen.updates[0].readByMe, false);
  assert.equal(seen.canPost, false);
  // The committee's home shows the list and the latest update.
  const home = ok(await member1.get('/api/now'));
  assert.equal(home.plan.cycle.number, 2);
  assert.equal(home.latestUpdate.readByMe, true);
  const site = ok(await fm.get('/api/now'));
  assert.equal(site.dailyUpdate.posted, true);
  assert.equal(site.plan.total, 2);
});

test('renewals reach the owner of their area by name', async () => {
  const { areas } = ok(await C.admin.get('/api/areas'));
  const lifts = areas.find((x: any) => x.name === 'Lifts');
  const asset = ok(await fm.get('/api/assets')).find((a: any) => a.kind === 'lift');
  ok(await fm.post('/api/renewals', { assetId: asset.id, kind: 'amc', title: 'Lift AMC, Block A', endsOn: addDays(today, 10) }));
  const mine = ok(await member2.get('/api/renewals?mine=1'));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].area.id, lifts.id);
  assert.equal(mine[0].area.owner, 'Member Two');
  assert.equal(ok(await member1.get('/api/renewals?mine=1')).length, 0);
  const home = ok(await member2.get('/api/now'));
  assert.equal(home.myAreas[0].name, 'Lifts');
  assert.equal(home.myAreas[0].renewals.length, 1);
});

test('when someone leaves, their open jobs wait to be reassigned and their areas wait for a new owner', async () => {
  const leaver = await member('Leaving Member', '+919000900006', 'committee_member');
  const worker = await member('Leaving Technician', '+919000900007', 'technician');
  const j = await job('Pump room door', { assigneeId: worker.person.id, category: 'water' });
  const { areas } = ok(await C.admin.get('/api/areas'));
  const water = areas.find((x: any) => x.name === 'Water & Plumbing');
  ok(await C.admin.post(`/api/areas/${water.id}/owner`, { ownerId: leaver.person.id, reason: 'New member' }));
  const r1 = ok(await C.admin.post(`/api/people/${worker.person.id}/archive`));
  assert.equal(r1.jobsUnassigned, 1);
  const w = ok(await fm.get(`/api/work/${j.id}`));
  assert.equal(w.assigneeId, null);
  assert.ok(w.updates.some((u: any) => u.body === 'No longer given to anyone: Leaving Technician has left'));
  const r2 = ok(await C.admin.post(`/api/people/${leaver.person.id}/archive`));
  assert.equal(r2.areasReleased, 1);
  const after1 = ok(await C.admin.get('/api/areas')).areas.find((x: any) => x.id === water.id);
  assert.equal(after1.owner, null);
  assert.equal(after1.history[0].reason, 'Leaving Member left');
});

test('someone given a committee role for one block sees that block, not the whole community’s list', async () => {
  const p = await C.person('Block Member', '+919000900008');
  ok(await C.admin.post('/api/members', { personId: p.id, roleId: roles.find(r => r.key === 'block_committee_member').id, scopeNodeId: C.blockA.id }));
  const block = h.client(C.host, await h.sessionFor(C.id, '+919000900008'));
  ok(await block.get('/api/plan'), 403);
  ok(await block.get('/api/plan/review'), 403);
  ok(await block.get('/api/daily-updates'), 403);
  // They can still ask for work in their own block, but not elsewhere.
  ok(await block.post('/api/plan/requests', { title: 'Block A lobby light flickering', nodeId: C.blockA.id }));
  ok(await block.post('/api/plan/requests', { title: 'Block B lobby light flickering', nodeId: C.blockB.id }), 403);
  ok(await block.post('/api/plan/requests', { title: 'Whole site', }), 403);
});

test('another community sees none of this', async () => {
  const D = await buildCommunity(h, 'pl2');
  const p = ok(await D.admin.get('/api/plan'));
  assert.equal(p.cycle, null);
  assert.equal(p.items.length, 0);
  assert.equal(p.queue.length, 0);
  assert.equal(ok(await D.admin.get('/api/daily-updates')).updates.length, 0);
  const a = ok(await D.admin.get('/api/areas'));
  assert.equal(a.areas.length, 12);
  assert.ok(a.areas.every((x: any) => x.owner === null));
  const rows = await h.asApp(D.id, `select count(*)::int as n from app.plan_items`);
  assert.equal(rows[0].n, 0);
});
