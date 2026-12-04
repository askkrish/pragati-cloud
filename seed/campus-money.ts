// A month of money on the Riverside Commons campus, for Phase 3's demo: bills raised (maintenance for
// homes; CAM for the offices and the shops, on last month's costs booked to their block), collected,
// the operator's invoice accepted and paid, the bank matched, and last month left open for the
// treasurer to close. Then facility bookings. Every amount, name and reference is made up.
//
// Runs after the books are first loaded, and on every refresh: each month it raises the month's bills,
// shares last month's common-area costs, takes in payments day by day, matches the bank for last
// month, keeps last month open to close, issues the operator's invoices, and keeps a booking waiting.
import type pg from 'pg';
import { Actor } from '../server/src/actor.ts';
import { many, one, withOperator, withTenant, type Tx } from '../server/src/db.ts';
import { createVoucher, draftRun, postRun, VOUCHER_INPUT } from '../server/src/routes/finance.ts';
import * as engine from '../server/src/services/approvals.ts';
import { creditNote, monthWords } from '../server/src/routes/invoices.ts';
import { post, reverse } from '../server/src/services/ledger.ts';
import { addDays, localNow, zonedInstant } from '../server/src/services/schedule.ts';
import { categoriesFor, periodScore, serviceCredit } from '../server/src/services/sla.ts';
import { historyStart } from './history.ts';

const TZ = 'Asia/Kolkata';
const CAMPUS = 'riverside-commons';
let s = 20261206;
const rand = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
const hash = (x: string) => { let h = 7; for (const c of x) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const firstOf = (day: string) => day.slice(0, 8) + '01';
const monthBefore = (first: string) => new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
const endOf = (first: string) => addDays(new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7), 1)).toISOString().slice(0, 10), -1);

// The share of the site's common-area costs each commercial block carries (by its sub-meters and floor area).
const BLOCK_SHARE: [string, number][] = [['Office block', 0.16], ['Retail arcade', 0.04]];
const SHARED_ACCOUNTS = ['5010', '5020', '5030', '5060'];
const CAM_PLANS: [string, string, string[]][] = [['CAM: office block', 'Office block', ['office']], ['CAM: retail arcade', 'Retail arcade', ['shop']]];
// The operator's monthly fee for the sites it runs besides the campus (the campus fee is set from its first invoice).
const FEES: Record<string, number> = { 'palm-meadows': 26000000, 'maple-court': 4800000 };

const actorFor = (personId: string, name: string, perms: string[]) =>
  new Actor('', personId, name, '', [{ roleKey: 'treasurer', roleName: '', scope: null, scopeName: null, perms: new Set(perms) }]);

export async function seedCampusMoney(pool: pg.Pool, platform: pg.Pool) {
  const site = (await platform.query(`select id from app.tenants where slug = $1`, [CAMPUS])).rows[0]?.id as string | undefined;
  const op = (await platform.query(`select id from app.operators where slug = 'demo-fs'`)).rows[0]?.id as string | undefined;
  if (!site || !op) return;
  if (!(await withTenant(pool, site, tx => one(tx, `select 1 from app.journals limit 1`)))) return;   // the books are not loaded yet
  await withTenant(pool, site, async tx => { await tx.query(`set local statement_timeout = '300s'`); await campusBooks(tx); });
  await operatorInvoices(pool, platform, op, site);
  await withTenant(pool, site, tx => campusBookings(tx));
  await withTenant(pool, site, tx => campusBuying(tx));
}

// ---------------------------------------------------------------- buying on the campus
// One purchase at each step, so Buying shows the whole way from asking for quotes to paying.
type Quote = [vendor: string, rupees: number, gstRupees: number, scope: string, timeline: string];
const BUYS: { title: string; category: string; estimate: number; step: string; quotes: Quote[]; rfq?: string[] }[] = [
  { title: 'Repaint the basement parking markings', category: 'general', estimate: 85000, step: 'asking',
    rfq: ['Line Art Road Markings', 'Dakshin Coatings', 'Metro Floor Coatings'],
    quotes: [['Line Art Road Markings', 78000, 14040, 'Thermoplastic markings for 410 bays, arrows and pillar bands, basement levels 1 and 2', '4 nights']] },
  { title: 'CCTV upgrade at the service gate', category: 'security', estimate: 240000, step: 'choosing', quotes: [
    ['Netra Secure Systems', 212000, 38160, 'Six 4 MP cameras with night vision, 16-channel recorder, 30 days of storage, cabling', '10 days'],
    ['Eye-Q Surveillance', 238000, 42840, 'Six 5 MP cameras, number plate camera at the gate, 30 days of storage', '2 weeks'],
    ['Kaveri Power Systems', 199000, 35820, 'Six 2 MP cameras and recorder, 15 days of storage', '1 week']] },
  { title: 'Gym equipment annual service', category: 'general', estimate: 60000, step: 'deciding', quotes: [
    ['FitServe Equipment Care', 54000, 9720, 'Quarterly service of 14 machines, belts and cables replaced as needed', '12 months'],
    ['Pulse Fitness Services', 61000, 10980, 'Quarterly service, spare parts at list price less 10%', '12 months']] },
  { title: 'Tower B terrace waterproofing', category: 'general', estimate: 520000, step: 'signing', quotes: [
    ['Mazhai Shield Waterproofing', 468000, 84240, 'Polyurethane coating, two coats with primer, 7,200 sq ft, crack filling', '3 weeks'],
    ['Dakshin Coatings', 512000, 92160, 'Acrylic elastomeric membrane, three coats', '2 weeks']] },
  { title: 'DG set 2 overhaul', category: 'electrical', estimate: 310000, step: 'paying', quotes: [
    ['PowerGen Services', 286000, 51480, 'Top overhaul, injectors, turbocharger service, load test', '5 days'],
    ['Kaveri Power Systems', 305000, 54900, 'Top overhaul and load test', '1 week']] },
];

