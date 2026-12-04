import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { t, useLang } from '../i18n.ts';
import type { Community } from '../main.tsx';
import { brandLines } from '../main.tsx';
import { ErrorNote, useAction, useApi } from '../ui.tsx';

type DemoPerson = { name: string; role: string; phone: string };
type DemoPlace = { place: string; kind: 'site' | 'operator'; name: string; city: string | null };

export function SignIn({ community, onSignedIn }: { community: Community; onSignedIn: () => void }) {
  useLang();
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<{ id: string; devCode?: string } | null>(null);
  const [code, setCode] = useState('');
  const { busy, error, run, setError } = useAction();
  const people = useApi<DemoPerson[]>(community.isDemo ? '/api/public/demo-people' : null);
  const b = brandLines(community);

  const start = (number: string) => run(async () => {
    const r = await api.post('/api/auth/otp/start', { phone: number });
    setChallenge({ id: r.challengeId, devCode: r.devCode });
    setCode(community.isDemo && r.devCode ? r.devCode : '');
  });
  const send = (e: React.FormEvent) => { e.preventDefault(); start(phone); };
  const verify = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => { await api.post('/api/auth/otp/verify', { challengeId: challenge!.id, code }); onSignedIn(); });
  };
  const digits = phone.replace(/\D/g, '');

  return <div className="signin">
    <div className="hero">
      <div className="brand"><span className="mark" aria-hidden="true">{b.letter.toUpperCase()}</span>
        <span className="names"><span className="op">{b.top}</span><span className="site">{b.below}</span></span></div>
      <div className="platform-name">{community.kind === 'operator' ? 'Portfolio' : community.siteName ?? community.platformName}</div>
      <p>{community.kind === 'operator' ? 'Every site under contract, its service levels and renewals, in one place.'
        : 'The site\'s day, jobs, decisions and money, in one place, for everyone who lives, works or runs things here.'}</p>
      {community.operatorName && <p className="runs-on">Runs on Pragati Cloud</p>}
    </div>
    <div className="card"><div>
      {community.demoChooser && <DemoChooser />}
      {!challenge ? <form className="form" onSubmit={send}>
        <h2>{t('Sign in')}</h2>
        {community.isDemo && (people.data?.length ?? 0) > 0 && <div className="demo-picker">
          <p className="quiet">Demo with made-up people. Choose a role to sign in as them:</p>
          <div className="demo-roles">{people.data!.map(p => <button type="button" key={p.phone} disabled={busy}
            onClick={() => { setPhone(p.phone.slice(-10)); start(p.phone); }}>{p.role}<span>{p.name}</span></button>)}</div>
        </div>}
        <label className="field">{t('Mobile number')}
          <span className="phone-input"><span>+91</span>
            <input inputMode="tel" autoComplete="tel-national" value={phone} onChange={e => setPhone(e.target.value)}
              placeholder="98400 12345" required autoFocus={!community.isDemo} /></span>
          <span className="hint">Use the number your {community.kind === 'operator' ? 'company' : 'site office'} has for you. We'll send a 6-digit code by SMS.</span>
        </label>
        <ErrorNote error={error} />
        <button className="primary" disabled={busy || digits.length < 10}>{busy ? 'Sending…' : t('Send code')}</button>
      </form> : <form className="form" onSubmit={verify}>
        <h2>{t('Enter the 6-digit code')}</h2>
        <p className="quiet">If {digits.slice(-10, -5)} {digits.slice(-5)} has access, the code is on its way. It works for 5 minutes.</p>
        {challenge.devCode && <p className="note">{community.isDemo ? 'Demo: no SMS is sent. The code is' : 'Development mode: the code is'} {challenge.devCode}</p>}
        <input className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
          onChange={e => setCode(e.target.value.replace(/\D/g, ''))} aria-label="6-digit code" autoFocus />
        <ErrorNote error={error} />
        <button className="primary" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : t('Sign in')}</button>
        <button type="button" className="quiet-btn" onClick={() => { setChallenge(null); setError(null); }}>{t('Use a different number')}</button>
      </form>}
    </div></div>
  </div>;
}

// On the pilot's shared address: choose which demo to look at, a site or an operator's portfolio.
function DemoChooser() {
  const [data, setData] = useState<{ places: DemoPlace[]; current: string | null } | null>(null);
  useEffect(() => { api.get('/api/public/demo').then(setData).catch(() => setData(null)); }, []);
  if (!data || data.places.length < 2) return null;
  return <label className="field">Demo to look at
    <select value={data.current ?? ''} onChange={async e => { await api.post('/api/public/demo', { place: e.target.value }); location.href = '/'; }}>
      {data.places.map(p => <option key={p.place} value={p.place}>{p.kind === 'operator' ? `${p.name}: operator's portfolio` : `${p.name}${p.city ? `, ${p.city}` : ''}`}</option>)}
    </select>
    <span className="hint">Every name, number and amount in the demos is made up.</span>
  </label>;
}
