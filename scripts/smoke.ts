// After each deploy: signs in to the demo community the way a visitor does (the demo shows its
// code on screen) and checks that each area answers. Demo data only; nothing is changed.
//   npx tsx scripts/smoke.ts https://<app address>
const base = (process.argv[2] ?? '').replace(/\/$/, '');
if (!base) throw new Error('Pass the app address.');
const phone = process.env.SMOKE_PHONE ?? '+919000030001'; // the demo secretary
// Cookies by name: the session, and on the shared demo address the demo the visitor chose.
const jar = new Map<string, string>();
let cookie = '';
const syncCookie = () => { cookie = [...jar].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; '); };

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-pragati': '1', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  for (const set of res.headers.getSetCookie()) {
    const [pair, ...attrs] = set.split(';');
    const i = pair.indexOf('=');
    const expired = attrs.some(a => /expires=thu, 01 jan 1970/i.test(a.trim()) || /max-age=0/i.test(a.trim()));
    jar.set(pair.slice(0, i).trim(), expired ? '' : pair.slice(i + 1).trim());
  }
  syncCookie();
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, type: res.headers.get('content-type') ?? '' };
}

const results: [string, boolean, string][] = [];
async function check(name: string, fn: () => Promise<string | true>) {
  try { const r = await fn(); results.push([name, r === true, r === true ? '' : r]); }
  catch (e) { results.push([name, false, (e as Error).message]); }
}

// The shared demo address opens the Riverside Commons campus; the long-standing checks below run on
// Palm Meadows, so choose it first. The campus and the operator's portfolio are checked at the end.
const demos = await call('GET', '/api/public/demo');
const hasDemos = demos.status === 200;
if (hasDemos) await call('POST', '/api/public/demo', { place: 'site:palm-meadows' });
const pub = await call('GET', '/api/public/community');
if (!pub.json?.isDemo) { console.log('Not a demo community at this address; skipping the signed-in checks.'); process.exit(0); }
const start = await call('POST', '/api/auth/otp/start', { phone });
if (!start.json?.devCode) { console.log(`Could not get a demo code (${start.status}: ${start.json?.error ?? start.text.slice(0, 120)}); skipping.`); process.exit(0); }
const verify = await call('POST', '/api/auth/otp/verify', { challengeId: start.json.challengeId, code: start.json.devCode });
if (verify.status !== 200) throw new Error(`Sign-in failed: ${verify.status}`);