async function campusBuying(tx: Tx) {
  if (await one(tx, `select 1 from app.work_orders where title = $1`, [BUYS[0].title])) return;
  const today = localNow(TZ).day;
  const person = async (n: string) => (await one(tx, `select id from app.people where full_name = $1 order by created_at limit 1`, [n]))!.id as string;
  const deepa = await person('Deepa Raghavan'), geetha = await person('Geetha Srinivasan');
  const root = (await one(tx, `select id from app.property_nodes where parent_id is null`))!.id as string;
  const who = (id: string, name: string, perms: string[]) => new Actor('', id, name, '', [{ roleKey: 'site_manager', roleName: '', scope: null, scopeName: null, perms: new Set(perms) }]);
  const manager = who(deepa, 'Deepa Raghavan', ['approvals.propose', 'approvals.view', 'procurement.view', 'procurement.manage', 'finance.prepare']);
  const treasurer = who(geetha, 'Geetha Srinivasan', ['finance.manage']);
  const approveAll = async (id: string) => {
    for (let i = 0; i < 6; i++) {
      const r = (await one(tx, `select status, current_stage from app.approval_requests where id = $1`, [id]))!;
      if (r.status !== 'pending') return;
      for (const v of await many(tx, `select v.person_id from app.approval_stage_voters v left join app.approval_votes x on x.tenant_id = v.tenant_id
          and x.request_id = v.request_id and x.stage_no = v.stage_no and x.person_id = v.person_id where v.request_id = $1 and v.stage_no = $2 and x.vote is null`,
        [id, r.current_stage])) {
        if ((await one(tx, `select status from app.approval_requests where id = $1`, [id]))!.status !== 'pending') return;
        await engine.vote(tx, who(v.person_id, '', ['approvals.view']), id, 'approve', '');
      }
    }
  };
  const vendor = async (name: string) => (await one(tx, `select id from app.vendors where lower(name) = lower($1)`, [name]))?.id
    ?? (await one(tx, `insert into app.vendors (ref, name, categories, city, created_by) values (app.next_ref('vendor', 'VN'), $1, '{general}', 'Chennai', $2) returning id`,
      [name, deepa]))!.id;
  const noAudit = async () => undefined;
  for (const [i, b] of BUYS.entries()) {
    const created = addDays(today, -(24 - i * 4));
    const w = (await one(tx, `insert into app.work_orders (ref, kind, title, category, priority, status, node_id, raised_by, estimate_paise, created_at, updated_at)
      values (app.next_ref('work', 'WO'), 'project', $1, $2, 'normal', 'open', $3, $4, $5, $6, $6) returning id, ref`,
      [b.title, b.category, root, deepa, b.estimate * 100, new Date(created + 'T05:00:00Z')]))!;
    await tx.query(`insert into app.work_updates (work_order_id, person_id, kind, body, to_status, at) values ($1, $2, 'created', 'Raised for quotations', 'open', $3)`,
      [w.id, deepa, new Date(created + 'T05:00:00Z')]);
    if (b.rfq) {
      const asked: string[] = [];
      for (const v of b.rfq) asked.push(await vendor(v));
      await tx.query(`insert into app.rfqs (ref, work_order_id, scope, reply_by, vendor_ids, created_by) values (app.next_ref('rfq', 'RQ'), $1, $2, $3, $4, $5)`,
        [w.id, `${b.title}: ${b.quotes[0][3]}. Quote with GST shown separately, timeline and warranty.`, addDays(today, 5), asked, deepa]);
    }
    const quoteIds: string[] = [];
    for (const [k, [v, amount, gst, scope, timeline]] of b.quotes.entries())
      quoteIds.push((await one(tx, `insert into app.quotes (ref, work_order_id, vendor_id, received_on, amount_paise, tax, gst_paise, scope, timeline, warranty, valid_until, entered_by)
        values (app.next_ref('quote', 'QT'), $1, $2, $3, $4, 'excluded', $5, $6, $7, '12 months', $8, $9) returning id`,
        [w.id, await vendor(v), addDays(created, 3 + k), amount * 100, gst * 100, scope, timeline, addDays(today, 30), deepa]))!.id);
    if (!['deciding', 'signing', 'paying'].includes(b.step)) continue;
    const [v, amount, gst] = b.quotes[0];
    const res = await engine.propose(tx, manager, { subjectType: 'vendor_selection', subjectId: w.id, title: `${w.ref}: award ${b.title} to ${v}`,
      details: `Recommended: ${v}, the lowest of ${b.quotes.length} quotations with the fuller scope.`, amountPaise: String((amount + gst) * 100), scopeNodeId: root });
    await tx.query(`insert into app.vendor_selections (work_order_id, quote_id, reason, compared_quote_ids, approval_request_id, chosen_by) values ($1, $2, $3, $4, $5, $6)`,
      [w.id, quoteIds[0], `Lowest of ${b.quotes.length} quotations with the fuller scope.`, quoteIds, res!.id, deepa]);
    if (b.step === 'deciding') continue;
    await approveAll(res!.id);
    if (b.step === 'signing') {
      const sel = (await one(tx, `select id from app.vendor_selections where work_order_id = $1`, [w.id]))!.id;
      await tx.query(`insert into app.contracts (ref, work_order_id, vendor_id, quote_id, selection_id, amount_paise, starts_on, finish_by, terms, created_by)
        values (app.next_ref('contract', 'CT'), $1, $2, $3, $4, $5, $6, $7, '30% advance, 60% on completion, 10% after the first monsoon. Seven-year warranty.', $8)`,
        [w.id, await vendor(v), quoteIds[0], sel, (amount + gst) * 100, addDays(today, 10), addDays(today, 35), deepa]);
      continue;
    }
    // Paying: half in advance, approved and paid this week.
    const bank = (await one(tx, `select id from app.ledger_accounts where code = '1000'`))!.id;
    const acct = (await one(tx, `select id from app.ledger_accounts where code = '5050'`))!.id;
    const half = (amount + gst) / 2;
    const vo = await createVoucher(tx, manager, noAudit as any, VOUCHER_INPUT.parse({ vendorId: await vendor(v), description: `${b.title}: 50% advance as agreed`,
      amount: half, tds: Math.round(amount / 2 * 0.02), accountId: acct, nodeId: root, workOrderId: w.id, invoiceNo: `PG/ADV/${w.ref}`, invoiceDate: addDays(today, -3) }));
    await approveAll(vo.approvalId);
    if ((await one(tx, `select status from app.approval_requests where id = $1`, [vo.approvalId]))!.status !== 'approved') continue;
    const tdsAcc = (await one(tx, `select id from app.ledger_accounts where system_key = 'tds_payable'`))!.id;
    const tds = Math.round(amount / 2 * 0.02) * 100;
    const j = await post(tx, treasurer, { kind: 'payment', date: addDays(today, -1) > `${today.slice(0, 8)}01` ? addDays(today, -1) : today, source: 'voucher',
      narration: `${vo.ref}: ${v}. ${b.title}: 50% advance`, reference: `NEFT${880100 + i}`, mode: 'neft', vendorId: await vendor(v),
      lines: [{ accountId: acct, debit: half * 100, nodeId: root, vendorId: await vendor(v) }, { accountId: bank, credit: half * 100 - tds },
        { accountId: tdsAcc, credit: tds, vendorId: await vendor(v) }] });
    await tx.query(`update app.vouchers set status = 'paid', journal_id = $2 where id = $1`, [vo.id, j.id]);
    await tx.query(`update app.work_orders set status = 'in_progress', started_at = now() where id = $1`, [w.id]);
  }
  console.log('  Riverside Commons: purchases at every step of Buying');
}

