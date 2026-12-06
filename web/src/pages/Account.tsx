// The person's own account: photo, background, text size and language.
import { useState } from 'react';
import { api, phoneDisplay } from '../api.ts';
import { setLang, t, useLang } from '../i18n.ts';
import { signOut, useApp } from '../main.tsx';
import { BACKGROUNDS, setBackground, setTextSize, useTheme } from '../theme.ts';
import { ErrorNote, Initials, PageHead, useAction, useApi } from '../ui.tsx';
import { TimeStrip } from './Homes.tsx';

// Photos are made small and square on the phone before upload; this also drops the camera's
// location and other details stored inside the original picture.
export async function squarePhoto(file: File, size = 320): Promise<File> {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('The photo could not be prepared.')), 'image/jpeg', 0.86));
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}

export function PhotoPicker({ name, photo, onSave, onRemove }: { name: string; photo: string | null; onSave: (fileId: string) => Promise<void>; onRemove: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  return <div className="photo-picker">
    <Initials name={name} photo={photo} size={96} />
    <div className="actions">
      <label className="button">{photo ? 'Change photo' : 'Add a photo'}
        <input type="file" accept="image/*" hidden disabled={busy} onChange={e => { const f = e.target.files?.[0]; if (f) run(async () => {
          const up = await api.upload('/api/files?purpose=avatar', await squarePhoto(f)); await onSave(up.id); }); e.target.value = ''; }} /></label>
      {photo && <button type="button" disabled={busy} onClick={() => run(onRemove)}>Remove photo</button>}
    </div>
    <ErrorNote error={error} />
  </div>;
}

export function Account() {
  const { me, community } = useApp();
  const lang = useLang();
  const [photo, setPhoto] = useState<string | null>(me.person.photo ?? null);
  return <>
    <PageHead title="Your account" />
    <section className="panel pad account">
      <PhotoPicker name={me.person.name} photo={photo}
        onSave={async id => { await api.put('/api/me/photo', { fileId: id }); setPhoto(id); }}
        onRemove={async () => { await api.put('/api/me/photo', { fileId: null }); setPhoto(null); }} />
      <p className="quiet small">Your photo is seen by people in {community.brandName} wherever your name appears, such as committee lists and approvals.</p>
      <dl className="facts">
        <div><dt>Name</dt><dd>{me.person.name}</dd></div>
        <div><dt>{t('Mobile number')}</dt><dd>{phoneDisplay(me.person.phone)}</dd></div>
        <div><dt>Roles</dt><dd>{me.roles.length ? me.roles.map(r => r.scope ? `${r.name}, ${r.scope}` : r.name).join('; ') : 'None'}</dd></div>
      </dl>
      <p className="quiet small">To change your name or number, ask your association office.</p>
    </section>
    <Appearance />
    <section className="panel pad">
      <h2>Language</h2>
      <div className="choice-row">{community.languages.map(l => <button key={l} aria-pressed={l === lang} onClick={() => setLang(l)}>
        {{ en: 'English', ta: 'தமிழ்', hi: 'हिंदी' }[l] ?? l}</button>)}</div>
      <p className="quiet small">Voice entry listens in the language chosen here.</p>
    </section>
    <MessagesChoice />
    <div className="actions"><button onClick={() => signOut()}>{t('Sign out')}</button></div>
  </>;
}

// Whether the community may send this person WhatsApp or SMS messages (visitors at the gate,
// notices, finished requests, polls). Sign-in codes always go.
function MessagesChoice() {
  const { data, reload } = useApi<{ optOut: boolean }>('/api/me/messages');
  const { busy, error, run } = useAction();
  if (!data) return null;
  return <section className="panel pad">
    <h2>{t('WhatsApp and SMS')}</h2>
    <label className="check"><input type="checkbox" checked={!data.optOut} disabled={busy}
      onChange={e => run(async () => { await api.put('/api/me/messages', { optOut: !e.target.checked }); reload(); })} />
      {t('Send me WhatsApp or SMS messages about visitors, notices, my requests and polls')}</label>
    <p className="quiet small">{t('Sign-in codes are always sent. Everything else still shows in the app.')}</p>
    <ErrorNote error={error} />
  </section>;
}

// Background and text size apply on this phone or computer only. Until a person chooses, the site's
// default applies: clean white unless the operator or the association set another.
function Appearance() {
  const { bg, size, chosen, siteDefault } = useTheme();
  return <section className="panel pad">
    <h2>Background</h2>
    <p className="quiet small">Applies on this device only. The site's default is {BACKGROUNDS.find(b => b.key === siteDefault)?.name.toLowerCase()}.</p>
    <div className="bg-picker" role="group" aria-label="Background">
      {BACKGROUNDS.map(b => <button key={b.key} aria-pressed={bg === b.key} onClick={() => setBackground(b.key === siteDefault ? null : b.key)}>
        <span className="swatch" style={{ background: b.swatch }} />{b.name}</button>)}
    </div>
    {chosen && <p><button className="quiet-btn" onClick={() => setBackground(null)}>Use the site's default</button></p>}
    <div className="preview" aria-label="How it looks">
      <div className="job-card"><span className="job-body"><span className="job-top"><span className="job-title">No power in the kitchen</span>
        <span className="job-left t-ok">3 h 32 m left</span></span><span className="job-meta">WO-2318 · Arun · Urgent</span></span>
        <TimeStrip clock={{ dueAt: '', totalMinutes: 240, minutesLeft: 212, usedPct: 12, state: 'ok' }} /></div>
      <div className="job-card"><span className="job-body"><span className="job-top"><span className="job-title">Corridor lights out</span>
        <span className="job-left t-risk">18 min left</span></span><span className="job-meta">WO-2321 · Tower B, floor 9</span></span>
        <TimeStrip clock={{ dueAt: '', totalMinutes: 240, minutesLeft: 18, usedPct: 92, state: 'risk' }} /></div>
    </div>
    <h2 style={{ marginTop: 18 }}>Text size</h2>
    <div className="choice-row">
      <button aria-pressed={size === 'standard'} onClick={() => setTextSize('standard')}>Standard</button>
      <button aria-pressed={size === 'large'} onClick={() => setTextSize('large')} style={{ fontSize: '1.15rem' }}>Large</button>
    </div>
  </section>;
}
