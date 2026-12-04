// The month's close for the treasurer, bills to pay (vendors' and the operator's), and the bills a
// home or office receives.
import { useState } from 'react';
import { api, rupees, shortDate } from '../api.ts';
import { t } from '../i18n.ts';
import { useApp } from '../main.tsx';
import { ErrorNote, Link, Loading, navigate, PageHead, Sheet, useAction, useApi } from '../ui.tsx';
import { keepsBooks, MoneyTabs } from './Money.tsx';

const rs = (p: number | string | null | undefined) => rupees(p ?? 0) || '₹0';
const monthName = (m: string) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const pctOf = (a: number, b: number) => b ? `${Math.round(a / b * 1000) / 10}%` : '–';
const INVOICE_STATE: Record<string, [string, string]> = {
  issued: ['To decide', 'p-risk'], accepted: ['Accepted, to pay', 'p-off'], disputed: ['Disputed', 'p-late'], paid: ['Paid', 'p-ok'], cancelled: ['Cancelled', 'p-off'],
};

// ---------------------------------------------------------------- closing a month
const STEPS = [['bills', 'Bills raised'], ['collected', 'Collected'], ['paid', 'Bills paid'], ['reconciled', 'Bank matched'], ['closed', 'Books closed']] as const;

export function MonthClose({ month, compact = false }: { month?: string; compact?: boolean }) {
  const { me } = useApp();
  const { data: m, loading, error, reload } = useApi<any>(`/api/finance/month${month ? `?month=${month}` : ''}`);
  const [confirm, setConfirm] = useState(false);
  const act = useAction();
  if (loading && !m) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const s = m.steps;
  const current = STEPS.findIndex(([k]) => !s[k].done);
  const detail: Record<string, string> = {
    bills: s.bills.plans.length ? `${s.bills.plans.filter((p: any) => p.state === 'posted').length} of ${s.bills.plans.filter((p: any) => p.state !== 'not_due').length} plans` : 'No plans',
    collected: `${rs(s.collected.collected)} of ${rs(s.collected.billed)}`,
    paid: s.paid.toPay ? `${s.paid.toPay} to pay` : `${s.paid.paidCount} payments`,
    reconciled: `${s.reconciled.banks.filter((b: any) => b.done).length} of ${s.reconciled.banks.length} accounts`,
    closed: s.closed.done ? `through ${shortDate(m.end)}` : s.closed.through ? `through ${shortDate(s.closed.through)}` : 'never closed',
  };
  return <section className="month-close" aria-label={`Closing ${m.label}`}>
    <header>
      <h2>{compact ? <Link to={`/money/close?month=${m.month}`}>{t('Closing')} {m.label}</Link> : `${t('Closing')} ${m.label}`}</h2>
      {!compact && <span className="day-nav">
        <button onClick={() => navigate(`/money/close?month=${m.previous}`)} aria-label="Previous month">‹</button>
        {m.next && <button onClick={() => navigate(`/money/close?month=${m.next}`)} aria-label="Next month">›</button>}</span>}
    </header>
    <ol className="path close-path">{STEPS.map(([k, label], i) => <li key={k} className={s[k].done ? 'done' : i === current ? 'now' : ''}>
      <span className="dot" aria-hidden="true">{s[k].done ? '✓' : i + 1}</span><span className="step-label">{t(label)}</span><span className="step-at">{detail[k]}</span></li>)}</ol>
    {!compact && <div className="close-detail">
      <div className="panel pad">
        <h3>{t('Bills raised')}</h3>
        <ul className="plain">{s.bills.plans.map((p: any) => <li key={p.id}>
          <span className={`pill ${p.state === 'posted' ? 'p-ok' : p.state === 'draft' ? 'p-risk' : p.state === 'missing' ? 'p-late' : 'p-off'}`}>
            {p.state === 'posted' ? 'Posted' : p.state === 'draft' ? 'Draft' : p.state === 'missing' ? 'Not raised' : 'Not due'}</span>{' '}
          {p.runs?.[0] ? <Link to={`/money/runs/${p.runs[0].id}`}>{p.name}</Link> : p.name}
          {p.runs?.[0] && <span className="quiet small"> · {p.runs[0].units} bills · {rs(Number(p.runs[0].total) + Number(p.runs[0].gst ?? 0))}</span>}</li>)}</ul>
        {s.bills.plans.some((p: any) => p.state === 'missing') && <Link to="/money/billing" className="button">{t('Raise the bills')}</Link>}
      </div>
      <div className="panel pad">
        <h3>{t('Collected')}</h3>
        <p><b className="num">{rs(s.collected.collected)}</b> received against {rs(s.collected.billed)} billed in the month ({pctOf(s.collected.collected, s.collected.billed)}),
          from {s.collected.payingUnits} homes and offices.</p>
        <p className="quiet small">{rs(s.collected.outstanding)} owed by {s.collected.unitsOwing} at the month's end.</p>
        {s.collected.claims > 0 && <p className="t-risk">{s.collected.claims} payments reported by owners ({rs(s.collected.claimsPaise)}) to check against the bank.{' '}
          <Link to="/money/dues">{t('Check them')}</Link></p>}
      </div>
      <div className="panel pad">
        <h3>{t('Bills paid')}</h3>
        <p><b className="num">{rs(s.paid.paidPaise)}</b> paid in {s.paid.paidCount} payments.</p>
        {s.paid.toPay > 0 && <p className="t-risk">{s.paid.toPay} approved bills to pay ({rs(s.paid.toPayPaise)}). <Link to="/money/bills">{t('Pay them')}</Link></p>}
        {s.paid.awaitingApproval > 0 && <p className="quiet small">{s.paid.awaitingApproval} bills with the committee.</p>}
        {s.paid.gstPending > 0 && <p className="t-late">{s.paid.gstPending} bills waiting for a GST check.</p>}
        {s.paid.operatorInvoices.map((i: any) => <p key={i.id}><span className={`pill ${INVOICE_STATE[i.status][1]}`}>{INVOICE_STATE[i.status][0]}</span>{' '}
          <Link to={`/money/operator-invoices/${i.id}`}>{i.operator}, {i.ref}</Link> <span className="num">{rs(i.total_paise)}</span></p>)}
      </div>
      <div className="panel pad">
        <h3>{t('Bank matched')}</h3>
        <ul className="plain">{s.reconciled.banks.map((b: any) => <li key={b.id}><span className={`pill ${b.done ? 'p-ok' : 'p-late'}`}>{b.done ? 'Matched' : 'To match'}</span>{' '}
          <Link to={`/money/bank/${b.id}`}>{b.name}{b.account_last4 ? ` ··${b.account_last4}` : ''}</Link>
          <span className="quiet small"> · {b.reconciled_through ? `up to ${shortDate(b.reconciled_through)}` : 'never'}</span></li>)}</ul>
      </div>
    </div>}
    {!compact && m.blockers.length > 0 && !s.closed.done && <ul className="blockers">{m.blockers.map((b: string) => <li key={b}>{b}</li>)}</ul>}
    {!compact && <div className="actions">
      {s.closed.done ? <p className="t-ok">{m.label} is closed: nothing dated on or before {shortDate(m.end)} can be changed.</p>
        : m.canClose ? <button className="primary" onClick={() => setConfirm(true)}>{t('Close')} {m.label}</button>
        : m.end > m.today ? <p className="quiet">{m.label} can be closed after {shortDate(m.end)}.</p> : null}
    </div>}
    <Sheet open={confirm} onClose={() => setConfirm(false)} title={`${t('Close')} ${m.label}`}>
      <div className="form">
        <p>Closing locks every entry dated on or before {shortDate(m.end)}. Corrections after that are posted in an open month.</p>
        {m.blockers.length > 0 && <div className="checks"><p>Still open:</p><ul>{m.blockers.map((b: string) => <li key={b}>{b}</li>)}</ul></div>}
        <ErrorNote error={act.error} />
        <button className="primary" disabled={act.busy || !keepsBooks(me)} onClick={() => act.run(async () => {
          await api.post('/api/finance/close', { through: m.end }); setConfirm(false); reload(); })}>{m.blockers.length ? 'Close it anyway' : 'Close the books'}</button>
      </div>
    </Sheet>
  </section>;
}

