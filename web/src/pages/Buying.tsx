// Buying: every purchase from asking for quotes to the last payment, the contracts that run the site,
// and the vendors with what each has been paid this year.
import { rupees, shortDate } from '../api.ts';
import { t } from '../i18n.ts';
import { ErrorNote, Link, Loading, PageHead, useApi } from '../ui.tsx';

const rs = (p: number | string | null | undefined) => rupees(p ?? 0) || '₹0';
const STEP_WORDS: Record<string, string> = { asking: 'Asking for quotes', choosing: 'Quotes in', deciding: 'With the committee', signing: 'Contract to sign',
  working: 'Work under way', paying: 'Being paid', done: 'Done' };
const SERVICE: Record<string, string> = { security: 'Security', housekeeping: 'Housekeeping', technical: 'Technical', helpdesk: 'Helpdesk', landscaping: 'Gardens',
  pest_control: 'Pest control', management: 'Management' };
const INVOICE: Record<string, string> = { issued: 'to decide', accepted: 'accepted, to pay', disputed: 'disputed', paid: 'paid', cancelled: 'cancelled' };
const monthName = (m: string) => new Date(m.slice(0, 7) + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function BuyingPage() {
  const { data: b, loading, error } = useApi<any>('/api/buying');
  if (loading && !b) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const open = b.purchases.filter((p: any) => p.step !== 'done');
  return <>
    <PageHead title={t('Buying')}>
      <div className="actions"><Link to="/work/vendors" className="button">{t('Vendors')}</Link><Link to="/money/bills" className="button">{t('Bills to pay')}</Link></div>
    </PageHead>
    <ol className="buy-steps" aria-label={t('Purchases by step')}>{b.steps.map((s: string) => <li key={s} className={b.counts[s] ? 'has' : ''}>
      <a href={`#step-${s}`}><span className="step-n">{b.counts[s]}</span><span>{t(STEP_WORDS[s])}</span></a></li>)}</ol>
    {b.steps.filter((s: string) => s !== 'done' && b.counts[s]).map((s: string) => <section key={s} id={`step-${s}`} className="group">
      <header><h2>{t(STEP_WORDS[s])}</h2></header>
      <div className="cards">{open.filter((p: any) => p.step === s).map((p: any) => <Purchase key={p.id} p={p} />)}</div>
    </section>)}
    {!open.length && <p className="empty-line">{t('Nothing being bought right now. Ask for quotes from a job that needs a vendor.')}</p>}
    {b.counts.done > 0 && <details className="past"><summary>{t('Done')} ({b.counts.done})</summary>
      <div className="cards">{b.purchases.filter((p: any) => p.step === 'done').slice(0, 30).map((p: any) => <Purchase key={p.id} p={p} />)}</div></details>}
    <section className="group">
      <header><h2>{t('Contracts that run the site')}</h2></header>
      {b.services.length ? <div className="rows">{b.services.map((c: any) => <div key={c.ref} className="row">
        <span><span className="title">{c.operator}: {c.title}</span><br />
          <span className="meta">{c.ref} · {c.services.map((s: string) => SERVICE[s] ?? s).join(', ')} · {shortDate(c.starts_on)}–{c.ends_on ? shortDate(c.ends_on) : 'open'}
            {c.monthly_fee_paise ? ` · ${rs(c.monthly_fee_paise)} a month` : ''}
            {c.latest_invoice ? ` · ${monthName(c.latest_invoice.month)} invoice ${INVOICE[c.latest_invoice.status]}` : ''}</span></span>
        <span className={`pill ${c.live ? 'p-ok' : 'p-off'}`}>{c.live ? t('Live') : t('Ended')}</span></div>)}</div>
        : <p className="empty-line">{t('The site runs itself: no operator contracts.')}</p>}
    </section>
    <section className="group">
      <header><h2>{t('Vendors')}</h2><span className="quiet">{t('paid this financial year')} ({b.fy.label})</span></header>
      <div className="rows">{b.vendors.slice(0, 15).map((v: any) => <Link key={v.id} to={`/work/vendors/${v.id}`} className="row">
        <span><span className="title">{v.name}</span>{v.operator && <span className="tag" style={{ marginLeft: 8 }}>{t('Operator')}</span>}<br />
          <span className="meta">{v.ref}{v.contracts ? ` · ${v.contracts} contracts` : ''}{v.bills_open ? ` · ${v.bills_open} bills open` : ''}{v.status !== 'active' ? ` · ${v.status.replace('_', ' ')}` : ''}</span></span>
        <span className="side num">{rs(v.paid_this_year)}</span></Link>)}</div>
    </section>
  </>;
}

function Purchase({ p }: { p: any }) {
  const pct = p.amount ? Math.min(100, Math.round(p.paid / p.amount * 100)) : 0;
  return <Link to={`/work/orders/${p.id}`} className="job-card">
    <span className="job-body">
      <span className="job-top"><span className="job-title">{p.title}</span><span className="job-left num">{p.amount ? rs(p.amount) : p.lowest ? `from ${rs(p.lowest)}` : ''}</span></span>
      <span className="job-meta">{p.ref} · {p.place}
        {p.step === 'asking' ? ` · ${p.quotes} quote${p.quotes === 1 ? '' : 's'} in${p.reply_by ? `, asked by ${shortDate(p.reply_by)}` : ''}` : ''}
        {p.step === 'choosing' ? ` · ${p.quotes} quotes, lowest ${rs(p.lowest)}` : ''}
        {p.chosen_vendor ? ` · ${p.chosen_vendor}` : ''}{p.contract_ref ? ` · contract ${p.contract_ref}${p.signed_on ? ` signed ${shortDate(p.signed_on)}` : ', not signed'}` : ''}
        {p.paid ? ` · ${rs(p.paid)} paid` : ''}{p.billed ? ` · ${rs(p.billed)} billed` : ''}</span>
    </span>
    {p.amount ? <div className="strip-track" role="img" aria-label={`${pct}% paid`}><i className="strip-fill s-ok" style={{ width: `${Math.max(2, pct)}%` }} /></div> : null}
  </Link>;
}
