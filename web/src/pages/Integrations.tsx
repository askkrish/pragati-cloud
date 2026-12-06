// Settings, Integrations: the Claude key for Ask Pragathi, WhatsApp and SMS, which events send a
// message, a test message and the log. Keys and tokens are typed here once; the server keeps them
// encrypted and only ever shows their last four characters.
import { useEffect, useState } from 'react';
import { api, phoneDisplay } from '../api.ts';
import { t } from '../i18n.ts';
import { useApp } from '../main.tsx';
import { ErrorNote, Loading, PageHead, useAction, useApi } from '../ui.tsx';

const when = (d: string | null) => d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';

function SavedLine({ x, what }: { x: any; what: string }) {
  if (!x.saved) return <p className="hint">No {what} saved yet.</p>;
  return <p className="hint">{what.charAt(0).toUpperCase() + what.slice(1)} ending <b>{x.hint}</b> saved
    {x.updatedBy ? ` by ${x.updatedBy}` : ''}{x.updatedAt ? `, ${when(x.updatedAt)}` : ''}.</p>;
}

function Result({ r }: { r: { ok: boolean; detail: string } | null }) {
  if (!r) return null;
  return <p className={`note ${r.ok ? 'ok' : 'error'}`} role="status">{r.detail}</p>;
}

function SecretInput({ label, value, onChange, saved, placeholder, hint }:
  { label: string; value: string; onChange: (v: string) => void; saved: boolean; placeholder: string; hint?: string }) {
  return <label className="field">{label}
    <input type="password" autoComplete="off" spellCheck={false} value={value} placeholder={saved ? 'Leave empty to keep the saved one' : placeholder}
      onChange={e => onChange(e.target.value)} />
    {hint && <span className="hint">{hint}</span>}</label>;
}

function Claude({ d, reload }: { d: any; reload: () => void }) {
  const { refreshCommunity } = useApp();
  const [key, setKey] = useState('');
  const [enabled, setEnabled] = useState<boolean>(d.enabled || !d.saved);
  const [res, setRes] = useState<{ ok: boolean; detail: string } | null>(null);
  const { busy, error, run } = useAction();
  const save = (remove = false) => run(async () => {
    setRes(null);
    await api.put('/api/integrations/anthropic', { enabled, ...(remove ? { key: null } : key.trim() ? { key: key.trim() } : {}) });
    // A first key switches the assistant on for everyone; it can be switched off below.
    if (!remove && key.trim() && !d.assistantOn) await api.patch('/api/ask/settings', { enabled: true });
    setKey(''); reload(); refreshCommunity();
    setRes({ ok: true, detail: remove ? 'Key removed.' : 'Saved.' });
  });
  const switchAssistant = (on: boolean) => run(async () => { await api.patch('/api/ask/settings', { enabled: on }); reload(); refreshCommunity(); });
  return <section className="panel pad integration">
    <div className="int-head"><h2>Ask Pragathi</h2><span className={`tag ${d.saved && d.enabled ? 'approved' : ''}`}>{d.saved && d.enabled ? 'Connected' : d.installationKey ? 'Using the platform\'s key' : 'Not connected'}</span></div>
    <p className="quiet">Ask Pragathi answers questions about your community in plain words, and reads bills and quotes you upload. It runs on Claude, by Anthropic.
      Paste a key from console.anthropic.com; your community is billed by Anthropic for what it uses.</p>
    <label className="check"><input type="checkbox" checked={d.assistantOn} disabled={busy} onChange={e => switchAssistant(e.target.checked)} />
      Ask Pragathi is on for everyone in this community</label>
    <SecretInput label="Claude API key" value={key} onChange={setKey} saved={d.saved} placeholder="sk-ant-…" />
    <SavedLine x={d} what="key" />
    <label className="check"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />Use this community's own key</label>
    {d.installationKey ? <p className="hint">Without a key of your own, the platform's key is used.</p>
      : d.assistantOn && !(d.saved && d.enabled) && <p className="note">Save a key for Ask Pragathi to answer; until then people see that it is not ready.</p>}
    <ErrorNote error={error} /><Result r={res} />
    <div className="actions">
      <button className="primary" disabled={busy} onClick={() => save()}>Save</button>
      <button disabled={busy || (!d.saved && !d.installationKey)} onClick={() => run(async () => setRes(await api.post('/api/integrations/anthropic/test')))}>Test the key</button>
      {d.saved && <button className="quiet-btn" disabled={busy} onClick={() => save(true)}>Remove the key</button>}
    </div>
  </section>;
}

