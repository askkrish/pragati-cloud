// Sign-in codes by SMS through MSG91: the request MSG91 expects, failures that come back as
// "200 OK" with an error in the body, unreachable servers, and the key kept out of logs and errors.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Msg91Sms } from '../server/src/auth/sms.ts';

const KEY = 'test-authkey-0000000000';
function fake(reply: { status?: number; body?: unknown } | Error) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const sender = (f: typeof fetch, logs: string[], extra: Record<string, unknown> = {}) =>
  new Msg91Sms({ authKey: KEY, templateId: 'tmpl-123', fetch: f, log: l => logs.push(l), ...extra });

test('sends the code to MSG91 with the template, the number without its plus, and the key in the header', async () => {
  const { f, calls } = fake({ body: { type: 'success', message: '3762656b' } });
  await sender(f, [], { sender: 'PRGATI' }).sendOtp('+919000012345', '482916', 'Riverside Commons');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://control.msg91.com/api/v5/flow');
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h.authkey, KEY);
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body, { template_id: 'tmpl-123', short_url: '0', sender: 'PRGATI',
    recipients: [{ mobiles: '919000012345', otp: '482916', platform: 'Riverside Commons' }] });
  assert.equal(String(calls[0].init.body).includes(KEY), false);
});

test('an error reported in a 200 reply is a failed send, and the person is told to try again', async () => {
  const logs: string[] = [];
  const { f } = fake({ body: { type: 'error', message: 'The provided flow ID or template ID is invalid.' } });
  await assert.rejects(sender(f, logs).sendOtp('+919000012345', '482916', 'Pragati'),
    (e: any) => e.status === 502 && e.code === 'sms_failed' && /try again/.test(e.message) && !e.message.includes(KEY));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /template ID is invalid/);
  assert.match(logs[0], /9190\*{5}45/, 'the number is masked in the log');
  assert.equal(logs[0].includes(KEY), false);
  assert.equal(logs[0].includes('482916'), false, 'the code never reaches the log');
});

test('a refused key, a server error or an unreachable MSG91 all fail the same way', async () => {
  for (const reply of [{ status: 401, body: { type: 'error', message: 'Auth Key missing' } }, { status: 500, body: 'oops' }, new TypeError('fetch failed')]) {
    const logs: string[] = [];
    await assert.rejects(sender(fake(reply).f, logs).sendOtp('+919000012345', '111111', 'Pragati'), (e: any) => e.code === 'sms_failed');
    assert.equal(logs.length, 1);
    assert.equal(logs[0].includes(KEY), false);
  }
});

test('a slow MSG91 is given up on rather than holding the sign-in page', async () => {
  const slow = ((_u: string, init: RequestInit) => new Promise((_, reject) =>
    init.signal!.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError'))))) as unknown as typeof fetch;
  const started = Date.now();
  const keepAlive = setTimeout(() => {}, 5000); // the timeout's own timer does not hold the test open
  await assert.rejects(sender(slow, [], { timeoutMs: 50 }).sendOtp('+919000012345', '111111', 'Pragati'), (e: any) => e.code === 'sms_failed');
  clearTimeout(keepAlive);
  assert.ok(Date.now() - started < 2000);
});

test('a number without its country code is refused before anything is sent', async () => {
  const { f, calls } = fake({ body: { type: 'success' } });
  await assert.rejects(sender(f, []).sendOtp('12345', '111111', 'Pragati'), (e: any) => e.status === 400);
  assert.equal(calls.length, 0);
});