export function MonthClosePage() {
  const month = new URLSearchParams(location.search).get('month') ?? undefined;
  return <><PageHead title={t('Close the month')} /><MoneyTabs /><MonthClose key={month ?? ''} month={month} /></>;
}

// ---------------------------------------------------------------- bills to pay
export function BillsToPay() {
  const vouchers = useApi<any[]>('/api/finance/vouchers?state=open');
  const invoices = useApi<any[]>('/api/operator-invoices');
  if ((vouchers.loading && !vouchers.data) || (invoices.loading && !invoices.data)) return <><PageHead title={t('Bills to pay')} /><MoneyTabs /><Loading /></>;
  const open = (invoices.data ?? []).filter(i => ['issued', 'disputed', 'accepted'].includes(i.status));
  const v = (vouchers.data ?? []).filter((x: any) => ['awaiting_approval', 'to_pay'].includes(x.state));
  return <>
    <PageHead title={t('Bills to pay')} />
    <MoneyTabs />
    {open.length > 0 && <section className="group">
      <header><h2>{t('From the operator')}</h2></header>
      <div className="cards">{open.map(i => <Link key={i.id} to={`/money/operator-invoices/${i.id}`} className="row-card">
        <span className="job-top"><span className="job-title">{i.operator}: {monthName(i.month.slice(0, 7))}</span><span className="job-left num">{rs(i.total_paise)}</span></span>
        <span className="job-meta">{i.ref} · {i.contract_ref} · due {shortDate(i.due_on)}{Number(i.credit_paise) ? ` · service credit ${rs(i.credit_paise)}` : ''}{' '}
          <span className={`pill ${INVOICE_STATE[i.status][1]}`}>{INVOICE_STATE[i.status][0]}</span></span>
      </Link>)}</div>
    </section>}
    <section className="group">
      <header><h2>{t('Vendors\' bills')}</h2><Link to="/money/vouchers">{t('All vouchers')}</Link></header>
      {v.length ? <div className="rows">{v.map((x: any) => <Link key={x.id} to={`/money/vouchers/${x.id}`} className="row">
        <span><span className="title">{x.payee}</span><br /><span className="meta">{x.ref}{x.invoice_no ? ` · invoice ${x.invoice_no}` : ''} · {x.description.slice(0, 80)}</span></span>
        <span className="side"><span className="num">{rs(x.amount_paise)}</span><br />
          <span className={`pill ${x.state === 'to_pay' ? 'p-risk' : 'p-off'}`}>{x.state === 'to_pay' ? 'Approved, to pay' : 'With the committee'}</span></span></Link>)}</div>
        : <p className="empty-line">{t('No bills waiting.')}</p>}
    </section>
  </>;
}