// ---------------------------------------------------------------- the campus books
async function campusBooks(tx: Tx) {
  const today = localNow(TZ).day, month = firstOf(today), last = monthBefore(month);
  const geetha = (await one(tx, `select id from app.people where full_name = 'Geetha Srinivasan' order by created_at limit 1`))!.id;
  const treasurer = actorFor(geetha, 'Geetha Srinivasan', ['finance.manage', 'finance.view']);
  const node = async (name: string) => (await one(tx, `select id from app.property_nodes where name = $1`, [name]))!.id as string;
  const root = (await one(tx, `select id from app.property_nodes where parent_id is null`))!.id as string;
  const acc = async (code: string) => (await one(tx, `select id from app.ledger_accounts where code = $1`, [code]))!.id as string;
  const bank = await acc('1000');
  const accounts = async (codes: string[]) => { const out = []; for (const c of codes) out.push(await acc(c)); return out; };

  // Once: CAM moves from a fixed amount per shop and office to a share of the costs booked to each block.
  if (!await one(tx, `select 1 from app.charge_plans where name = $1`, [CAM_PLANS[0][0]])) {
    const old = await one(tx, `select id from app.charge_plans where name = 'Shared costs (CAM): shops and offices' and active`);
    if (old) {
      await tx.query(`update app.charge_plans set active = false where id = $1`, [old.id]);
      // This month's fixed CAM bills give way to the bills on last month's actual costs.
      for (const r of await many(tx, `select r.id, r.journal_id from app.billing_runs r where r.plan_id = $1 and r.status = 'posted' and r.issue_on >= $2
          and not exists (select 1 from app.journals x where x.reverses_id = r.journal_id)`, [old.id, month]))
        await reverse(tx, treasurer, r.journal_id, 'Replaced by CAM on last month\'s actual costs', today);
    }
    for (const [name, place, uses] of CAM_PLANS)
      await tx.query(`insert into app.charge_plans (ref, name, frequency, basis, area_field, scope_node_id, space_uses, bill_to, cost_account_ids, markup_pct, gst_pct,
          account_id, due_days, created_by) values (app.next_ref('plan', 'BP'), $1, 'monthly', 'share', 'super_sqft', $2, $3, 'occupier', $4, 10, 18, $5, 15, $6)`,
        [name, await node(place), uses, await accounts(SHARED_ACCOUNTS), await acc('4005'), geetha]);
    console.log('  Riverside Commons: CAM now shares each block\'s actual costs');
  }

  // Last month's common-area costs, allocated to the office block and the arcade by their share.
  if (!await one(tx, `select 1 from app.journals where narration like $1`, [`Common-area costs of ${monthWords(last)} allocated%`])) {
    const spent = await many(tx, `select l.account_id, a.code, sum(l.debit_paise - l.credit_paise)::bigint as v from app.journal_lines l
      join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id join app.ledger_accounts a on a.tenant_id = l.tenant_id and a.id = l.account_id
      where a.code = any ($1) and j.txn_date between $2 and $3 and (l.node_id is null or l.node_id = $4) group by 1, 2 having sum(l.debit_paise - l.credit_paise) > 0`,
      [SHARED_ACCOUNTS, last, endOf(last), root]);
    if (spent.length) {
      const lines: { accountId: string; debit?: number; credit?: number; nodeId: string; memo: string }[] = [];
      for (const sp of spent) {
        let moved = 0;
        for (const [place, share] of BLOCK_SHARE) {
          const v = Math.round(Number(sp.v) * share / 100) * 100;
          moved += v;
          lines.push({ accountId: sp.account_id, debit: v, nodeId: await node(place), memo: `${Math.round(share * 100)}% to ${place}` });
        }
        lines.push({ accountId: sp.account_id, credit: moved, nodeId: root, memo: 'Allocated to the blocks' });
      }
      await post(tx, treasurer, { kind: 'journal', date: endOf(last), source: 'seed',
        narration: `Common-area costs of ${monthWords(last)} allocated to the office block (16%) and the retail arcade (4%), by sub-meter and floor area`, lines });
    }
  }

  // This month's bills, once, on the first: maintenance for the homes, CAM on last month's costs.
  for (const p of await many(tx, `select c.id, c.name, c.basis from app.charge_plans c where c.active and c.frequency = 'monthly'
      and not exists (select 1 from app.billing_runs r where r.plan_id = c.id and r.status <> 'cancelled' and r.issue_on >= $1)`, [month])) {
    const r = await draftRun(tx, treasurer, null, { planId: p.id, issueOn: month,
      periodLabel: p.basis === 'share' ? `${monthWords(month)} (on ${monthWords(last)} costs)` : monthWords(month),
      ...(p.basis === 'share' ? { costFrom: last, costTo: endOf(last) } : {}) }).catch(e => { console.log(`  ${p.name}: ${(e as Error).message}`); return null; });
    if (r) { await postRun(tx, treasurer, null, r.id); console.log(`  Riverside Commons: ${p.name} billed for ${monthWords(month)}`); }
  }

  // Payments come in day by day: each home and office pays on its own day of the month; a few never do.
  const day = Number(today.slice(8, 10));
  const owing = await many(tx, `select l.unit_id, u.label, sum(l.amount_paise + l.gst_paise)::bigint as v from app.billing_run_lines l
    join app.billing_runs r on r.tenant_id = l.tenant_id and r.id = l.run_id and r.status = 'posted' and r.issue_on >= $1
    join app.units u on u.tenant_id = l.tenant_id and u.id = l.unit_id
    where not exists (select 1 from app.journals x where x.reverses_id = r.journal_id)
      and not exists (select 1 from app.journal_lines rl join app.journals rj on rj.tenant_id = rl.tenant_id and rj.id = rl.journal_id
        where rl.unit_id = l.unit_id and rj.kind = 'receipt' and rj.txn_date >= $1)
    group by 1, 2`, [month]);
  const recv = await acc('1100');
  let paid = 0;
  for (const o of owing) {
    const h = hash(o.unit_id + month);
    const payDay = 2 + (h % 18);
    if (h % 23 === 0 || payDay > day) continue;
    const unit = await one(tx, `select node_id from app.units where id = $1`, [o.unit_id]);
    await post(tx, treasurer, { kind: 'receipt', date: addDays(month, payDay - 1), narration: `Payment from ${o.label}`, reference: `UTR${5100000 + (h % 899999)}`,
      mode: h % 5 === 0 ? 'neft' : 'upi', unitId: o.unit_id, source: 'seed',
      lines: [{ accountId: bank, debit: Number(o.v) }, { accountId: recv, credit: Number(o.v), unitId: o.unit_id, nodeId: unit!.node_id }] });
    paid++;
  }
  if (paid) console.log(`  Riverside Commons: ${paid} payments received`);

  // The bank statements for last month arrive by the third; the books stay open from last month on, to be closed in the demo.
  for (const acct of await many(tx, `select id, reconciled_through::text as r from app.ledger_accounts where cash_kind = 'bank' and archived_at is null`)) {
    if (day < 3 || (acct.r && acct.r >= endOf(last))) continue;
    const bank = acct.id as string;
    const from = acct.r ? addDays(acct.r, 1) : (await one(tx, `select coalesce(min(j.txn_date), $2::date)::text as d from app.journal_lines l
      join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id where l.account_id = $1`, [bank, last]))!.d;
    const bal = Number((await one(tx, `select coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint as b from app.journal_lines l
      join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id where l.account_id = $1 and j.txn_date <= $2`, [bank, endOf(last)]))!.b);
    const open = Number((await one(tx, `select coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint as b from app.journal_lines l
      join app.journals j on j.tenant_id = l.tenant_id and j.id = l.journal_id where l.account_id = $1 and j.txn_date < $2`, [bank, from]))!.b);
    await tx.query(`insert into app.bank_statements (account_id, period_start, period_end, opening_paise, closing_paise, status, created_by, reconciled_at)
      values ($1, $2, $3, $4, $5, 'reconciled', $6, now())`, [bank, from, endOf(last), open, bal, geetha]);
    await tx.query(`update app.ledger_accounts set reconciled_through = $2 where id = $1`, [bank, endOf(last)]);
  }
  await tx.query(`update app.finance_settings set books_closed_through = greatest(books_closed_through, $1::date)`, [addDays(last, -1)]);
}