const ok = (r: { status: number }) => r.status === 200 ? true as const : `HTTP ${r.status}`;
const list = (r: any, min = 1) => r.status !== 200 ? `HTTP ${r.status}` : (Array.isArray(r.json) ? r.json.length : 0) >= min ? true as const : 'empty';
await check('Home and me', async () => ok(await call('GET', '/api/me')));
await check('Today\'s checks', async () => { const r = await call('GET', '/api/ops/today'); return r.status === 200 && r.json.rows.length ? true : `HTTP ${r.status}`; });
await check('Work orders', async () => list(await call('GET', '/api/work?view=open')));
await check('Approvals', async () => list(await call('GET', '/api/approvals?status=all')));
await check('Vendors', async () => list(await call('GET', '/api/vendors')));
await check('Money overview', async () => ok(await call('GET', '/api/finance/overview')));
await check('Trial balance balances', async () => { const r = await call('GET', '/api/finance/reports/trial'); return r.status === 200 && r.json.totals.debit === r.json.totals.credit ? true : 'out of balance'; });
await check('Vouchers', async () => list(await call('GET', '/api/finance/vouchers?state=all')));
await check('Notices', async () => list(await call('GET', '/api/notices')));
await check('Records library', async () => list(await call('GET', '/api/documents')));
await check('Weekly pack', async () => ok(await call('GET', '/api/packs/weekly')));
await check('End-of-day summary', async () => { const r = await call('GET', '/api/packs/weekly?days=1'); return r.status === 200 && r.json.days === 1 ? true : `HTTP ${r.status}`; });
await check('AGM pack', async () => { const r = await call('GET', '/api/packs/annual'); return r.status === 200 && r.json.label ? true : `HTTP ${r.status}`; });
await check('Owners\' update', async () => ok(await call('GET', '/api/packs/owners')));
await check('Search', async () => { const r = await call('GET', '/api/search?q=lift'); return r.status === 200 && Object.keys(r.json.groups).length ? true : `HTTP ${r.status}`; });
await check('Project delivery', async () => {
  const w = await call('GET', '/api/work?view=open&q=Rainwater');
  if (!w.json?.length) return 'no demo project';
  const d = await call('GET', `/api/work/${w.json[0].id}/delivery`);
  return d.status === 200 && d.json.contract?.committed_paise > 0 ? true : `HTTP ${d.status}`;
});
await check('Asset service log', async () => {
  const a = (await call('GET', '/api/assets')).json?.find((x: any) => /Sky B lifts/.test(x.name));
  if (!a) return 'no demo asset';
  const r = await call('GET', `/api/assets/${a.id}`);
  return r.status === 200 && r.json.services.length ? true : 'no services';
});
await check('Handovers waiting', async () => list(await call('GET', '/api/handovers/mine')));
await check('Notice templates', async () => list(await call('GET', '/api/notice-templates')));
await check('Assistant status', async () => { const r = await call('GET', '/api/ask/status'); return r.status === 200 ? true : `HTTP ${r.status}`; });
await check('Document reading status', async () => ok(await call('GET', '/api/read/status')));
await check('Paper registers', async () => ok(await call('GET', '/api/register-imports')));
await check('Home screen settings', async () => { const r = await call('GET', '/api/me/settings'); return r.status === 200 && Array.isArray(r.json.homeLayout) ? true : `HTTP ${r.status}`; });
await check('Profile photo field', async () => { const r = await call('GET', '/api/me'); return r.status === 200 && 'photo' in r.json.person ? true : 'missing'; });
await check('App manifest', async () => { const r = await call('GET', '/manifest.webmanifest'); return r.status === 200 && r.json?.name ? true : `HTTP ${r.status}`; });
await check('Service worker', async () => { const r = await call('GET', '/sw.js'); return r.status === 200 && /pragati-shell/.test(r.text) ? true : `HTTP ${r.status}`; });
await check('Signed out cannot read', async () => {
  const c = cookie; cookie = [...jar].filter(([k, v]) => v && k !== 'pragati_session').map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + '/api/me', { headers: cookie ? { cookie } : {} }); cookie = c;
  return r.status === 401 ? true : `HTTP ${r.status}`;
});
await call('POST', '/api/auth/signout', {}).catch(() => null);

