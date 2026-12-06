// Settings, Integrations (the Claude key, WhatsApp and SMS set up on screen), the message outbox,
// residents' ratings of finished requests, polls, and the demo sign-in limits.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { decryptSecret, encryptSecret, hintOf } from '../server/src/services/secrets.ts';
import { setFetchForTests } from '../server/src/services/messaging.ts';
import { buildCommunity, startHarness, type Harness } from './helpers.ts';

let h: Harness;
let C: Awaited<ReturnType<typeof buildCommunity>>;
let D: Awaited<ReturnType<typeof buildCommunity>>;
type Client = ReturnType<Harness['client']>;
let fm: Client, ownerA: Client, ownerB: Client, tenantA: Client;
let ownerAPerson: any, tenantAPerson: any;
const ok = (r: { status: number; body: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const inDays = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const KEY = 'sk-ant-api03-test-only-not-a-real-key-0000WXYZ';
const TOKEN = 'EAAG-test-only-not-a-real-token-1234';

// Every call the server makes to Meta or MSG91 lands here instead.
const sent: { url: string; body: any }[] = [];
let reply: () => Response = () => new Response(JSON.stringify({ messages: [{ id: 'wamid.TEST' }], type: 'success', message: 'ok' }), { status: 200 });
setFetchForTests((async (url: any, init: any) => { sent.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null }); return reply(); }) as typeof fetch);

async function settle(tenantId: string, until: (rows: any[]) => boolean) {
  for (let i = 0; i < 40; i++) {
    const rows = await h.asOwner(tenantId, `select event, channel, phone, status, error, preview, person_id from app.message_outbox order by created_at`);
    if (until(rows)) return rows;
    await new Promise(r => setTimeout(r, 50));
  }
  return h.asOwner(tenantId, `select event, channel, phone, status, error, preview, person_id from app.message_outbox order by created_at`);
}

// The site manager takes a request through its steps to done, as the screen offers them.
async function finish(id: string) {
  const [me] = await h.asOwner(C.id, `select id from app.people where phone_e164 = '+919000910001'`);
  ok(await fm.patch(`/api/work/${id}`, { assigneeId: me.id }));
  for (let i = 0; i < 4; i++) {
    const w = ok(await fm.get(`/api/work/${id}`));
    if (w.status === 'done') return;
    const next = w.actions.moves.find((m: any) => m.to === 'done') ?? w.actions.moves.find((m: any) => ['open', 'in_progress'].includes(m.to));
    ok(await fm.post(`/api/work/${id}/status`, { to: next.to, note: 'Washer replaced' }));
  }
  assert.fail('the request did not reach done');
}

before(async () => {
  h = await startHarness();
  C = await buildCommunity(h, 'vce');
  D = await buildCommunity(h, 'vcd');
  const roles = (await C.admin.get('/api/roles')).body;
  const p = await C.person('Site Manager V', '+919000910001');
  ok(await C.admin.post('/api/members', { personId: p.id, roleId: roles.find((r: any) => r.key === 'facility_manager').id }));
  fm = h.client(C.host, await h.sessionFor(C.id, '+919000910001'));
  ok(await C.admin.post(`/api/units/${C.unitA.id}/owners`, { newPerson: { name: 'Owner Anu', phone: '+919000910002' }, sharePct: 100 }));
  ok(await C.admin.post(`/api/units/${C.unitB.id}/owners`, { newPerson: { name: 'Owner Bala', phone: '+919000910003' }, sharePct: 100 }));
  ownerA = h.client(C.host, await h.sessionFor(C.id, '+919000910002'));
  ownerB = h.client(C.host, await h.sessionFor(C.id, '+919000910003'));
  [ownerAPerson] = await h.asOwner(C.id, `select id from app.people where phone_e164 = '+919000910002'`);
  // A tenant (not an owner) living in A-101.
  tenantAPerson = await C.person('Tenant Tara', '+919000910004');
  ok(await C.admin.post(`/api/units/${C.unitA.id}/occupants`, { personId: tenantAPerson.id, relation: 'tenant' }));
  tenantA = h.client(C.host, await h.sessionFor(C.id, '+919000910004'));
});
after(() => { setFetchForTests(null); return h.close(); });

