// WhatsApp and SMS for a community, set up on screen by its administrator (Settings, Integrations).
//
//   WhatsApp: Meta's WhatsApp Cloud API, with message templates approved in WhatsApp Manager.
//   SMS:      MSG91's Flow API, with DLT-registered templates (docs/sms-sign-in.md).
//
// Messages are written to app.message_outbox inside the change that causes them (a visitor at the
// gate, a notice, a finished request, the daily update, a poll), then sent once that change is saved:
// straight after the response, and by a sweep every minute for anything left. Each message's fate is
// kept: sent, failed (with the provider's reason) or skipped.
//
// Demo communities hold made-up people whose numbers may belong to someone real, so their messages
// go only to the one "demo number" the administrator gives, or nowhere.
import type pg from 'pg';
import { config } from '../config.ts';
import { many, one, withTenant, type Tx } from '../db.ts';
import { fail } from '../errors.ts';
import { decryptSecret } from './secrets.ts';

export const EVENTS = {
  visitor_waiting: { label: 'A visitor is waiting at the gate for a home', to: 'The people of that home',
    params: ['visitor', 'home', 'link'], text: (p: string[]) => `${p[0]} is at the gate for ${p[1]}. Allow or turn away: ${p[2]}` },
  notice: { label: 'A notice is published', to: 'Everyone the notice is for',
    params: ['community', 'title', 'link'], text: (p: string[]) => `New notice from ${p[0]}: ${p[1]}. Read it: ${p[2]}` },
  request_done: { label: 'A request is done', to: 'The person who raised it',
    params: ['ref', 'title', 'link'], text: (p: string[]) => `Your request ${p[0]} (${p[1]}) is done. How did we do? Rate it: ${p[2]}` },
  daily_update: { label: 'The site manager posts the daily update', to: 'The committee',
    params: ['community', 'day', 'link'], text: (p: string[]) => `The site manager's update for ${p[1]} at ${p[0]} is in: ${p[2]}` },
  poll: { label: 'A poll opens', to: 'Everyone the poll is for',
    params: ['community', 'question', 'link'], text: (p: string[]) => `${p[0]} asks: ${p[1]} Vote here: ${p[2]}` },
  test: { label: 'Test message', to: 'The number given',
    params: ['community'], text: (p: string[]) => `This is a test message from ${p[0]} on Pragati.` },
} as const;
export type MessageEvent = keyof typeof EVENTS;
export const EVENT_KEYS = Object.keys(EVENTS).filter(k => k !== 'test') as Exclude<MessageEvent, 'test'>[];
export type Channel = 'whatsapp' | 'sms';

type WhatsAppCfg = { phoneNumberId?: string; language?: string; signInTemplate?: string; signInButton?: boolean;
  templates?: Partial<Record<MessageEvent, string>>; demoRecipient?: string };
type Msg91Cfg = { sender?: string; signInTemplateId?: string; templates?: Partial<Record<MessageEvent, string>>; demoRecipient?: string };
export type Integrations = {
  anthropic: { enabled: boolean; key: string | null; hint: string | null };
  whatsapp: { enabled: boolean; token: string | null; hint: string | null; cfg: WhatsAppCfg };
  msg91: { enabled: boolean; key: string | null; hint: string | null; cfg: Msg91Cfg };
  events: Partial<Record<MessageEvent, Channel | 'off'>>;
};

export async function integrations(tx: Tx): Promise<Integrations> {
  const rows = await many(tx, `select provider, enabled, settings, secret, secret_hint from app.integration_settings`);
  const row = (p: string) => rows.find(r => r.provider === p);
  const a = row('anthropic'), w = row('whatsapp'), m = row('msg91'), e = row('messages');
  return {
    anthropic: { enabled: !!a?.enabled, key: decryptSecret(a?.secret), hint: a?.secret_hint ?? null },
    whatsapp: { enabled: !!w?.enabled, token: decryptSecret(w?.secret), hint: w?.secret_hint ?? null, cfg: w?.settings ?? {} },
    msg91: { enabled: !!m?.enabled, key: decryptSecret(m?.secret), hint: m?.secret_hint ?? null, cfg: m?.settings ?? {} },
    events: e?.settings?.events ?? {},
  };
}

// Whether a channel can send at all: switched on, with its key, and what every message needs.
export const whatsappReady = (i: Integrations) => i.whatsapp.enabled && !!i.whatsapp.token && !!i.whatsapp.cfg.phoneNumberId;
export const smsReady = (i: Integrations) => i.msg91.enabled && !!i.msg91.key;