export function OperatorInvoiceView({ id }: { id: string }) {
  const { data: i, loading, error, reload } = useApi<any>(`/api/operator-invoices/${id}`);
  const [dispute, setDispute] = useState(false);
  const [note, setNote] = useState('');
  const act = useAction();
  if (loading && !i) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const m = i.measured ?? {};
  return <>
    <PageHead title={`${i.operator}: ${monthName(i.month.slice(0, 7))}`} crumbs={[{ to: '/money/bills', label: t('Bills to pay') }, { label: i.ref }]}>
      <span className={`pill ${INVOICE_STATE[i.status][1]}`}>{INVOICE_STATE[i.status][0]}</span>
    </PageHead>
    <div className="invoice panel pad">
      <dl className="facts">
        <div><dt>Invoice</dt><dd>{i.ref}</dd></div><div><dt>Contract</dt><dd>{i.contract_ref}, {i.contract}</dd></div>
        <div><dt>Issued</dt><dd>{shortDate(i.issue_on)}</dd></div><div><dt>Due</dt><dd>{shortDate(i.due_on)}</dd></div>
      </dl>
      <table className="sums"><tbody>
        <tr><td>Monthly fee, {monthName(i.month.slice(0, 7))}</td><td className="num">{rs(i.fee_paise)}</td></tr>
        <tr><td>Less service credit{i.credit_month ? `, ${monthName(i.credit_month.slice(0, 7))}` : ''}</td><td className="num">{Number(i.credit_paise) ? `−${rs(i.credit_paise)}` : '₹0'}</td></tr>
        <tr><td>GST at {Number(i.gst_pct)}%</td><td className="num">{rs(i.gst_paise)}</td></tr>
        <tr className="total"><td>Total</td><td className="num">{rs(i.total_paise)}</td></tr>
      </tbody></table>
      <p className="quiet">{i.credit_note}</p>
      {m.target && <div className="kpis small-kpis">
        <div className="kpi"><span className="kpi-label">Requests fixed within time</span><span className={`kpi-value ${m.fixPct !== null && m.fixPct < m.target ? 't-risk' : 't-ok'}`}>{m.fixPct ?? '–'}{m.fixPct !== null ? '%' : ''}</span>
          <span className="kpi-note">{m.fixDue} measured · target {m.target}%</span></div>
        <div className="kpi"><span className="kpi-label">Planned checks on time</span><span className={`kpi-value ${m.plannedPct !== null && m.plannedPct < m.target ? 't-risk' : 't-ok'}`}>{m.plannedPct ?? '–'}{m.plannedPct !== null ? '%' : ''}</span>
          <span className="kpi-note">{m.plannedDue} due</span></div>
      </div>}
    </div>
    {i.status === 'disputed' && <p className="t-late">Disputed: {i.dispute_note}</p>}
    {i.voucher_id && <p>Payment voucher: <Link to={`/money/vouchers/${i.voucher_id}`}>{i.voucher_ref}</Link>{i.paid_on ? `, paid ${shortDate(i.paid_on)} (${i.paid_reference})` : ''}</p>}
    {i.canDecide && <div className="actions">
      <button className="primary" disabled={act.busy} onClick={() => act.run(async () => { const r = await api.post(`/api/operator-invoices/${id}/accept`, {}); navigate(`/money/vouchers/${r.voucher.id}`); })}>
        {t('Accept and send for approval')}</button>
      {i.status === 'issued' && <button disabled={act.busy} onClick={() => setDispute(true)}>{t('Dispute')}</button>}
    </div>}
    {i.canDecide && <p className="quiet small">Accepting raises a payment voucher for {rs(i.total_paise)}, less TDS at 2% of the fee after the credit, which goes through the approval rules for spending.</p>}
    <ErrorNote error={act.error} />
    <Sheet open={dispute} onClose={() => setDispute(false)} title={t('Dispute the invoice')}>
      <div className="form">
        <label className="field">{t('What is wrong')}<textarea value={note} onChange={e => setNote(e.target.value)} placeholder="For example, the service credit leaves out the missed night patrols." /></label>
        <ErrorNote error={act.error} />
        <button className="primary" disabled={act.busy || note.trim().length < 3} onClick={() => act.run(async () => {
          await api.post(`/api/operator-invoices/${id}/dispute`, { note }); setDispute(false); reload(); })}>{t('Send to the operator')}</button>
      </div>
    </Sheet>
  </>;
}

