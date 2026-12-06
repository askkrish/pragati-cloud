// Settings, Integrations: what a community's administrator (settings.manage) sets on screen to
// connect Ask Pragathi (the Claude key), SMS (MSG91) and WhatsApp (Meta's Cloud API), which events
// send messages and by which channel, a test message, and the log of what was sent.
// Keys and tokens are stored encrypted (services/secrets.ts) and never sent back: the screen shows
// only their last four characters.
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { requestHost } from '../app.ts';
import { config } from '../config.ts';
import { many, one, type Tx } from '../db.ts';
import { fail } from '../errors.ts';
import { callClaude } from '../services/ai.ts';
import { checkWhatsApp, EVENT_KEYS, EVENTS, integrations, linkBase, mask, sendTest } from '../services/messaging.ts';
import { encryptSecret, hintOf } from '../services/secrets.ts';
import { siteBrand } from './community.ts';
import { z } from './z.ts';

const phone = z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/, 'Give the number with its country code, for example +919876543210');
// A key or token: absent keeps the saved one, null or an empty string removes it.
const secret = z.string().trim().max(600).nullable().optional();
const templateMap = z.object(Object.fromEntries([...EVENT_KEYS, 'test'].map(k =>
  [k, z.string().trim().max(120).optional()])) as Record<string, z.ZodOptional<z.ZodString>>).default({});

async function save(tx: Tx, provider: string, personId: string, b: { enabled: boolean; settings?: object; secret?: string | null }) {
  const keep = b.secret === undefined;
  const value = b.secret ? b.secret : null;
  await tx.query(`insert into app.integration_settings (provider, enabled, settings, secret, secret_hint, updated_by, updated_at)
      values ($1, $2, $3, $4, $5, $6, now())
    on conflict (tenant_id, provider) do update set enabled = excluded.enabled, settings = excluded.settings,
      secret = case when $7 then app.integration_settings.secret else excluded.secret end,
      secret_hint = case when $7 then app.integration_settings.secret_hint else excluded.secret_hint end,
      updated_by = excluded.updated_by, updated_at = now()`,
    [provider, b.enabled, JSON.stringify(b.settings ?? {}), value ? encryptSecret(value) : null, value ? hintOf(value) : null, personId, keep]);
}