function TemplateNames({ events, catalogue, value, onChange, what }:
  { events: string[]; catalogue: any; value: Record<string, string>; onChange: (v: Record<string, string>) => void; what: string }) {
  return <details className="templates">
    <summary>{what} for each message ({events.filter(k => value[k]).length} of {events.length} set)</summary>
    {events.map(k => <label key={k} className="field">{catalogue[k].label}
      <input value={value[k] ?? ''} maxLength={120} onChange={e => onChange({ ...value, [k]: e.target.value })} />
      <span className="hint">Sample: {catalogue[k].sample}</span></label>)}
  </details>;
}

function WhatsApp({ d, all, reload }: { d: any; all: any; reload: () => void }) {
  const s = d.settings ?? {};
  const [f, setF] = useState({ enabled: d.enabled, token: '', phoneNumberId: s.phoneNumberId ?? '', language: s.language ?? 'en',
    signInTemplate: s.signInTemplate ?? '', signInButton: s.signInButton ?? true, templates: s.templates ?? {}, demoRecipient: s.demoRecipient ?? '' });
  const [res, setRes] = useState<{ ok: boolean; detail: string } | null>(null);
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    setRes(null);
    const { token, ...rest } = f;
    await api.put('/api/integrations/whatsapp', { ...rest, ...(token.trim() ? { token: token.trim() } : {}) });
    setF({ ...f, token: '' }); reload(); setRes({ ok: true, detail: 'Saved.' });
  });
  return <section className="panel pad integration">
    <div className="int-head"><h2>WhatsApp</h2><span className={`tag ${d.enabled && d.saved ? 'approved' : ''}`}>{d.enabled && d.saved ? 'On' : 'Off'}</span></div>
    <p className="quiet">Messages go from your community's WhatsApp Business number through Meta's WhatsApp Cloud API. Each message needs a template
      approved in WhatsApp Manager; give each template's name below.</p>
    <label className="check"><input type="checkbox" checked={f.enabled} onChange={e => setF({ ...f, enabled: e.target.checked })} />Send messages by WhatsApp</label>
    <div className="two">
      <SecretInput label="Access token" value={f.token} onChange={v => setF({ ...f, token: v })} saved={d.saved} placeholder="A permanent system-user token"
        hint="From Meta Business settings, a system user with whatsapp_business_messaging." />
      <label className="field">Phone number ID<input inputMode="numeric" value={f.phoneNumberId} onChange={e => setF({ ...f, phoneNumberId: e.target.value.trim() })} />
        <span className="hint">The long number under WhatsApp Manager, Phone numbers.</span></label>
      <label className="field">Template language<input value={f.language} maxLength={5} style={{ maxWidth: 120 }} onChange={e => setF({ ...f, language: e.target.value.trim() })} />
        <span className="hint">en, en_US or ta, as the templates were approved.</span></label>
      <label className="field">Sign-in code template<input value={f.signInTemplate} onChange={e => setF({ ...f, signInTemplate: e.target.value })} />
        <span className="hint">An authentication template. Empty: codes go by SMS.</span></label>
    </div>
    <SavedLine x={d} what="token" />
    <label className="check"><input type="checkbox" checked={f.signInButton} onChange={e => setF({ ...f, signInButton: e.target.checked })} />The sign-in template has a copy-code button</label>
    <TemplateNames events={Object.keys(all.events)} catalogue={all.catalogue} value={f.templates} onChange={v => setF({ ...f, templates: v })} what="Template name" />
    {all.isDemo && <label className="field">Test number for this demo<input value={f.demoRecipient} placeholder="+91…" onChange={e => setF({ ...f, demoRecipient: e.target.value.trim() })} />
      <span className="hint">This is a demo community: every message goes to this one number, never to the made-up residents.</span></label>}
    <ErrorNote error={error} /><Result r={res} />
    <div className="actions">
      <button className="primary" disabled={busy} onClick={save}>Save</button>
      <button disabled={busy || !d.saved} onClick={() => run(async () => setRes(await api.post('/api/integrations/whatsapp/check')))}>Check the connection</button>
    </div>
  </section>;
}