test('stored keys are encrypted, and only their last four characters ever leave the server', async () => {
  const enc = encryptSecret(KEY);
  assert.ok(enc.startsWith('v1:') && !enc.includes('WXYZ'));
  assert.equal(decryptSecret(enc), KEY);
  assert.notEqual(encryptSecret(KEY), enc, 'each encryption uses a fresh nonce');
  assert.equal(decryptSecret(enc.slice(0, -4) + 'AAAA'), null, 'a tampered value is refused');
  assert.equal(hintOf(KEY), 'WXYZ');

  // Only the administrator (settings.manage) can see or change integrations.
  assert.equal((await ownerA.get('/api/integrations')).status, 403);
  assert.equal((await fm.put('/api/integrations/anthropic', { key: KEY })).status, 403);
  assert.equal((await C.admin.put('/api/integrations/anthropic', { key: 'not-a-key' })).status, 400);
  ok(await C.admin.put('/api/integrations/anthropic', { key: KEY, enabled: true }));
  ok(await C.admin.put('/api/integrations/whatsapp', { enabled: true, token: TOKEN, phoneNumberId: '1098765432101', templates: { notice: 'pragati_notice' } }));
  const g = ok(await C.admin.get('/api/integrations'));
  const text = JSON.stringify(g);
  assert.ok(!text.includes(KEY) && !text.includes(TOKEN), 'no key or token in the response');
  assert.equal(g.anthropic.hint, 'WXYZ');
  assert.equal(g.anthropic.saved, true);
  assert.equal(g.whatsapp.hint, '1234');
  assert.equal(g.whatsapp.settings.phoneNumberId, '1098765432101');
  // In the database the secret is ciphertext, and the app's role cannot read another community's.
  const [row] = await h.asOwner(C.id, `select secret from app.integration_settings where provider = 'anthropic'`);
  assert.ok(row.secret.startsWith('v1:') && !row.secret.includes(KEY.slice(10, 30)));
  assert.equal((await h.asApp(D.id, `select * from app.integration_settings`)).length, 0);
  assert.equal(ok(await D.admin.get('/api/integrations')).anthropic.saved, false);
  // Saving without a key keeps the saved one; an empty key removes it. The audit trail never holds it.
  ok(await C.admin.put('/api/integrations/anthropic', { enabled: true }));
  assert.equal(ok(await C.admin.get('/api/integrations')).anthropic.hint, 'WXYZ');
  const audit = await h.asOwner(C.id, `select summary, data::text as d from app.audit_events where action like 'integration.%'`);
  assert.ok(audit.length >= 3 && audit.every(a => !a.summary.includes(KEY) && !(a.d ?? '').includes(KEY) && !(a.d ?? '').includes(TOKEN)));
  // Once switched on, the assistant runs on the community's own key.
  assert.equal(ok(await ownerA.get('/api/public/community')).assistantOn, false);
  ok(await C.admin.patch('/api/ask/settings', { enabled: true }));
  assert.equal(ok(await ownerA.get('/api/public/community')).assistantOn, true);
  assert.equal(ok(await ownerA.get('/api/ask/status')).available, true);
  ok(await C.admin.put('/api/integrations/anthropic', { key: '' }));
  assert.equal(ok(await C.admin.get('/api/integrations')).anthropic.saved, false);
});