// ------------------------------------------------------------------------------------ providers
export type Sent = { ok: true; ref: string | null } | { ok: false; error: string; retry: boolean };
type Fetch = typeof fetch;
let fetcher: Fetch = (...a) => fetch(...a);
export const setFetchForTests = (f: Fetch | null) => { fetcher = f ?? ((...a) => fetch(...a)); };
export const GRAPH = 'https://graph.facebook.com/v21.0';

export async function sendWhatsApp(token: string, cfg: WhatsAppCfg, to: string, template: string, params: string[],
  opts: { button?: string } = {}): Promise<Sent> {
  const components: any[] = params.length ? [{ type: 'body', parameters: params.map(text => ({ type: 'text', text: text.slice(0, 1000) })) }] : [];
  // An authentication (sign-in code) template carries a copy-code button that repeats the code.
  if (opts.button) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: opts.button }] });
  try {
    const res = await fetcher(`${GRAPH}/${encodeURIComponent(cfg.phoneNumberId ?? '')}/messages`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/^\+/, ''), type: 'template',
        template: { name: template, language: { code: cfg.language || 'en' }, ...(components.length ? { components } : {}) } }),
      signal: AbortSignal.timeout(10_000),
    });
    const body: any = await res.json().catch(() => null);
    if (res.ok && body?.messages?.[0]?.id) return { ok: true, ref: String(body.messages[0].id) };
    return { ok: false, error: `WhatsApp: ${String(body?.error?.message ?? `HTTP ${res.status}`).slice(0, 300)}`, retry: res.status >= 500 || res.status === 429 };
  } catch (e) {
    return { ok: false, error: `WhatsApp could not be reached (${netReason(e)})`, retry: true };
  }
}

export async function sendSms(authKey: string, cfg: Msg91Cfg, to: string, templateId: string, vars: Record<string, string>): Promise<Sent> {
  try {
    const res = await fetcher('https://control.msg91.com/api/v5/flow', {
      method: 'POST', headers: { authkey: authKey, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ template_id: templateId, short_url: '0', ...(cfg.sender ? { sender: cfg.sender } : {}),
        recipients: [{ mobiles: to.replace(/^\+/, ''), ...vars }] }),
      signal: AbortSignal.timeout(10_000),
    });
    const body: any = await res.json().catch(() => null);
    if (res.ok && body?.type === 'success') return { ok: true, ref: body?.message ? String(body.message) : null };
    return { ok: false, error: `SMS: ${String(body?.message ?? `HTTP ${res.status}`).slice(0, 300)}`, retry: res.status >= 500 };
  } catch (e) {
    return { ok: false, error: `MSG91 could not be reached (${netReason(e)})`, retry: true };
  }
}

// Why a provider could not be reached, in a word the administrator can pass on: a timeout, a name
// that did not resolve, a refused connection.
const netReason = (e: unknown) => {
  const err = e as Error & { cause?: { code?: string } };
  return err.name === 'TimeoutError' || err.name === 'AbortError' ? 'no answer within 10 seconds' : err.cause?.code ?? err.name;
};

// MSG91 templates name their variables ##var1##, ##var2##, … in the order of the event's values.
const smsVars = (params: string[]) => Object.fromEntries(params.map((p, i) => [`var${i + 1}`, p.slice(0, 30)]));

async function sendOne(i: Integrations, channel: Channel, event: MessageEvent, phone: string, params: string[]): Promise<Sent> {
  if (channel === 'whatsapp') {
    if (!whatsappReady(i)) return { ok: false, error: 'WhatsApp is not set up', retry: false };
    const template = i.whatsapp.cfg.templates?.[event];
    if (!template) return { ok: false, error: `No WhatsApp template is set for "${EVENTS[event].label}"`, retry: false };
    return sendWhatsApp(i.whatsapp.token!, i.whatsapp.cfg, phone, template, params);
  }
  if (!smsReady(i)) return { ok: false, error: 'SMS is not set up', retry: false };
  const templateId = i.msg91.cfg.templates?.[event];
  if (!templateId) return { ok: false, error: `No SMS template is set for "${EVENTS[event].label}"`, retry: false };
  return sendSms(i.msg91.key!, i.msg91.cfg, phone, templateId, smsVars(params));
}