function Sms({ d, all, reload }: { d: any; all: any; reload: () => void }) {
  const s = d.settings ?? {};
  const [f, setF] = useState({ enabled: d.enabled, key: '', sender: s.sender ?? '', signInTemplateId: s.signInTemplateId ?? '', templates: s.templates ?? {},
    demoRecipient: s.demoRecipient ?? '' });
  const [res, setRes] = useState<{ ok: boolean; detail: string } | null>(null);
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    setRes(null);
    const { key, ...rest } = f;
    await api.put('/api/integrations/msg91', { ...rest, ...(key.trim() ? { key: key.trim() } : {}) });
    setF({ ...f, key: '' }); reload(); setRes({ ok: true, detail: 'Saved.' });
  });
  return <section className="panel pad integration">
    <div className="int-head"><h2>SMS</h2><span className={`tag ${d.enabled && d.saved ? 'approved' : ''}`}>{d.enabled && d.saved ? 'On' : 'Off'}</span></div>
    <p className="quiet">Text messages go through MSG91, using templates registered on India's DLT portal. Give each template's MSG91 ID below.</p>
    <label className="check"><input type="checkbox" checked={f.enabled} onChange={e => setF({ ...f, enabled: e.target.checked })} />Send messages by SMS</label>
    <div className="two">
      <SecretInput label="MSG91 auth key" value={f.key} onChange={v => setF({ ...f, key: v })} saved={d.saved} placeholder="From MSG91, API keys" />
      <label className="field">Sender ID<input value={f.sender} maxLength={6} style={{ maxWidth: 140 }} onChange={e => setF({ ...f, sender: e.target.value.toUpperCase().trim() })} />
        <span className="hint">Six capital letters, approved on DLT.</span></label>
      <label className="field">Sign-in code template ID<input value={f.signInTemplateId} onChange={e => setF({ ...f, signInTemplateId: e.target.value.trim() })} />
        <span className="hint">Empty: the platform's own SMS sender is used for codes.</span></label>
    </div>
    <SavedLine x={d} what="key" />
    <TemplateNames events={Object.keys(all.events)} catalogue={all.catalogue} value={f.templates} onChange={v => setF({ ...f, templates: v })} what="Template ID" />
    {all.isDemo && <label className="field">Test number for this demo<input value={f.demoRecipient} placeholder="+91…" onChange={e => setF({ ...f, demoRecipient: e.target.value.trim() })} />
      <span className="hint">Every SMS from this demo goes to this one number only.</span></label>}
    <ErrorNote error={error} /><Result r={res} />
    <div className="actions"><button className="primary" disabled={busy} onClick={save}>Save</button></div>
  </section>;
}

function Events({ all, reload }: { all: any; reload: () => void }) {
  const [ev, setEv] = useState<Record<string, string>>(all.events);
  const [res, setRes] = useState<{ ok: boolean; detail: string } | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => setEv(all.events), [all.events]);
  const ready = { whatsapp: all.whatsapp.enabled && all.whatsapp.saved, sms: all.msg91.enabled && all.msg91.saved };
  return <section className="panel pad integration">
    <h2>What sends a message</h2>
    <p className="quiet">Choose, for each event, whether people hear about it on WhatsApp, by SMS or not at all. Everything still shows in the app.</p>
    <ul className="event-list">{Object.keys(ev).map(k => <li key={k}>
      <div><b>{all.catalogue[k].label}</b><br /><span className="quiet">To {all.catalogue[k].to.charAt(0).toLowerCase() + all.catalogue[k].to.slice(1)}</span>
        <br /><span className="faint">{all.catalogue[k].sample}</span></div>
      <select aria-label={`Send "${all.catalogue[k].label}" by`} value={ev[k]} onChange={e => setEv({ ...ev, [k]: e.target.value })}>
        <option value="off">Don't send</option>
        <option value="whatsapp">WhatsApp{ready.whatsapp ? '' : ' (not set up)'}</option>
        <option value="sms">SMS{ready.sms ? '' : ' (not set up)'}</option>
      </select></li>)}</ul>
    <ErrorNote error={error} /><Result r={res} />
    <div className="actions"><button className="primary" disabled={busy} onClick={() => run(async () => {
      await api.put('/api/integrations/events', { events: ev }); reload(); setRes({ ok: true, detail: 'Saved.' }); })}>Save</button></div>
  </section>;
}