test('a notice sends WhatsApp messages to the people it is for, after it is saved, skipping those who opted out', async () => {
  sent.length = 0;
  ok(await C.admin.put('/api/integrations/events', { events: { notice: 'whatsapp', poll: 'off' } }));
  ok(await tenantA.put('/api/me/messages', { optOut: true }));
  ok(await C.admin.post('/api/notices', { title: 'Lift maintenance on Friday', body: 'Lift A will be off from 10am to 1pm.', audience: 'everyone',
    category: 'maintenance', scopeNodeId: C.blockA.id }));
  const rows = await settle(C.id, r => r.length > 0 && r.every(x => x.status !== 'queued'));
  // Block A's owner only: Block B is outside the notice, and the tenant asked for no messages.
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].person_id, ownerAPerson.id);
  assert.equal(rows[0].phone, '+919000910002');
  assert.equal(rows[0].status, 'sent');
  assert.match(rows[0].preview, /Lift maintenance on Friday/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /graph\.facebook\.com\/v21\.0\/1098765432101\/messages$/);
  assert.equal(sent[0].body.to, '919000910002');
  assert.equal(sent[0].body.template.name, 'pragati_notice');
  // A notice for owners does not reach tenants; a provider's refusal is kept as the reason.
  ok(await tenantA.put('/api/me/messages', { optOut: false }));
  reply = () => new Response(JSON.stringify({ error: { message: 'Template name does not exist in the translation', code: 132001 } }), { status: 404 });
  ok(await C.admin.post('/api/notices', { title: 'Owners: AGM on Sunday', body: 'Agenda attached.', category: 'meeting', audience: 'owners' }));
  const after2 = await settle(C.id, r => r.length === 3 && r.every(x => x.status !== 'queued'));
  const agm = after2.filter(r => /AGM/.test(r.preview));
  assert.deepEqual(agm.map(r => r.phone).sort(), ['+919000910002', '+919000910003']);
  assert.ok(agm.every(r => r.status === 'failed' && /Template name does not exist/.test(r.error)));
  reply = () => new Response(JSON.stringify({ messages: [{ id: 'wamid.TEST' }] }), { status: 200 });
  // The log on screen shows the numbers masked.
  const log = ok(await C.admin.get('/api/integrations')).log;
  assert.ok(log.length >= 3 && log.every((m: any) => /^\+9190\*{5}\d\d$/.test(m.phone)));
});