// ------------------------------------------------------------------------------------ sign-in codes
// A real community's own WhatsApp or SMS, when set up; otherwise (null) the installation's SMS sender.
// The settings are read inside the sign-in transaction and the message sent after it ends.
export async function sendSignInCode(i: Integrations, phone: string, code: string, platform: string): Promise<'whatsapp' | 'sms' | null> {
  if (whatsappReady(i) && i.whatsapp.cfg.signInTemplate) {
    const r = await sendWhatsApp(i.whatsapp.token!, i.whatsapp.cfg, phone, i.whatsapp.cfg.signInTemplate, [code],
      { button: i.whatsapp.cfg.signInButton === false ? undefined : code });
    if (r.ok) return 'whatsapp';
    console.error(`[messages] WhatsApp sign-in code not sent to ${mask(phone)}: ${r.error}`);
  }
  if (smsReady(i) && i.msg91.cfg.signInTemplateId) {
    const r = await sendSms(i.msg91.key!, i.msg91.cfg, phone, i.msg91.cfg.signInTemplateId, { otp: code, platform: platform.slice(0, 30) });
    if (r.ok) return 'sms';
    console.error(`[messages] SMS sign-in code not sent to ${mask(phone)}: ${r.error}`);
    fail(502, 'The sign-in code could not be sent just now. Please try again in a minute.', 'sms_failed');
  }
  return null;
}
export const mask = (phone: string) => `${phone.slice(0, 5)}*****${phone.slice(-2)}`;

// ------------------------------------------------------------------------------------ the outbox
const pending = new Set<string>();
export const takePending = (tenantId: string) => pending.delete(tenantId);

export type Recipient = { personId?: string | null; phone?: string | null };

// Queues one event's message to each recipient, by the channel the community chose for that event.
// Nothing is queued when the event is off or its channel is not set up. Returns how many were queued.
export async function queueMessages(tx: Tx, event: Exclude<MessageEvent, 'test'>, recipients: Recipient[], params: string[]) {
  const i = await integrations(tx);
  const channel = i.events[event];
  if (!channel || channel === 'off') return 0;
  if (channel === 'whatsapp' ? !whatsappReady(i) : !smsReady(i)) return 0;
  const t = (await one(tx, `select id, is_demo from app.tenants`))!;
  let list: { personId: string | null; phone: string }[];
  if (t.is_demo) {
    // Made-up people: only the administrator's demo number gets a copy, once.
    const demo = (channel === 'whatsapp' ? i.whatsapp.cfg.demoRecipient : i.msg91.cfg.demoRecipient) ?? '';
    if (!/^\+[1-9][0-9]{7,14}$/.test(demo) || !recipients.length) return 0;
    list = [{ personId: null, phone: demo }];
  } else {
    const ids = recipients.map(r => r.personId).filter((x): x is string => !!x);
    const people = ids.length ? await many(tx, `select id, phone_e164 from app.people where id = any ($1::uuid[]) and archived_at is null
      and not messages_opt_out and phone_e164 is not null`, [ids]) : [];
    const seen = new Set<string>();
    list = [];
    for (const r of recipients) {
      const phone = r.personId ? people.find(p => p.id === r.personId)?.phone_e164 : r.phone;
      if (!phone || seen.has(phone) || (r.personId && !people.some(p => p.id === r.personId))) continue;
      seen.add(phone); list.push({ personId: r.personId ?? null, phone });
    }
    list = list.slice(0, 2000);
  }
  const preview = EVENTS[event].text(params).slice(0, 1000);
  for (const r of list) {
    await tx.query(`insert into app.message_outbox (event, channel, person_id, phone, params, preview) values ($1, $2, $3, $4, $5, $6)`,
      [event, channel, r.personId, r.phone, JSON.stringify(params), preview]);
  }
  if (list.length) pending.add(t.id);
  return list.length;
}

// Sends what is queued for one community, a batch at a time; rows are locked so two app instances
// never send the same message.
export async function deliverQueued(pool: pg.Pool, tenantId: string, batch = 25): Promise<number> {
  return withTenant(pool, tenantId, async tx => {
    const rows = await many(tx, `select id, event, channel, phone, params, attempts from app.message_outbox
      where status = 'queued' order by created_at limit $1 for update skip locked`, [batch]);
    if (!rows.length) return 0;
    const i = await integrations(tx);
    for (const m of rows) {
      const r = await sendOne(i, m.channel, m.event, m.phone, m.params);
      if (r.ok) await tx.query(`update app.message_outbox set status = 'sent', sent_at = now(), provider_ref = $2, attempts = attempts + 1, error = null where id = $1`, [m.id, r.ref]);
      else if (r.retry && m.attempts < 2) await tx.query(`update app.message_outbox set attempts = attempts + 1, error = $2 where id = $1`, [m.id, r.error]);
      else await tx.query(`update app.message_outbox set status = 'failed', attempts = attempts + 1, error = $2 where id = $1`, [m.id, r.error]);
    }
    return rows.length;
  });
}

export function kick(pool: pg.Pool, tenantId: string) {
  setTimeout(() => { deliverQueued(pool, tenantId).catch(e => console.error('[messages] sending failed:', (e as Error).message)); }, 50).unref();
}