// ---------------------------------------------------------------- the operator's invoices
async function operatorInvoices(pool: pg.Pool, platform: pg.Pool, op: string, campus: string) {
  const today = localNow(TZ).day, month = firstOf(today), last = monthBefore(month);
  const sites = (await platform.query(`select t.id, t.slug from app.tenants t where t.slug = any ($1)`, [['riverside-commons', 'palm-meadows', 'maple-court']])).rows;
  const contracts = await withOperator(pool, op, tx => many(tx, `select c.id, c.services, c.starts_on::text as starts_on, cs.tenant_id, cs.monthly_fee_paise
    from app.service_contracts c join app.contract_sites cs on cs.operator_id = c.operator_id and cs.contract_id = c.id`));
  const staff = await withOperator(pool, op, tx => one(tx, `select id from app.operator_staff where role = 'portfolio_head' order by created_at limit 1`));
  if (!staff) return;
  const issueOn = addDays(month, today > month ? 1 : 0);
  for (const site of sites) {
    const c = contracts.find(x => x.tenant_id === site.id);
    if (!c) continue;
    const has = await withOperator(pool, op, tx => one(tx, `select 1 from app.operator_invoices where tenant_id = $1 and month = $2 and status <> 'cancelled'`, [site.id, month]));
    if (has) continue;
    const measured = c.starts_on <= last ? await withTenant(pool, site.id, tx => periodScore(tx, last, endOf(last), categoriesFor(c.services))) : null;
    const credit = measured ? serviceCredit(measured, { perPoint: 1, cap: 10 }) : { points: 0, pctOfFee: 0 };
    // The campus's first invoice on the platform is the one its treasurer has already paid this month.
    const paidVoucher = site.id === campus && !(await withTenant(pool, site.id, tx => one(tx, `select 1 from app.operator_invoices`)))
      ? await withTenant(pool, site.id, tx => one(tx, `select v.id, v.amount_paise, v.status, j.txn_date::text as paid_on, j.reference from app.vouchers v
          left join app.journals j on j.tenant_id = v.tenant_id and j.id = v.journal_id
          where v.payee like 'Demo Facility Services%' and v.vendor_id is null and v.created_at >= $1::date order by v.created_at desc limit 1`, [month])) : null;
    let fee = Number(c.monthly_fee_paise ?? 0) || FEES[site.slug] || 34000000;
    let creditPaise = Math.round(fee * credit.pctOfFee / 100 / 100) * 100;
    let gst = Math.round((fee - creditPaise) * 0.18 / 100) * 100;
    if (paidVoucher) {
      const total = Number(paidVoucher.amount_paise);
      fee = Math.round(total / 1.18 / (1 - credit.pctOfFee / 100) / 100) * 100;
      creditPaise = Math.round(fee * credit.pctOfFee / 100 / 100) * 100;
      gst = total - (fee - creditPaise);
    }
    if (site.slug === 'maple-court' && !c.monthly_fee_paise) {
      // Left for the operator's office to raise in the demo.
      await platform.query(`select platform.set_contract_terms($1, $2, $3, $4, 18, 1, 10, 'DFS')`, [op, c.id, site.id, fee]);
      continue;
    }
    if (!c.monthly_fee_paise) await platform.query(`select platform.set_contract_terms($1, $2, $3, $4, 18, 1, 10, 'DFS')`, [op, c.id, site.id, fee]);
    if (site.slug === 'maple-court') continue;
    const note = creditNote(measured, credit, { perPoint: 1, cap: 10 }, last);
    const id = await withOperator(pool, op, async tx => {
      const fy = (() => { const y = +today.slice(0, 4), m = +today.slice(5, 7); const s0 = m >= 4 ? y : y - 1; return `${s0}-${String(s0 + 1).slice(2)}`; })();
      const n = (await one(tx, `select count(*)::int as n from app.operator_invoices where ref like $1`, [`DFS/${fy}/%`]))!.n + 1;
      return (await one(tx, `insert into app.operator_invoices (tenant_id, contract_id, ref, month, credit_month, issue_on, due_on, fee_paise, credit_paise, credit_note,
          measured, gst_pct, gst_paise, total_paise, status, prepared_by, issued_by, issued_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 18, $12, $13, 'issued', $14, $14, $15) returning id`,
        [site.id, c.id, `DFS/${fy}/${String(n).padStart(4, '0')}`, month, measured ? last : null, issueOn, addDays(issueOn, 15), fee, creditPaise, note,
          JSON.stringify(measured ?? {}), gst, fee - creditPaise + gst, staff.id, zonedInstant(issueOn, '10:00', TZ)]))!.id as string;
    });
    if (paidVoucher) await withTenant(pool, site.id, async tx => {
      // The campus accepted it and paid it with this voucher.
      const inv = (await one(tx, `select ref, issue_on::text as issue_on from app.operator_invoices where id = $1`, [id]))!;
      const geetha = (await one(tx, `select id from app.people where full_name = 'Geetha Srinivasan' order by created_at limit 1`))!.id;
      const vendor = await one(tx, `select id from app.vendors where operator_id = $1`, [op])
        ?? await one(tx, `insert into app.vendors (ref, name, categories, notes, operator_id, created_by) values (app.next_ref('vendor', 'VN'), 'Demo Facility Services',
            '{security,housekeeping,general}', 'Runs the site under contract DFS-RC-IFM-26.', $1, $2) returning id`, [op, geetha]);
      await tx.query(`update app.vouchers set vendor_id = $2, payee = 'Demo Facility Services', invoice_no = $3, invoice_date = $4,
          description = $5 where id = $1`, [paidVoucher.id, vendor!.id, inv.ref, inv.issue_on,
        `Demo Facility Services, integrated facility management: ${monthWords(month)}. Fee less service credit for ${monthWords(last)}, plus GST.`]);
      await tx.query(`update app.operator_invoices set status = 'accepted', decided_by = $2, decided_at = $3, voucher_id = $4 where id = $1`,
        [id, geetha, zonedInstant(addDays(issueOn, 1), '11:00', TZ), paidVoucher.id]);
      if (paidVoucher.status === 'paid')
        await tx.query(`update app.operator_invoices set status = 'paid', paid_on = $2, paid_reference = $3 where id = $1`, [id, paidVoucher.paid_on, paidVoucher.reference ?? 'NEFT']);
    });
    console.log(`  Demo Facility Services: ${monthWords(month)} invoice for ${site.slug}${paidVoucher ? ', accepted and paid' : ', issued'}`);
  }
}

