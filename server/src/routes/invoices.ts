// An operator's monthly invoice to its client, for each site a contract covers.
//
// The invoice is the site's monthly fee for the month, less a service credit for the month before,
// worked out from how the site did on the work the contract covers (requests fixed within time and
// planned checks on time, against the contract's target), plus GST.
//
// The operator's office prepares and issues it at the operator's address (operator-bound). The site
// sees it only once issued; its treasurer accepts it, which raises a payment voucher through the
// site's own approval rules, or disputes it with a reason (site-bound). Paying the voucher marks the
// invoice paid for both. The database keeps each side to its own part (0015).
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { many, one, withTenant, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { rupee } from '../services/ledger.ts';
import { addDays, localNow } from '../services/schedule.ts';
import { categoriesFor, periodScore, serviceCredit } from '../services/sla.ts';
import { canKeepBooks, canViewBooks, createVoucher, VOUCHER_INPUT } from './finance.ts';
import { idParam, text, uuid, z } from './z.ts';

const TZ = 'Asia/Kolkata';
const month = z.string().regex(/^\d{4}-\d{2}$/, 'use YYYY-MM').transform(m => `${m}-01`);
const monthEnd = (first: string) => addDays(new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7), 1)).toISOString().slice(0, 10), -1);
const prevMonth = (first: string) => new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
export const monthWords = (first: string) => new Date(first + 'T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fyLabel = (day: string) => { const y = +day.slice(0, 4), m = +day.slice(5, 7); const s = m >= 4 ? y : y - 1; return `${s}-${String(s + 1).slice(2)}`; };

const INVOICE_COLS = `i.id, i.ref, i.tenant_id, i.contract_id, i.month::text as month, i.credit_month::text as credit_month, i.issue_on::text as issue_on,
  i.due_on::text as due_on, i.fee_paise, i.credit_paise, i.credit_note, i.measured, i.gst_pct, i.gst_paise, i.total_paise, i.status, i.issued_at,
  i.decided_at, i.dispute_note, i.voucher_id, i.paid_on::text as paid_on, i.paid_reference, i.cancelled_at, i.cancel_note, i.created_at`;

// What the invoice for one site and month comes to. Reads the contract in the operator's transaction,
// then the site's service levels in the site's own transaction.
async function workOut(run: Runner, svc: Services, req: any, contractId: string, siteId: string, first: string) {
  const c = await run.operator(req, async ({ tx, staff }) => {
    if (!['portfolio_head', 'operator_admin', 'back_office'].includes(staff.role)) forbidden();
    return one(tx, `select c.id, c.ref, c.title, c.services, c.status, c.starts_on::text as starts_on, c.ends_on::text as ends_on, c.gst_pct, c.credit_per_point_pct,
        c.credit_cap_pct, c.invoice_prefix, cs.monthly_fee_paise, cl.name as client, t.brand_name as site
      from app.service_contracts c join app.contract_sites cs on cs.operator_id = c.operator_id and cs.contract_id = c.id and cs.tenant_id = $2
      join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id
      join app.tenants t on t.id = cs.tenant_id where c.id = $1`, [contractId, siteId]);
  }) ?? notFound('That contract and site');
  if (!c.monthly_fee_paise) fail(400, `Set the monthly fee for ${c.site} under ${c.ref} first.`, 'invalid');
  if (c.status !== 'live' || c.starts_on > monthEnd(first) || (c.ends_on && c.ends_on < first)) fail(400, `${c.ref} is not live in ${monthWords(first)}.`, 'invalid');
  const fee = Number(c.monthly_fee_paise);
  // The credit is for the month before, if the contract ran then.
  const creditMonth = prevMonth(first);
  const measured = c.starts_on <= creditMonth
    ? await withTenant(svc.pool, siteId, tx => periodScore(tx, creditMonth, monthEnd(creditMonth), categoriesFor(c.services))) : null;
  const credit = measured ? serviceCredit(measured, { perPoint: Number(c.credit_per_point_pct), cap: Number(c.credit_cap_pct) }) : { points: 0, pctOfFee: 0 };
  const creditPaise = Math.round(fee * credit.pctOfFee / 100 / 100) * 100;
  // GST to the nearest rupee, as on the invoice.
  const gst = Math.round((fee - creditPaise) * Number(c.gst_pct) / 100 / 100) * 100;
  const note = creditNote(measured, credit, { perPoint: Number(c.credit_per_point_pct), cap: Number(c.credit_cap_pct) }, creditMonth);
  return { contract: c, fee, creditMonth: measured ? creditMonth : null, creditPaise, note, measured: measured ?? {}, gstPct: Number(c.gst_pct), gst,
    total: fee - creditPaise + gst };
}

// The service credit in words, as the invoice shows it.
export function creditNote(measured: { target: number; fixPct: number | null; plannedPct: number | null } | null, credit: { points: number; pctOfFee: number },
  terms: { perPoint: number; cap: number }, creditMonth: string) {
  const pct = (v: number | null) => v === null ? 'nothing to measure' : `${v.toLocaleString('en-IN')}%`;
  if (!measured) return 'No service credit: the contract had not started the month before.';
  if (credit.points === 0) return `No service credit: ${monthWords(creditMonth)} met the ${measured.target}% target (requests fixed within time ${pct(measured.fixPct)}, `
    + `planned checks on time ${pct(measured.plannedPct)}).`;
  return `Service credit for ${monthWords(creditMonth)}: requests fixed within time ${pct(measured.fixPct)} and planned checks on time ${pct(measured.plannedPct)} `
    + `against ${measured.target}%, ${credit.points} points short × ${terms.perPoint}% = ${credit.pctOfFee}% of the fee${credit.pctOfFee === terms.cap ? ' (the cap)' : ''}.`;
}

async function event(tx: Tx, staffId: string, action: string, id: string | null, summary: string) {
  await tx.query(`insert into app.operator_events (staff_id, action, entity_type, entity_id, summary) values ($1, $2, 'operator_invoice', $3, $4)`,
    [staffId, action, id, summary.slice(0, 500)]);
}

export async function invoiceRoutes(app: FastifyInstance, run: Runner, svc: Services) {
  // ================================================================ the operator's office
  app.get('/api/operator/invoices', async req => run.operator(req, async ({ tx, staff }) => {
    if (!['portfolio_head', 'operator_admin', 'back_office'].includes(staff.role)) forbidden();
    const invoices = await many(tx, `select ${INVOICE_COLS}, c.ref as contract_ref, c.title as contract, cl.name as client, t.brand_name as site
      from app.operator_invoices i join app.service_contracts c on c.operator_id = i.operator_id and c.id = i.contract_id
      join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id join app.tenants t on t.id = i.tenant_id
      order by i.month desc, t.brand_name limit 200`);
    // This month's invoice not yet raised, for each live contract site with a fee.
    const first = localNow(TZ).day.slice(0, 8) + '01';
    const toRaise = await many(tx, `select c.id as contract_id, cs.tenant_id as site_id, c.ref as contract_ref, c.title as contract, cl.name as client,
        t.brand_name as site, cs.monthly_fee_paise
      from app.service_contracts c join app.contract_sites cs on cs.operator_id = c.operator_id and cs.contract_id = c.id
      join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id join app.tenants t on t.id = cs.tenant_id
      where c.status = 'live' and c.starts_on <= $1::date and (c.ends_on is null or c.ends_on >= $1::date) and cs.monthly_fee_paise is not null
        and not exists (select 1 from app.operator_invoices i where i.contract_id = c.id and i.tenant_id = cs.tenant_id and i.month = $1::date and i.status <> 'cancelled')
      order by t.brand_name`, [first]);
    const open = invoices.filter(i => ['issued', 'accepted', 'disputed'].includes(i.status));
    return { month: first, toRaise, invoices,
      totals: { outstanding: open.reduce((s, i) => s + Number(i.total_paise), 0), disputed: invoices.filter(i => i.status === 'disputed').length,
        overdue: open.filter(i => i.due_on < localNow(TZ).day).reduce((s, i) => s + Number(i.total_paise), 0) } };
  }));

  app.get('/api/operator/invoices/preview', async req => {
    const q = z.object({ contractId: uuid, siteId: uuid, month }).parse(req.query);
    const w = await workOut(run, svc, req, q.contractId, q.siteId, q.month);
    return { month: q.month, site: w.contract.site, client: w.contract.client, contractRef: w.contract.ref, fee: w.fee, credit: w.creditPaise, creditNote: w.note,
      measured: w.measured, gstPct: w.gstPct, gst: w.gst, total: w.total };
  });

  // A draft for one site and month; raising it again recalculates the draft.
  app.post('/api/operator/invoices', async req => {
    const b = z.object({ contractId: uuid, siteId: uuid, month }).parse(req.body);
    const w = await workOut(run, svc, req, b.contractId, b.siteId, b.month);
    return run.operator(req, async ({ tx, operator, staff }) => {
      if (!['portfolio_head', 'operator_admin'].includes(staff.role)) forbidden();
      await tx.query(`select pg_advisory_xact_lock(hashtextextended('operator_invoice:' || $1, 0))`, [operator.id]);
      const existing = await one(tx, `select id, status from app.operator_invoices where contract_id = $1 and tenant_id = $2 and month = $3 and status <> 'cancelled'`,
        [b.contractId, b.siteId, b.month]);
      if (existing && existing.status !== 'draft') fail(409, `The invoice for ${w.contract.site}, ${monthWords(b.month)} has already been issued.`, 'duplicate');
      const today = localNow(TZ).day;
      const values = [b.month, w.creditMonth, today, addDays(today, 15), w.fee, w.creditPaise, w.note, JSON.stringify(w.measured), w.gstPct, w.gst, w.total];
      if (existing) {
        await tx.query(`update app.operator_invoices set month = $2, credit_month = $3, issue_on = $4, due_on = $5, fee_paise = $6, credit_paise = $7, credit_note = $8,
          measured = $9, gst_pct = $10, gst_paise = $11, total_paise = $12 where id = $1`, [existing.id, ...values]);
        await event(tx, staff.id, 'invoice.recalculated', existing.id, `Draft for ${w.contract.site}, ${monthWords(b.month)}: ${rupee(w.total)}`);
        return { id: existing.id };
      }
      const prefix = w.contract.invoice_prefix ?? 'INV';
      const fy = fyLabel(today);
      const n = (await one(tx, `select count(*)::int as n from app.operator_invoices where ref like $1`, [`${prefix}/${fy}/%`]))!.n + 1;
      const ref = `${prefix}/${fy}/${String(n).padStart(4, '0')}`;
      const i = await one(tx, `insert into app.operator_invoices (tenant_id, contract_id, ref, month, credit_month, issue_on, due_on, fee_paise, credit_paise, credit_note,
          measured, gst_pct, gst_paise, total_paise, prepared_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
        [b.siteId, b.contractId, ref, ...values, staff.id]);
      await event(tx, staff.id, 'invoice.drafted', i!.id, `${ref}: ${w.contract.site}, ${monthWords(b.month)}, ${rupee(w.total)} (draft)`);
      return { id: i!.id, ref };
    });
  });

  app.post('/api/operator/invoices/:id/issue', async req => run.operator(req, async ({ tx, staff }) => {
    if (!['portfolio_head', 'operator_admin'].includes(staff.role)) forbidden();
    const i = await one(tx, `select i.*, t.brand_name as site from app.operator_invoices i join app.tenants t on t.id = i.tenant_id where i.id = $1`,
      [idParam.parse(req.params).id]) ?? notFound('That invoice');
    if (i.status !== 'draft') fail(409, 'Only a draft is issued.', 'closed');
    const today = localNow(TZ).day;
    await tx.query(`update app.operator_invoices set status = 'issued', issued_by = $2, issued_at = now(), issue_on = $3, due_on = $4 where id = $1`,
      [i.id, staff.id, today, addDays(today, 15)]);
    await event(tx, staff.id, 'invoice.issued', i.id, `${i.ref} issued to ${i.site}: ${rupee(Number(i.total_paise))}`);
    return { ok: true };
  }));

  app.post('/api/operator/invoices/:id/cancel', async req => run.operator(req, async ({ tx, staff }) => {
    if (!['portfolio_head', 'operator_admin'].includes(staff.role)) forbidden();
    const b = z.object({ note: text(500).refine(v => v.length >= 3, 'say why') }).parse(req.body);
    const i = await one(tx, `select * from app.operator_invoices where id = $1`, [idParam.parse(req.params).id]) ?? notFound('That invoice');
    if (!['draft', 'issued', 'disputed'].includes(i.status)) fail(409, 'An invoice the client has accepted or paid cannot be cancelled here.', 'closed');
    await tx.query(`update app.operator_invoices set status = 'cancelled', cancelled_at = now(), cancel_note = $2 where id = $1`, [i.id, b.note]);
    await event(tx, staff.id, 'invoice.cancelled', i.id, `${i.ref} cancelled: ${b.note}`);
    return { ok: true };
  }));

  // ================================================================ the site's side
  const SITE_SQL = `select ${INVOICE_COLS}, i.operator_id, o.name as operator, c.ref as contract_ref, c.title as contract, v.ref as voucher_ref,
      d.full_name as decided_by_name
    from app.operator_invoices i join app.operators o on o.id = i.operator_id
    join app.service_contracts c on c.operator_id = i.operator_id and c.id = i.contract_id
    left join app.vouchers v on v.tenant_id = i.tenant_id and v.id = i.voucher_id
    left join app.people d on d.tenant_id = i.tenant_id and d.id = i.decided_by`;

  app.get('/api/operator-invoices', async req => run.auth(req, async ({ tx, actor }) => {
    if (!canViewBooks(actor)) forbidden();
    return (await many(tx, `${SITE_SQL} order by i.month desc, i.issue_on desc limit 100`)).map(i => ({ ...i, canDecide: canKeepBooks(actor) }));
  }));
  app.get('/api/operator-invoices/:id', async req => run.auth(req, async ({ tx, actor }) => {
    if (!canViewBooks(actor)) forbidden();
    const i = await one(tx, `${SITE_SQL} where i.id = $1`, [idParam.parse(req.params).id]) ?? notFound('That invoice');
    return { ...i, canDecide: canKeepBooks(actor) && ['issued', 'disputed'].includes(i.status) };
  }));

  // Accepting raises a payment voucher, which then goes through the site's approval rules for spending.
  // Only the treasurer decides: the operator's own site manager never approves the operator's invoice.
  app.post('/api/operator-invoices/:id/accept', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!canKeepBooks(actor)) forbidden();
    const i = await one(tx, `${SITE_SQL} where i.id = $1`, [idParam.parse(req.params).id]) ?? notFound('That invoice');
    if (!['issued', 'disputed'].includes(i.status)) fail(409, 'This invoice has already been decided.', 'closed');
    // The operator as one of the site's vendors: found by its link, or by name, or added.
    const vendor = await one(tx, `select id from app.vendors where operator_id = $1`, [i.operator_id])
      ?? await one(tx, `update app.vendors set operator_id = $2 where lower(btrim(name)) = lower(btrim($1)) and operator_id is null returning id`, [i.operator, i.operator_id])
      ?? await one(tx, `insert into app.vendors (ref, name, categories, notes, operator_id, created_by) values (app.next_ref('vendor', 'VN'), $1,
          '{security,housekeeping,general}', $2, $3, $4) returning id`, [i.operator, `Runs the site under contract ${i.contract_ref}.`, i.operator_id, actor.personId]);
    const account = await one(tx, `select id from app.ledger_accounts where code = '5015' and archived_at is null`)
      ?? await one(tx, `select id from app.ledger_accounts where type = 'expense' and archived_at is null order by code limit 1`);
    const root = (await one(tx, `select id from app.property_nodes where parent_id is null`))!.id;
    // TDS on a contractor's work (section 194C), at 2% of the amount before GST.
    const taxable = Number(i.fee_paise) - Number(i.credit_paise);
    const tds = Math.round(taxable * 0.02);
    const v = await createVoucher(tx, actor, audit, VOUCHER_INPUT.parse({ vendorId: vendor!.id,
      description: `${i.operator}, ${i.contract}: ${monthWords(i.month)}. Fee ${rupee(Number(i.fee_paise))}${Number(i.credit_paise) ? `, less service credit ${rupee(Number(i.credit_paise))}` : ''}`
        + `, GST ${rupee(Number(i.gst_paise))}.`,
      amount: (Number(i.total_paise) / 100).toFixed(2), tds: (tds / 100).toFixed(2), accountId: account!.id, nodeId: root, invoiceNo: i.ref, invoiceDate: i.issue_on }));
    await tx.query(`update app.operator_invoices set status = 'accepted', decided_by = $2, decided_at = now(), voucher_id = $3 where id = $1`, [i.id, actor.personId, v.id]);
    await audit('operator_invoice.accepted', 'operator_invoice', i.id, `${i.ref} from ${i.operator} accepted; ${v.ref} sent for approval`);
    return { voucher: v };
  }));

  app.post('/api/operator-invoices/:id/dispute', async req => run.auth(req, async ({ tx, actor, audit }) => {
    if (!canKeepBooks(actor)) forbidden();
    const b = z.object({ note: text(1000).refine(v => v.length >= 3, 'say what is wrong') }).parse(req.body);
    const i = await one(tx, `${SITE_SQL} where i.id = $1`, [idParam.parse(req.params).id]) ?? notFound('That invoice');
    if (i.status !== 'issued') fail(409, 'Only an invoice waiting for a decision can be disputed here.', 'closed');
    await tx.query(`update app.operator_invoices set status = 'disputed', decided_by = $2, decided_at = now(), dispute_note = $3 where id = $1`, [i.id, actor.personId, b.note]);
    await audit('operator_invoice.disputed', 'operator_invoice', i.id, `${i.ref} from ${i.operator} disputed: ${b.note}`);
    return { ok: true };
  }));
}