export async function integrationRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  app.get('/api/integrations', async req => run.auth(req, async ({ tx, actor }) => {
    actor.require('settings.manage', null);
    const i = await integrations(tx);
    const meta = await many(tx, `select s.provider, s.updated_at as "updatedAt", p.full_name as "updatedBy" from app.integration_settings s
      left join app.people p on p.tenant_id = s.tenant_id and p.id = s.updated_by`);
    const who = (p: string) => { const m = meta.find(x => x.provider === p); return m ? { updatedAt: m.updatedAt, updatedBy: m.updatedBy } : {}; };
    const log = await many(tx, `select id, event, channel, phone, preview, status, error, attempts, created_at as "createdAt", sent_at as "sentAt"
      from app.message_outbox order by created_at desc limit 50`);
    const counts = await one(tx, `select count(*) filter (where status = 'sent')::int as sent, count(*) filter (where status = 'failed')::int as failed,
      count(*) filter (where status = 'queued')::int as queued from app.message_outbox where created_at > now() - interval '30 days'`);
    const t = (await one(tx, `select is_demo, assistant_enabled from app.tenants`))!;
    return {
      isDemo: t.is_demo,
      linkBase: linkBase(config.publicUrl, requestHost(req)),
      anthropic: { enabled: i.anthropic.enabled, saved: !!i.anthropic.key, hint: i.anthropic.hint, installationKey: !!config.ask.apiKey,
        assistantOn: t.assistant_enabled, model: config.ask.model, ...who('anthropic') },
      whatsapp: { enabled: i.whatsapp.enabled, saved: !!i.whatsapp.token, hint: i.whatsapp.hint, settings: i.whatsapp.cfg, ...who('whatsapp') },
      msg91: { enabled: i.msg91.enabled, saved: !!i.msg91.key, hint: i.msg91.hint, settings: i.msg91.cfg, installationSms: config.sms.provider, ...who('msg91') },
      events: Object.fromEntries(EVENT_KEYS.map(k => [k, i.events[k] ?? 'off'])),
      catalogue: Object.fromEntries(Object.entries(EVENTS).map(([k, e]) => [k, { label: e.label, to: e.to, params: e.params,
        sample: e.text((e.params as readonly string[]).map((_p, n) => `{{${n + 1}}}`)) }])),
      log: log.map(m => ({ ...m, phone: mask(m.phone) })), counts,
    };
  }));

  app.put('/api/integrations/anthropic', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('settings.manage', null);
    const b = z.object({ key: secret, enabled: z.boolean().default(true) }).parse(req.body);
    if (b.key && !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(b.key)) fail(400, 'That does not look like a Claude API key (it starts with sk-ant-).', 'invalid');
    await save(tx, 'anthropic', actor.personId, { enabled: b.enabled, secret: b.key === undefined ? undefined : b.key || null });
    await audit('integration.updated', 'integration', 'anthropic', b.key === undefined ? `Ask Pragathi key ${b.enabled ? 'in use' : 'not in use'}`
      : b.key ? 'Ask Pragathi key saved' : 'Ask Pragathi key removed', { enabled: b.enabled });
    return { ok: true };
  }));

  // A one-line question to Claude with the saved key, to show the key works.
  app.post('/api/integrations/anthropic/test', async req => {
    const key = await run.auth(req, async ({ tx, actor }) => {
      actor.require('settings.manage', null);
      const i = await integrations(tx);
      return i.anthropic.key || config.ask.apiKey;
    });
    if (!key) return { ok: false, detail: 'Save a key first.' };
    try {
      const r = await callClaude({ model: config.ask.model, max_tokens: 20, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] }, key);
      const text = (r.content ?? []).map((c: any) => c.text ?? '').join('').trim();
      return { ok: true, detail: `Claude answered "${text.slice(0, 40)}" (${config.ask.model})` };
    } catch (e) {
      return { ok: false, detail: (e as Error).message.includes('401') ? 'Anthropic refused the key (401). Check it and save it again.' : (e as Error).message };
    }
  });

  app.put('/api/integrations/whatsapp', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('settings.manage', null);
    const b = z.object({ enabled: z.boolean(), token: secret,
      phoneNumberId: z.string().trim().regex(/^\d{6,30}$/, 'The phone number ID is the long number from WhatsApp Manager, digits only').or(z.literal('')).default(''),
      language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'A language code such as en or ta').default('en'),
      signInTemplate: z.string().trim().max(120).default(''), signInButton: z.boolean().default(true),
      templates: templateMap, demoRecipient: phone.or(z.literal('')).default('') }).parse(req.body);
    if (b.enabled && !b.phoneNumberId) fail(400, 'Give the phone number ID before switching WhatsApp on.', 'invalid');
    const { token, enabled, ...settings } = b;
    await save(tx, 'whatsapp', actor.personId, { enabled, settings, secret: token === undefined ? undefined : token || null });
    await audit('integration.updated', 'integration', 'whatsapp', `WhatsApp ${enabled ? 'on' : 'off'}${token ? ', token saved' : token === null || token === '' ? ', token removed' : ''}`,
      { phoneNumberId: settings.phoneNumberId, templates: settings.templates });
    return { ok: true };
  }));

  app.post('/api/integrations/whatsapp/check', async req => run.auth(req, async ({ tx, actor }) => {
    actor.require('settings.manage', null);
    return checkWhatsApp(tx);
  }));

  app.put('/api/integrations/msg91', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('settings.manage', null);
    const b = z.object({ enabled: z.boolean(), key: secret,
      sender: z.string().trim().regex(/^[A-Z]{6}$/, 'The sender ID is six capital letters').or(z.literal('')).default(''),
      signInTemplateId: z.string().trim().max(60).default(''), templates: templateMap, demoRecipient: phone.or(z.literal('')).default('') }).parse(req.body);
    const { key, enabled, ...settings } = b;
    await save(tx, 'msg91', actor.personId, { enabled, settings, secret: key === undefined ? undefined : key || null });
    await audit('integration.updated', 'integration', 'msg91', `SMS ${enabled ? 'on' : 'off'}${key ? ', key saved' : key === null || key === '' ? ', key removed' : ''}`,
      { sender: settings.sender, signInTemplateId: settings.signInTemplateId, templates: settings.templates });
    return { ok: true };
  }));

  app.put('/api/integrations/events', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('settings.manage', null);
    const b = z.object({ events: z.object(Object.fromEntries(EVENT_KEYS.map(k => [k, z.enum(['whatsapp', 'sms', 'off']).default('off')]))) }).parse(req.body);
    await save(tx, 'messages', actor.personId, { enabled: true, settings: { events: b.events } });
    await audit('integration.updated', 'integration', 'messages', 'Which events send messages changed', { events: b.events });
    return { ok: true };
  }));

  // A test message now, to a number the administrator gives; kept in the log like any other.
  app.post('/api/integrations/test', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('settings.manage', null);
    const b = z.object({ channel: z.enum(['whatsapp', 'sms']), phone }).parse(req.body);
    const community = (await siteBrand(tx)).siteName ?? 'your community';
    const r = await sendTest(tx, b.channel, b.phone, community);
    await tx.query(`insert into app.message_outbox (event, channel, phone, params, preview, status, attempts, provider_ref, error, sent_at)
      values ('test', $1, $2, $3, $4, $5, 1, $6, $7, case when $5 = 'sent' then now() end)`,
      [b.channel, b.phone, JSON.stringify([community]), EVENTS.test.text([community]), r.ok ? 'sent' : 'failed', r.ok ? r.ref : null, r.ok ? null : r.error]);
    await audit('integration.tested', 'integration', b.channel, `Test ${b.channel === 'sms' ? 'SMS' : 'WhatsApp'} message to ${mask(b.phone)}: ${r.ok ? 'sent' : 'failed'}`);
    return r.ok ? { ok: true, detail: `Sent to ${mask(b.phone)}` } : { ok: false, detail: r.error };
  }));

  // Each person decides whether the community may message them on WhatsApp or by SMS.
  app.get('/api/me/messages', async req => run.auth(req, async ({ tx, actor }) =>
    ({ optOut: !!(await one(tx, `select messages_opt_out from app.people where id = $1`, [actor.personId]))?.messages_opt_out })));
  app.put('/api/me/messages', async req => run.auth(req, async ({ tx, actor, audit }) => {
    const b = z.object({ optOut: z.boolean() }).parse(req.body);
    await tx.query(`update app.people set messages_opt_out = $2 where id = $1`, [actor.personId, b.optOut]);
    await audit('person.messages', 'person', actor.personId, b.optOut ? 'Asked not to get WhatsApp or SMS messages' : 'Agreed to WhatsApp and SMS messages');
    return { optOut: b.optOut };
  }));
}