// Phase 1 of the rebuild: each role on the campus opens its own home, and the operator's portfolio.
async function signInAs(place: string, number: string) {
  await call('POST', '/api/public/demo', { place });
  const s = await call('POST', '/api/auth/otp/start', { phone: number });
  if (!s.json?.devCode) return false;
  return (await call('POST', '/api/auth/otp/verify', { challengeId: s.json.challengeId, code: s.json.devCode })).status === 200;
}
if (hasDemos && demos.json.places.some((p: any) => p.place === 'site:riverside-commons')) {
  for (const [label, number, home] of [['Site manager', '+919000050001', 'site'], ['Helpdesk', '+919000050002', 'inbox'],
    ['Committee', '+919000050201', 'decisions'], ['Office admin', '+919000050401', 'premises'], ['Owner', '+919000050301', 'my_home']] as const) {
    let signedIn = false;
    await check(`Campus: ${label} opens their home`, async () => {
      if (!(signedIn = await signInAs('site:riverside-commons', number))) return 'could not sign in';
      const now = await call('GET', '/api/now');
      return now.status === 200 && now.json.home === home ? true : `HTTP ${now.status}, home ${now.json?.home}`;
    });
    // Phase 2, read only: the gate, attendance, patrols and handovers as the site manager sees them,
    // and a home's visitors as its owner sees them.
    if (signedIn && label === 'Site manager') {
      await check('Campus: gate board', async () => { const r = await call('GET', '/api/gate'); return r.status === 200 && Array.isArray(r.json.expected) ? true : `HTTP ${r.status}`; });
      await check('Campus: gate log', async () => list(await call('GET', '/api/gate/log?days=7')));
      await check('Campus: attendance and roster', async () => { const r = await call('GET', '/api/workforce/today'); return r.status === 200 && r.json.roster.people.length ? true : `HTTP ${r.status}`; });
      await check('Campus: patrol rounds with checkpoints', async () => list(await call('GET', '/api/patrols/today')));
      await check('Campus: checkpoint labels', async () => list(await call('GET', '/api/checkpoints')));
      await check('Campus: shift handovers', async () => { const r = await call('GET', '/api/shift-handovers'); return r.status === 200 && r.json.handovers.length ? true : `HTTP ${r.status}`; });
    }
    if (signedIn && label === 'Site manager') {
      // Phase 3, read only: purchases by step and the bookings desk.
      await check('Campus: Buying', async () => { const r = await call('GET', '/api/buying'); return r.status === 200 && r.json.purchases.length && r.json.services.length ? true : `HTTP ${r.status}`; });
      await check('Campus: bookings desk', async () => { const r = await call('GET', '/api/bookings/desk'); return r.status === 200 && Array.isArray(r.json.upcoming) ? true : `HTTP ${r.status}`; });
    }
    if (signedIn && label === 'Committee') {
      await check('Campus: closing the month', async () => { const r = await call('GET', '/api/finance/month'); return r.status === 200 && r.json.steps?.bills ? true : `HTTP ${r.status}`; });
      // Phase 4, read only: the scorecard over two months of history, the monthly report and the AGM pack.
      await check('Campus: scorecard with two months behind it', async () => {
        const r = await call('GET', '/api/scorecard');
        return r.status === 200 && r.json.trend.length >= 3 && r.json.summary.measured >= 4 ? true : `HTTP ${r.status}, ${r.json?.trend?.length} months`;
      });
      await check('Campus: the client\'s monthly report', async () => {
        const r = await call('GET', '/api/reports/monthly');
        return r.status === 200 && r.json.contract && r.json.credit && !r.json.partial ? true : `HTTP ${r.status}`;
      });
      await check('Campus: AGM pack with the year\'s scorecard and a draft agenda', async () => {
        const r = await call('GET', '/api/packs/annual?fy=' + (new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1));
        return r.status === 200 && r.json.scorecard?.months?.length && r.json.agm?.agenda?.length ? true : `HTTP ${r.status}`;
      });
    }
    if (signedIn && label === 'Office admin')
      await check('Campus: an office\'s CAM bills', async () => list(await call('GET', '/api/my/bills')));
    if (signedIn && label === 'Owner') {
      await check('Campus: a home\'s visitors', async () => { const r = await call('GET', '/api/gate/mine'); return r.status === 200 && r.json.units.length ? true : `HTTP ${r.status}`; });
      await check('Campus: facilities to book', async () => { const r = await call('GET', '/api/bookings/facilities'); return r.status === 200 && r.json.facilities.length ? true : `HTTP ${r.status}`; });
    }
    if (signedIn) await call('POST', '/api/auth/signout', {});
  }
  await check('Campus: operator brand on top', async () => {
    await call('POST', '/api/public/demo', { place: 'site:riverside-commons' });
    const r = await call('GET', '/api/public/community');
    return r.json?.operatorName === 'Demo Facility Services' ? true : `operator ${r.json?.operatorName}`;
  });
  await check('Operator portfolio and invoices', async () => {
    if (!await signInAs('op:demo-fs', '+919000050100')) return 'could not sign in';
    const p = await call('GET', '/api/operator/portfolio');
    const inv = await call('GET', '/api/operator/invoices');
    const site = p.json?.sites?.find((x: any) => x.services?.includes('management'));
    const card = site ? await call('GET', `/api/operator/sites/${site.id}/scorecard`) : null;
    const report = site ? await call('GET', `/api/operator/sites/${site.id}/report`) : null;
    await call('POST', '/api/auth/signout', {});
    if (inv.status !== 200 || !inv.json.invoices.length) return `invoices: HTTP ${inv.status}`;
    if (!site?.lastMonth || !Array.isArray(p.json.exceptions)) return 'portfolio has no months';
    if (card?.status !== 200 || report?.status !== 200 || !report.json.contract) return `site: HTTP ${card?.status}, report HTTP ${report?.status}`;
    return p.status === 200 && p.json.sites.length >= 1 ? true : `HTTP ${p.status}`;
  });
  await call('POST', '/api/public/demo', { place: 'site:riverside-commons' });
}

for (const [name, pass, note] of results) console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${note ? `: ${note}` : ''}`);
const failed = results.filter(r => !r[1]).length;
console.log(`${results.length - failed} of ${results.length} areas answered.`);
process.exit(failed ? 1 : 0);
