// Closing a month, step by step: bills raised, money collected, bills paid, the bank reconciled, then
// the books closed through the month's last day.
//
// Each step reads the books as they are; the treasurer sees what is left in each before closing.
// Closing itself is the existing POST /api/finance/close, which locks every entry on or before the day.
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { many, one } from '../db.ts';
import { forbidden } from '../errors.ts';
import { duesByUnit, financeToday, settings } from '../services/ledger.ts';
import { addDays } from '../services/schedule.ts';
import { canViewBooks } from './finance.ts';
import { monthWords } from './invoices.ts';
import { z } from './z.ts';

const FREQ_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, annually: 12 };

export async function moneyRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  app.get('/api/finance/month', async req => run.auth(req, async ({ tx, actor }) => {
    if (!canViewBooks(actor)) forbidden();
    const today = await financeToday(tx);
    const s = await settings(tx);
    // The month to close: the one asked for, or the earliest month not yet closed (at most last month).
    const lastMonth = addDays(today.slice(0, 8) + '01', -1).slice(0, 8) + '01';
    const firstOpen = s.books_closed_through ? addDays(String(s.books_closed_through), 1).slice(0, 8) + '01' : lastMonth;
    const q = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query);
    const start = q.month ? `${q.month}-01` : (firstOpen < lastMonth ? firstOpen : lastMonth);
    const end = addDays(new Date(Date.UTC(+start.slice(0, 4), +start.slice(5, 7), 1)).toISOString().slice(0, 10), -1);

    // 1. Bills raised: each active plan due in the month has a posted run issued in it.
    const plans = await many(tx, `select c.id, c.ref, c.name, c.frequency, c.basis,
        (select json_agg(json_build_object('id', r.id, 'ref', r.ref, 'status', r.status, 'period', r.period_label, 'total', r.total_paise,
            'gst', r.gst_paise, 'units', r.units) order by r.issue_on) from app.billing_runs r
          where r.plan_id = c.id and r.status <> 'cancelled' and r.issue_on between $1 and $2) as runs,
        (select max(r.issue_on)::text from app.billing_runs r where r.plan_id = c.id and r.status = 'posted' and r.issue_on < $1) as last_before
      from app.charge_plans c where c.frequency <> 'once'
        and ((c.active and c.created_at::date <= $2) or exists (select 1 from app.billing_runs r where r.plan_id = c.id and r.status <> 'cancelled'
          and r.issue_on between $1 and $2))
      order by c.name`, [start, end]);
    const bills = plans.map(p => {
      const runs = (p.runs ?? []) as any[];
      const every = FREQ_MONTHS[p.frequency] ?? 1;
      const due = every === 1 || !p.last_before || addDays(p.last_before, every * 28) <= end;
      return { id: p.id, ref: p.ref, name: p.name, frequency: p.frequency, basis: p.basis, due, runs,
        state: runs.some(r => r.status === 'posted') ? 'posted' : runs.some(r => r.status === 'draft') ? 'draft' : due ? 'missing' : 'not_due' };
    });

    // 2. Collected: charges and receipts on the dues in the month, what is owed at its end, payments owners reported.
    const flow = await one(tx, `select
        coalesce(sum(l.debit_paise) filter (where j.kind = 'charge'), 0)::bigint as billed,
        coalesce(sum(l.credit_paise) filter (where j.kind = 'receipt'), 0)::bigint as collected,
        count(distinct l.unit_id) filter (where j.kind = 'receipt')::int as paying_units
      from app.journal_lines l join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id
      join app.ledger_accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id and a.system_key = 'receivables'
      where j.txn_date between $1 and $2`, [start, end]);
    const dues = [...(await duesByUnit(tx, end)).values()];
    const claims = await one(tx, `select count(*)::int as n, coalesce(sum(amount_paise), 0)::bigint as v from app.payment_claims
      where status = 'pending' and paid_on <= $1`, [end]);

    // 3. Paid: bills approved and waiting for payment, bills with the committee, operators' invoices to decide or pay.
    const vouchers = await one(tx, `select
        count(*) filter (where v.status = 'submitted' and r.status = 'approved')::int as to_pay,
        coalesce(sum(v.amount_paise - v.tds_paise) filter (where v.status = 'submitted' and r.status = 'approved'), 0)::bigint as to_pay_paise,
        count(*) filter (where v.status = 'submitted' and r.status = 'pending')::int as awaiting,
        count(*) filter (where v.status = 'submitted' and v.gst_status = 'pending')::int as gst_pending
      from app.vouchers v left join app.approval_requests r on r.tenant_id = v.tenant_id and r.id = v.approval_request_id
      where coalesce(v.invoice_date, v.created_at::date) <= $1`, [end]);
    const paidIn = await one(tx, `select count(*)::int as n, coalesce(sum(l.credit_paise), 0)::bigint as v
      from app.journals j join app.journal_lines l on l.tenant_id = j.tenant_id and l.journal_id = j.id
      join app.ledger_accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id and a.cash_kind is not null
      where j.kind = 'payment' and j.txn_date between $1 and $2`, [start, end]);
    const operatorInvoices = await many(tx, `select i.id, i.ref, i.status, i.month::text as month, i.total_paise, i.due_on::text as due_on, o.name as operator
      from app.operator_invoices i join app.operators o on o.id = i.operator_id
      where i.status in ('issued', 'accepted', 'disputed') and i.issue_on <= $1 order by i.issue_on`, [end]);

    // 4. Reconciled: every bank account matched with its statement through the month's end.
    const banks = await many(tx, `select a.id, a.name, a.bank_name, a.account_last4, a.reconciled_through::text as reconciled_through,
        (select count(*)::int from app.bank_statements b where b.account_id = a.id and b.status = 'open') as open_statements
      from app.ledger_accounts a where a.cash_kind = 'bank' and a.archived_at is null order by a.code`);

    const closed = s.books_closed_through ? String(s.books_closed_through) : null;
    const steps = {
      bills: { done: bills.every(b => b.state === 'posted' || b.state === 'not_due'), plans: bills },
      collected: { done: Number(claims!.n) === 0, billed: Number(flow!.billed), collected: Number(flow!.collected), payingUnits: flow!.paying_units,
        outstanding: dues.reduce((x, d) => x + Math.max(0, d.balance), 0), unitsOwing: dues.filter(d => d.balance > 0).length,
        claims: Number(claims!.n), claimsPaise: Number(claims!.v) },
      paid: { done: vouchers!.to_pay === 0 && vouchers!.gst_pending === 0 && !operatorInvoices.some(i => i.status === 'issued'),
        toPay: vouchers!.to_pay, toPayPaise: Number(vouchers!.to_pay_paise), awaitingApproval: vouchers!.awaiting, gstPending: vouchers!.gst_pending,
        paidCount: paidIn!.n, paidPaise: Number(paidIn!.v), operatorInvoices },
      reconciled: { done: banks.every(b => b.reconciled_through && b.reconciled_through >= end),
        banks: banks.map(b => ({ ...b, done: !!b.reconciled_through && b.reconciled_through >= end })) },
      closed: { done: !!closed && closed >= end, through: closed },
    };
    const blockers = [
      !steps.bills.done && 'Raise and post this month\'s bills',
      bills.some(b => b.state === 'draft') && 'Post or discard the draft bills dated in the month',
      !steps.reconciled.done && 'Reconcile each bank account up to the month\'s end',
    ].filter(Boolean) as string[];
    return { month: start.slice(0, 7), label: monthWords(start), start, end, today, closedThrough: closed, steps, blockers,
      canClose: actor.can('finance.manage') && end <= today && !steps.closed.done && !bills.some(b => b.state === 'draft'),
      previous: addDays(start, -1).slice(0, 7), next: addDays(end, 1) <= today ? addDays(end, 1).slice(0, 7) : null };
  }));
}