// ---------------------------------------------------------------- bookings
const FACILITIES: { name: string; kind: string; place: string; openTo: string[]; opens: string; closes: string; max: number; perMonth: number; fee: number;
  feePer: string; deposit: number; approval: boolean; cancel: number; capacity: number | null; rules: string }[] = [
  { name: 'Clubhouse party hall', kind: 'hall', place: 'Riverside Commons', openTo: ['home'], opens: '10:00', closes: '22:00', max: 5, perMonth: 2, fee: 300000,
    feePer: 'booking', deposit: 500000, approval: true, cancel: 48, capacity: 80, rules: 'Music off by 22:00. Decorations without nails or tape on the walls. The hall is checked after each party; damage is taken from the deposit.' },
  { name: 'Tennis court', kind: 'court', place: 'Riverside Commons', openTo: ['home', 'office'], opens: '06:00', closes: '21:00', max: 2, perMonth: 8, fee: 0,
    feePer: 'booking', deposit: 0, approval: false, cancel: 2, capacity: 4, rules: 'Non-marking shoes only.' },
  { name: 'Badminton court', kind: 'court', place: 'Riverside Commons', openTo: ['home'], opens: '06:00', closes: '22:00', max: 1, perMonth: 12, fee: 0,
    feePer: 'booking', deposit: 0, approval: false, cancel: 2, capacity: 4, rules: '' },
  { name: 'Meeting room, office block', kind: 'other', place: 'Office block', openTo: ['office'], opens: '08:00', closes: '20:00', max: 4, perMonth: 20, fee: 50000,
    feePer: 'hour', deposit: 0, approval: false, cancel: 4, capacity: 12, rules: 'Screen and video call kit in the cupboard; return the remote to the front desk.' },
];