test('a demo community sends only to its one test number, never to the made-up people', async () => {
  await h.asOwner(D.id, `update app.tenants set is_demo = true where id = $1`, [D.id]);
  ok(await D.admin.post(`/api/units/${D.unitA.id}/owners`, { newPerson: { name: 'Demo Owner', phone: '+919000920002' }, sharePct: 100 }));
  ok(await D.admin.put('/api/integrations/whatsapp', { enabled: true, token: TOKEN, phoneNumberId: '1098765432102', templates: { notice: 'n' } }));
  ok(await D.admin.put('/api/integrations/events', { events: { notice: 'whatsapp' } }));
  sent.length = 0;
  ok(await D.admin.post('/api/notices', { title: 'Demo notice one', body: 'Made up.', category: 'general', audience: 'everyone' }));
  await new Promise(r => setTimeout(r, 300));
  assert.equal(sent.length, 0, 'no test number given: nothing is sent');
  assert.equal((await h.asOwner(D.id, `select * from app.message_outbox`)).length, 0);
  ok(await D.admin.put('/api/integrations/whatsapp', { enabled: true, phoneNumberId: '1098765432102', templates: { notice: 'n' }, demoRecipient: '+919876500001' }));
  ok(await D.admin.post('/api/notices', { title: 'Demo notice two', body: 'Made up.', category: 'general', audience: 'everyone' }));
  const rows = await settle(D.id, r => r.length > 0 && r.every(x => x.status !== 'queued'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phone, '+919876500001');
  assert.equal(rows[0].person_id, null);
  assert.ok(sent.every(s => s.body.to === '919876500001'));
});

test('the person who raised a request rates it once it is done; staff and the committee see how residents rate the work', async () => {
  const r = ok(await ownerA.post('/api/work', { kind: 'request', unitId: C.unitA.id, title: 'Kitchen tap leaking', category: 'plumbing' }));
  assert.equal(ok(await ownerA.get(`/api/work/${r.id}`)).actions.rate, false);
  assert.equal((await ownerA.post(`/api/work/${r.id}/rating`, { rating: 5 })).status, 409, 'not done yet');
  await finish(r.id);
  const detail = ok(await ownerA.get(`/api/work/${r.id}`));
  assert.equal(detail.actions.rate, true);
  assert.equal(detail.feedback, null);
  assert.equal((await ownerB.post(`/api/work/${r.id}/rating`, { rating: 1 })).status, 404, 'another resident cannot see it');
  assert.equal((await fm.post(`/api/work/${r.id}/rating`, { rating: 5 })).status, 403, 'staff cannot rate their own work');
  assert.equal((await ownerA.post(`/api/work/${r.id}/rating`, { rating: 6 })).status, 400);
  ok(await ownerA.post(`/api/work/${r.id}/rating`, { rating: 2, comment: 'Took three days' }));
  ok(await ownerA.post(`/api/work/${r.id}/rating`, { rating: 4, comment: 'Fixed well in the end' }));
  assert.deepEqual((await h.asOwner(C.id, `select rating, comment from app.work_feedback`)).map(x => [x.rating, x.comment]), [[4, 'Fixed well in the end']]);
  assert.equal(ok(await fm.get(`/api/work/${r.id}`)).feedback.rating, 4);
  assert.equal(ok(await ownerA.get('/api/work?view=raised')).find((w: any) => w.id === r.id).rating, 4);
  const s = ok(await fm.get('/api/ratings'));
  assert.equal(s.count, 1);
  assert.equal(s.average, 4);
  assert.equal(s.happy, 1);
  assert.equal(s.recent[0].comment, 'Fixed well in the end');
  assert.equal((await ownerA.get('/api/ratings')).status, 403);
  // The finished request sent its raiser a message with a link to rate it (when switched on).
  ok(await C.admin.put('/api/integrations/events', { events: { request_done: 'whatsapp' } }));
  ok(await C.admin.put('/api/integrations/whatsapp', { enabled: true, phoneNumberId: '1098765432101', templates: { notice: 'pragati_notice', request_done: 'pragati_done' } }));
  const r2 = ok(await ownerA.post('/api/work', { kind: 'request', unitId: C.unitA.id, title: 'Bulb fused in the balcony', category: 'electrical' }));
  await finish(r2.id);
  const rows = await settle(C.id, x => x.some(m => m.event === 'request_done' && m.status !== 'queued'));
  const done = rows.find(m => m.event === 'request_done')!;
  assert.equal(done.person_id, ownerAPerson.id);
  assert.match(done.preview, new RegExp(`/work/orders/${r2.id}`));
});

test('polls: office bearers ask, the people it is for vote once each and can change their vote until it closes', async () => {
  assert.equal((await fm.post('/api/polls', { question: 'Paint colour for the gate?', options: ['Green', 'Blue'], closesOn: inDays(3) })).status, 403);
  assert.equal((await C.admin.post('/api/polls', { question: 'Paint colour?', options: ['Green'], closesOn: inDays(3) })).status, 400, 'two answers at least');
  assert.equal((await C.admin.post('/api/polls', { question: 'Paint colour?', options: ['Green', 'green'], closesOn: inDays(3) })).status, 400, 'answers differ');
  assert.equal((await C.admin.post('/api/polls', { question: 'Paint colour?', options: ['Green', 'Blue'], closesOn: inDays(-1) })).status, 400);
  const p = ok(await C.admin.post('/api/polls', { question: 'Which day for tank cleaning?', options: ['Saturday', 'Sunday', 'Either'], closesOn: inDays(4) }));
  const owners = ok(await C.admin.post('/api/polls', { question: 'Add EV charging in the car park?', options: ['Yes', 'No'], audience: 'owners',
    closesOn: inDays(4), showResults: 'after_close' }));
  const blockB = ok(await C.admin.post('/api/polls', { question: 'Block B: move the bins?', options: ['Yes', 'No'], scopeNodeId: C.blockB.id, closesOn: inDays(4) }));

  const seen = (c: Client) => c.get('/api/polls').then(r => ok(r).polls.map((x: any) => x.ref).sort());
  assert.deepEqual(await seen(ownerA), [p.ref, owners.ref].sort(), 'A-101\'s owner: not Block B\'s poll');
  assert.deepEqual(await seen(tenantA), [p.ref], 'a tenant: not the owners\' poll');
  assert.deepEqual(await seen(ownerB), [p.ref, owners.ref, blockB.ref].sort());
  assert.deepEqual(await seen(fm), [], 'staff do not vote');

  const poll = ok(await ownerA.get('/api/polls')).polls.find((x: any) => x.id === p.id);
  let v = ok(await ownerA.post(`/api/polls/${p.id}/vote`, { optionId: poll.options[0].id }));
  assert.equal(v.myVote, poll.options[0].id);
  v = ok(await ownerA.post(`/api/polls/${p.id}/vote`, { optionId: poll.options[1].id }));
  ok(await tenantA.post(`/api/polls/${p.id}/vote`, { optionId: poll.options[1].id }));
  assert.equal((await tenantA.post(`/api/polls/${owners.id}/vote`, { optionId: poll.options[0].id })).status, 404);
  assert.equal((await ownerA.post(`/api/polls/${p.id}/vote`, { optionId: (ok(await ownerA.get('/api/polls')).polls.find((x: any) => x.id === owners.id)).options[0].id })).status, 400,
    'an answer from another poll');
  const now = ok(await ownerB.get('/api/polls')).polls.find((x: any) => x.id === p.id);
  assert.deepEqual(now.options.map((o: any) => o.votes), [0, 2, 0], 'one vote each, the changed vote counted once');
  assert.equal(now.total, 2);

  // Results hidden until it closes, except from the office bearers.
  const ev = ok(await ownerA.get('/api/polls')).polls.find((x: any) => x.id === owners.id);
  ok(await ownerA.post(`/api/polls/${owners.id}/vote`, { optionId: ev.options[0].id }));
  const evAfter = ok(await ownerA.get('/api/polls')).polls.find((x: any) => x.id === owners.id);
  assert.equal(evAfter.total, null);
  assert.ok(evAfter.options.every((o: any) => o.votes === null));
  assert.equal(ok(await C.admin.get('/api/polls')).polls.find((x: any) => x.id === owners.id).total, 1);
  assert.equal((await ownerA.post(`/api/polls/${owners.id}/close`)).status, 403);
  ok(await C.admin.post(`/api/polls/${owners.id}/close`));
  const closed = ok(await ownerA.get('/api/polls')).polls.find((x: any) => x.id === owners.id);
  assert.equal(closed.open, false);
  assert.deepEqual(closed.options.map((o: any) => o.votes), [1, 0]);
  assert.equal((await ownerB.post(`/api/polls/${owners.id}/vote`, { optionId: ev.options[1].id })).status, 409);
  // Another community sees none of it.
  assert.equal(ok(await D.admin.get('/api/polls')).polls.length, 0);
  assert.equal((await h.asApp(D.id, `select * from app.poll_votes`)).length, 0);
});

test('demo communities allow many sign-in codes per number (everyone tries the same people); real ones keep the tight limit', async () => {
  const start = (host: string, phone: string) => h.client(host).post('/api/auth/otp/start', { phone });
  for (let i = 0; i < 6; i++) ok(await start(D.host, '+919000920002'));
  const real = [];
  for (let i = 0; i < 4; i++) real.push((await start(C.host, '+919000910003')).status);
  assert.deepEqual(real, [200, 200, 200, 429]);
});

test('the page itself is never cached, so a deploy reaches everyone at once', async (t) => {
  const r = await h.client(C.host).get('/');
  if (r.status !== 200) return t.skip('the web app is not built (run npm run build first)');
  assert.equal(r.raw.headers['cache-control'], 'no-store');
  assert.equal((await h.client(C.host).get('/notices')).raw.headers['cache-control'], 'no-store');
});

test('giving a new request to someone accepts it, so they can start at once', async () => {
  const r = ok(await ownerB.post('/api/work', { kind: 'request', unitId: C.unitB.id, title: 'Door closer broken', category: 'general' }));
  assert.equal(ok(await fm.get(`/api/work/${r.id}`)).status, 'new');
  const [me] = await h.asOwner(C.id, `select id from app.people where phone_e164 = '+919000910001'`);
  ok(await fm.patch(`/api/work/${r.id}`, { assigneeId: me.id }));
  const w = ok(await fm.get(`/api/work/${r.id}`));
  assert.equal(w.status, 'open');
  assert.ok(w.actions.moves.some((m: any) => m.to === 'in_progress'), 'the person it was given to can start it');
});