function TestAndLog({ all, reload }: { all: any; reload: () => void }) {
  const [phone, setPhone] = useState('+91');
  const [channel, setChannel] = useState<'whatsapp' | 'sms'>(all.whatsapp.saved ? 'whatsapp' : 'sms');
  const [res, setRes] = useState<{ ok: boolean; detail: string } | null>(null);
  const { busy, error, run } = useAction();
  return <section className="panel pad integration">
    <h2>Send a test message</h2>
    <div className="two">
      <label className="field">To<input value={phone} inputMode="tel" onChange={e => setPhone(e.target.value.replace(/[^\d+]/g, ''))} /></label>
      <label className="field">By<select value={channel} onChange={e => setChannel(e.target.value as any)}>
        <option value="whatsapp">WhatsApp</option><option value="sms">SMS</option></select></label>
    </div>
    <ErrorNote error={error} /><Result r={res} />
    <div className="actions"><button disabled={busy || phone.length < 10} onClick={() => run(async () => {
      setRes(await api.post('/api/integrations/test', { channel, phone })); reload(); })}>Send the test</button></div>

    <h2 style={{ marginTop: 24 }}>Messages sent</h2>
    <p className="quiet">Last 30 days: {all.counts.sent} sent, {all.counts.failed} failed{all.counts.queued ? `, ${all.counts.queued} waiting` : ''}.</p>
    {all.log.length === 0 ? <p className="faint">No messages yet. They appear here as events send them.</p> :
      <div className="table-wrap"><table className="table">
        <thead><tr><th>When</th><th>Message</th><th>To</th><th>Status</th></tr></thead>
        <tbody>{all.log.map((m: any) => <tr key={m.id}>
          <td>{when(m.createdAt)}</td>
          <td>{m.preview}<br /><span className="faint">{m.channel === 'sms' ? 'SMS' : 'WhatsApp'}</span></td>
          <td>{phoneDisplay(m.phone)}</td>
          <td><span className={`tag ${m.status === 'sent' ? 'approved' : m.status === 'failed' ? 'rejected' : m.status === 'queued' ? 'pending' : ''}`}>
            {m.status === 'sent' ? 'Sent' : m.status === 'failed' ? 'Failed' : m.status === 'queued' ? 'Waiting' : 'Skipped'}</span>
            {m.error && <><br /><span className="faint">{m.error}</span></>}</td></tr>)}</tbody>
      </table></div>}
  </section>;
}

export function IntegrationsPage() {
  const { data, loading, error, reload } = useApi('/api/integrations');
  if (loading && !data) return <Loading />;
  if (!data) return <ErrorNote error={error} />;
  return <>
    <PageHead title={t('Integrations')} crumbs={[{ to: '/more', label: t('More') }]} />
    <p className="quiet" style={{ maxWidth: "70ch" }}>Connect the assistant, WhatsApp and SMS. Keys are kept encrypted and are never shown again after you save them.</p>
    {data.isDemo && <p className="note">This is a demo community with made-up people. Messages go only to the test number you give under WhatsApp or SMS.</p>}
    <div className="integrations">
      <Claude d={data.anthropic} reload={reload} />
      <WhatsApp d={data.whatsapp} all={data} reload={reload} />
      <Sms d={data.msg91} all={data} reload={reload} />
      <Events all={data} reload={reload} />
      <TestAndLog all={data} reload={reload} />
    </div>
    <p className="faint">Anyone can stop these messages for themselves under Your account.</p>
  </>;
}