async function campusBookings(tx: Tx) {
  const today = localNow(TZ).day, start = historyStart(today);
  const ppl = new Map((await many(tx, `select id, full_name from app.people`)).map(p => [p.full_name as string, p.id as string]));
  const unit = async (label: string) => (await one(tx, `select id, node_id from app.units where label = $1`, [label]))!;
  const recv = (await one(tx, `select id from app.ledger_accounts where system_key = 'receivables'`))!.id;
  const income = (await one(tx, `select id from app.ledger_accounts where system_key = 'bookings'`))!.id;
  const held = (await one(tx, `select id from app.ledger_accounts where system_key = 'deposits_held'`))!.id;
  const desk = actorFor(ppl.get('Nisha Fernandes')!, 'Nisha Fernandes', ['bookings.manage']);
  const fac = new Map<string, any>();
  const homesWithPeople = () => many(tx, `select u.id, u.label, u.node_id, coalesce((select o.person_id from app.ownerships o where o.unit_id = u.id and o.ends_on is null limit 1),
      (select oc.person_id from app.occupancies oc where oc.unit_id = u.id and oc.ends_on is null limit 1)) as person
    from app.units u join app.unit_types t on t.tenant_id = u.tenant_id and t.id = u.unit_type_id where t.space_use = 'home'`).then(r => r.filter(x => x.person));
  const book = async (plan: [string, string, number, number, string, string][]) => {
    let made = 0;
    for (const [fname, day, hour, hours, label, person] of plan) {
      const f = fac.get(fname), u = await unit(label);
      const startsAt = zonedInstant(day, `${String(hour).padStart(2, '0')}:00`, TZ), endsAt = zonedInstant(day, `${String(hour + hours).padStart(2, '0')}:00`, TZ);
      if (await one(tx, `select 1 from app.bookings where facility_id = $1 and status in ('requested', 'confirmed') and starts_at < $3 and ends_at > $2`, [f.id, startsAt, endsAt])) continue;
      const future = day > today;
      const cancelled = !future && rand() < 0.06;
      const fee = f.fee_per === 'hour' ? Number(f.fee_paise) * hours : Number(f.fee_paise);
      const ahead = addDays(day, -between(2, 9));
      // A charged booking is made no earlier than 30 days back, so its charge never lands in a closed month.
      const floor = fee + Number(f.deposit_paise) ? addDays(today, -30) : start;
      const created = ahead < floor ? floor : ahead > today ? today : ahead;
      const ref = (await one(tx, `select app.next_ref('booking', 'BK') as ref`))!.ref;
      const b = (await one(tx, `insert into app.bookings (ref, facility_id, unit_id, person_id, starts_at, ends_at, status, fee_paise, deposit_paise, decided_by, decided_at,
          guests, purpose, created_at) values ($1, $2, $3, $4, $5, $6, 'confirmed', $7, $8, $9, $10, $11, $12, $13) returning id`,
        [ref, f.id, u.id, person, startsAt, endsAt, fee, f.deposit_paise, desk.personId, zonedInstant(created, '12:00', TZ),
          fname.includes('party') ? between(25, 70) : null, fname.includes('party') ? ['Birthday party', 'Anniversary dinner', 'Housewarming lunch', 'Kids\' party'][between(0, 3)] : '',
          zonedInstant(created, '09:30', TZ)]))!.id;
      const charge = fee + Number(f.deposit_paise);
      let journal: string | null = null;
      if (charge) journal = (await post(tx, desk, { kind: 'charge', date: created, dueOn: day, narration: `${fname}: ${day} (${ref})`, unitId: u.id, source: 'booking',
        lines: [{ accountId: recv, debit: charge, unitId: u.id, nodeId: u.node_id }, ...(fee ? [{ accountId: income, credit: fee, memo: ref }] : []),
          ...(Number(f.deposit_paise) ? [{ accountId: held, credit: Number(f.deposit_paise), unitId: u.id, memo: `Deposit, ${ref}` }] : [])] })).id;
      await tx.query(`update app.bookings set charge_journal_id = $2 where id = $1`, [b, journal]);
      if (cancelled) {
        const r = journal ? await reverse(tx, desk, journal, `${ref} cancelled`, addDays(day, -3) > created ? addDays(day, -3) : created) : null;
        await tx.query(`update app.bookings set status = 'cancelled', cancelled_by = $2, cancelled_at = $3, cancel_note = 'Plans changed', refund_journal_id = $4 where id = $1`,
          [b, person, zonedInstant(created, '18:00', TZ), r?.id ?? null]);
      } else if (!future && Number(f.deposit_paise) && day < addDays(today, -1)) {
        // Deposits come back the day after; once in a while part is kept.
        const kept = rand() < 0.15 ? 100000 : 0;
        const j = await post(tx, desk, { kind: 'journal', date: addDays(day, 1), source: 'booking', unitId: u.id,
          narration: `${ref}: deposit ${kept ? 'returned, ₹1,000 kept: a stained carpet' : 'returned in full'}`,
          lines: [{ accountId: held, debit: Number(f.deposit_paise), unitId: u.id }, { accountId: recv, credit: Number(f.deposit_paise) - kept, unitId: u.id, nodeId: u.node_id },
            ...(kept ? [{ accountId: income, credit: kept, memo: 'Kept from the deposit: a stained carpet' }] : [])] });
        await tx.query(`update app.bookings set deposit_journal_id = $2, deposit_kept_paise = $3 where id = $1`, [b, j.id, kept]);
      }
      made++;
    }
    return made;
  };
  if (!await one(tx, `select 1 from app.facilities where bookable limit 1`)) {
    for (const f of FACILITIES) {
      const n = (await one(tx, `select id from app.property_nodes where name = $1`, [f.place]))!.id;
      await tx.query(`insert into app.facilities (node_id, name, kind, bookable, capacity, open_to, opens_at, closes_at, slot_minutes, max_hours, days_ahead, per_month,
          fee_paise, fee_per, deposit_paise, needs_approval, cancel_hours, rules) values ($1, $2, $3, true, $4, $5, $6, $7, 60, $8, 30, $9, $10, $11, $12, $13, $14, $15)
        on conflict (tenant_id, name) do update set bookable = true`,
        [n, f.name, f.kind, f.capacity, f.openTo, f.opens, f.closes, f.max, f.perMonth, f.fee, f.feePer, f.deposit, f.approval, f.cancel, f.rules]);
    }
    for (const f of await many(tx, `select * from app.facilities where bookable`)) fac.set(f.name, f);
    // The last four weeks and the next ten days.
    const homes = await homesWithPeople();
    const offices = [['O-301', 'Kavitha Iyer'], ['O-201', 'Rekha Pillai'], ['O-404', 'Mohan Rao']];
    const plan: [string, string, number, number, string, string][] = [];   // facility, day, start hour, hours, unit label, person
    for (let d = -28; d <= 10; d++) {
      const day = addDays(today, d), dow = new Date(day + 'T00:00:00Z').getUTCDay();
      if ((dow === 6 || dow === 0) && d !== 0) { const h = homes[between(0, homes.length - 1)]; plan.push(['Clubhouse party hall', day, between(17, 18), 4, h.label, h.person]); }
      for (let k = 0, n = between(0, 2); k < n; k++) { const h = homes[between(0, homes.length - 1)]; plan.push(['Tennis court', day, between(6, 8) + k * 11, 1, h.label, h.person]); }
      if (rand() < 0.5) { const h = homes[between(0, homes.length - 1)]; plan.push(['Badminton court', day, between(18, 20), 1, h.label, h.person]); }
      if (dow >= 1 && dow <= 5 && rand() < 0.6) { const [l, p] = offices[between(0, 2)]; plan.push(['Meeting room, office block', day, between(10, 15), 2, l, ppl.get(p)!]); }
    }
    // Named bookings the demo people can find: Rahul's tennis tomorrow morning, Kavitha's meeting room tomorrow.
    plan.push(['Tennis court', addDays(today, 1), 7, 1, 'A-504', ppl.get('Rahul Menon')!], ['Meeting room, office block', addDays(today, 1), 10, 2, 'O-301', ppl.get('Kavitha Iyer')!]);
    const made = await book(plan);
    console.log(`  Riverside Commons: ${made} facility bookings`);
  }
  // Before the first booking, back to the start of the history: the courts only. They are free, so
  // nothing is posted into months whose books are closed.
  const firstDay = (await one(tx, `select min((starts_at at time zone 'Asia/Kolkata')::date)::text as d from app.bookings`))?.d as string | null;
  if (firstDay && firstDay > addDays(start, 3)) {
    if (!fac.size) for (const f of await many(tx, `select * from app.facilities where bookable`)) fac.set(f.name, f);
    const homes = await homesWithPeople();
    const plan: [string, string, number, number, string, string][] = [];
    for (let day = start; day < firstDay; day = addDays(day, 1)) {
      for (let k = 0, n = between(0, 2); k < n; k++) { const h = homes[between(0, homes.length - 1)]; plan.push(['Tennis court', day, between(6, 8) + k * 11, 1, h.label, h.person]); }
      if (rand() < 0.5) { const h = homes[between(0, homes.length - 1)]; plan.push(['Badminton court', day, between(18, 20), 1, h.label, h.person]); }
    }
    console.log(`  Riverside Commons: ${await book(plan)} earlier court bookings`);
  }
  // Always one party hall request waiting for the desk: Farida's, on the next free Saturday evening.
  const hall = await one(tx, `select * from app.facilities where name = 'Clubhouse party hall'`);
  if (hall && !await one(tx, `select 1 from app.bookings where facility_id = $1 and status = 'requested' and starts_at > now()`, [hall.id])) {
    const c402 = await unit('C-402');
    for (let d = 2; d <= 20; d++) {
      const day = addDays(today, d);
      if (new Date(day + 'T00:00:00Z').getUTCDay() !== 6) continue;
      const startsAt = zonedInstant(day, '18:00', TZ), endsAt = zonedInstant(day, '22:00', TZ);
      if (await one(tx, `select 1 from app.bookings where facility_id = $1 and status in ('requested', 'confirmed') and starts_at < $3 and ends_at > $2`, [hall.id, startsAt, endsAt])) continue;
      await tx.query(`insert into app.bookings (ref, facility_id, unit_id, person_id, starts_at, ends_at, status, fee_paise, deposit_paise, guests, purpose)
        values (app.next_ref('booking', 'BK'), $1, $2, $3, $4, $5, 'requested', $6, $7, 60, 'Daughter''s engagement dinner')`,
        [hall.id, c402.id, ppl.get('Farida Begum'), startsAt, endsAt, hall.fee_paise, hall.deposit_paise]);
      break;
    }
  }
}