// Every minute, each active community's leftovers (a retry after a provider's hiccup, or an instance
// that stopped before sending).
export function startMessageWorker(pool: pg.Pool) {
  let busy = false;
  return setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const ids = (await pool.query(`select app.active_tenant_ids() as id`)).rows.map(r => r.id as string);
      for (const id of ids) await deliverQueued(pool, id).catch(e => console.error('[messages]', (e as Error).message));
    } catch (e) {
      console.error('[messages] sweep failed:', (e as Error).message);
    } finally { busy = false; }
  }, 60_000).unref();
}

// A test message straight away, not through the outbox, to a number the administrator types.
export async function sendTest(tx: Tx, channel: Channel, phone: string, community: string): Promise<Sent> {
  const i = await integrations(tx);
  if (channel === 'whatsapp') {
    if (!whatsappReady(i)) return { ok: false, error: 'Save the WhatsApp token and phone number ID first, and switch WhatsApp on.', retry: false };
    const template = i.whatsapp.cfg.templates?.test || 'hello_world';
    return sendWhatsApp(i.whatsapp.token!, { ...i.whatsapp.cfg, language: template === 'hello_world' ? 'en_US' : i.whatsapp.cfg.language },
      phone, template, template === 'hello_world' ? [] : [community]);
  }
  if (!smsReady(i)) return { ok: false, error: 'Save the MSG91 key first, and switch SMS on.', retry: false };
  if (i.msg91.cfg.templates?.test) return sendSms(i.msg91.key!, i.msg91.cfg, phone, i.msg91.cfg.templates.test, smsVars([community]));
  if (i.msg91.cfg.signInTemplateId) return sendSms(i.msg91.key!, i.msg91.cfg, phone, i.msg91.cfg.signInTemplateId, { otp: '123456', platform: community.slice(0, 30) });
  return { ok: false, error: 'Set the sign-in template ID (or a test template) first.', retry: false };
}

// Checks the WhatsApp token and phone number ID by reading the number's display name from Meta.
export async function checkWhatsApp(tx: Tx): Promise<{ ok: boolean; detail: string }> {
  const i = await integrations(tx);
  if (!i.whatsapp.token || !i.whatsapp.cfg.phoneNumberId) return { ok: false, detail: 'Save the token and the phone number ID first.' };
  try {
    const res = await fetcher(`${GRAPH}/${encodeURIComponent(i.whatsapp.cfg.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`, {
      headers: { authorization: `Bearer ${i.whatsapp.token}` }, signal: AbortSignal.timeout(10_000) });
    const b: any = await res.json().catch(() => null);
    if (res.ok && b?.display_phone_number) return { ok: true, detail: `${b.verified_name ?? 'WhatsApp number'} (${b.display_phone_number})${b.quality_rating ? `, quality ${b.quality_rating}` : ''}` };
    return { ok: false, detail: String(b?.error?.message ?? `Meta answered HTTP ${res.status}`).slice(0, 300) };
  } catch (e) {
    return { ok: false, detail: `Meta could not be reached (${netReason(e)})` };
  }
}

// The address for links in messages.
// Links in messages: a community reached at its own address links there; the shared demo address
// (which opens a community by the visitor's choice) links through the installation's public address.
export function linkBase(configured: string, host: string) {
  const shared = !host || host === config.demoHost || host.endsWith('.azurecontainerapps.io');
  if (shared && configured) return configured;
  return host.endsWith('.localhost') || host === 'localhost' ? `http://${host}:${config.port}` : `https://${host}`;
}

// Who a notice or poll reaches by message: the people of the homes in its place (owners only, for
// the owners), or the committee. Staff see notices on their screens.
export async function peopleFor(tx: Tx, audience: string, scopeNodeId: string | null): Promise<Recipient[]> {
  if (audience === 'committee') return (await many(tx, `select distinct person_id from app.committee_seats where ends_on is null`))
    .map(r => ({ personId: r.person_id }));
  if (audience !== 'everyone' && audience !== 'owners') return [];
  const rows = await many(tx, `select distinct x.person_id from (
      select o.person_id, o.unit_id from app.ownerships o where o.ends_on is null
      union select c.person_id, c.unit_id from app.occupancies c where c.ends_on is null and $2 = 'everyone') x
    join app.units u on u.tenant_id = (select app.current_tenant()) and u.id = x.unit_id and u.archived_at is null
    join app.property_nodes n on n.tenant_id = u.tenant_id and n.id = u.node_id
    where $1::uuid is null or n.id = $1 or $1 = any (n.ancestor_ids)`, [scopeNodeId, audience]);
  return rows.map(r => ({ personId: r.person_id }));
}