// ---------------------------------------------------------------- a home's or office's bills
export function YourBills({ limit = 6, title = 'Your bills' }: { limit?: number; title?: string }) {
  const { data: all } = useApi<any[]>('/api/my/bills');
  const data = (all ?? []).filter(b => !b.withdrawn);
  if (!data.length) return null;
  return <section className="group">
    <header><h2>{t(title)}</h2></header>
    <div className="rows">{data.slice(0, limit).map(b => <Link key={`${b.run_id}-${b.unit_id}`} to={`/bills/${b.run_id}/${b.unit_id}`} className="row">
      <span><span className="title">{b.plan}: {b.period_label}</span><br />
        <span className="meta">{[b.bill_no, b.label, b.bill_to ? `to ${b.bill_to}` : null, `due ${shortDate(b.due_on)}`].filter(Boolean).join(' · ')}</span></span>
      <span className="side num">{rs(Number(b.amount_paise) + Number(b.gst_paise))}</span></Link>)}</div>
  </section>;
}

export function BillView({ runId, unitId }: { runId: string; unitId: string }) {
  const { data: b, loading, error } = useApi<any>(`/api/bills/${runId}/${unitId}`);
  if (loading && !b) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  const total = Number(b.amount_paise) + Number(b.gst_paise);
  return <article className="bill print-page">
    <div className="no-print actions"><button className="primary" onClick={() => print()}>{t('Print or save as PDF')}</button><Link to="/dues" className="button">{t('Dues')}</Link></div>
    <header className="print-head">
      <div className="print-org">{b.issuer.legal_name ?? b.issuer.brand_name}</div>
      <div className="quiet small">{b.issuer.city}{b.issuer.registration_no ? ` · Registration ${b.issuer.registration_no}` : ''}</div>
    </header>
    <h1>{b.withdrawn ? 'Bill (withdrawn)' : 'Bill'} {b.bill_no}</h1>
    <dl className="facts">
      <div><dt>To</dt><dd>{b.bill_to ?? b.label}</dd></div><div><dt>For</dt><dd>{b.label}, {b.place}</dd></div>
      <div><dt>Issued</dt><dd>{shortDate(b.issue_on)}</dd></div><div><dt>Due</dt><dd>{shortDate(b.due_on)}</dd></div>
    </dl>
    <table className="sums"><tbody>
      <tr><td>{b.plan}: {b.period_label}<br /><span className="quiet small">{b.basis}{b.plan_basis === 'share' && b.cost_from
        ? `. Common-area costs from ${shortDate(b.cost_from)} to ${shortDate(b.cost_to)}${Number(b.markup_pct) ? `, plus ${Number(b.markup_pct)}% for administration` : ''}.` : ''}</span></td>
        <td className="num">{rs(b.amount_paise)}</td></tr>
      {Number(b.gst_paise) > 0 && <tr><td>GST at {Number(b.gst_pct)}%</td><td className="num">{rs(b.gst_paise)}</td></tr>}
      <tr className="total"><td>Total</td><td className="num">{rs(total)}</td></tr>
    </tbody></table>
    {(b.howToPay.upi || b.howToPay.instructions) && <section className="print-foot"><b>How to pay</b>{b.howToPay.upi ? <p>UPI: {b.howToPay.upi}</p> : null}
      <p style={{ whiteSpace: 'pre-wrap' }}>{b.howToPay.instructions}</p></section>}
  </article>;
}
