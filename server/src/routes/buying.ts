// Buying: every purchase in one list, from asking for quotes to the last payment, with the contracts
// that run the site and what has been spent with each vendor this year.
//
// It reads the quotes, vendor choices (decided through the approval rules), project contracts and
// vouchers that already exist; nothing here writes. Each purchase is at one step:
//   asking    quotes asked for, fewer than two in
//   choosing  quotes in, no vendor recommended yet
//   deciding  a vendor recommended, with the committee
//   signing   vendor approved; a project's contract not yet signed
//   working   approved (and signed), the work under way, nothing paid yet
//   paying    paid in part
//   done      paid in full, or the job closed
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { many, one } from '../db.ts';
import { forbidden } from '../errors.ts';
import { financeToday, fyOf, settings } from '../services/ledger.ts';
import { PLACE } from '../services/operations.ts';

export const STEPS = ['asking', 'choosing', 'deciding', 'signing', 'working', 'paying', 'done'] as const;

export async function buyingRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  app.get('/api/buying', async req => run.auth(req, async ({ tx, actor }) => {
    if (!actor.canAnywhere('procurement.view') && !actor.canAnywhere('procurement.manage')) forbidden();
    const day = await financeToday(tx);
    const fy = fyOf(day, (await settings(tx)).fy_start_month);
    const rows = await many(tx, `select w.id, w.ref, w.title, w.kind, w.status, w.category, w.estimate_paise, ${PLACE()} as place, w.created_at,
        (select count(*)::int from app.quotes q where q.work_order_id = w.id and q.replaced_by is null and q.withdrawn_at is null) as quotes,
        (select min(q.amount_paise + coalesce(q.gst_paise, 0)) from app.quotes q where q.work_order_id = w.id and q.replaced_by is null and q.withdrawn_at is null) as lowest,
        (select max(r.reply_by) from app.rfqs r where r.work_order_id = w.id) as reply_by,
        s.status as choice_status, s.ref as choice_ref, s.vendor as chosen_vendor, s.amount as chosen_amount,
        c.ref as contract_ref, c.signed_on, c.amount_paise + coalesce((select sum(x.delta_paise) from app.contract_changes x
          join app.approval_requests xr on xr.tenant_id = x.tenant_id and xr.id = x.approval_request_id
          where x.contract_id = c.id and xr.status = 'approved'), 0) as contract_amount,
        (select coalesce(sum(v.amount_paise), 0) from app.vouchers v where v.work_order_id = w.id and v.status = 'paid') as paid,
        (select coalesce(sum(v.amount_paise), 0) from app.vouchers v where v.work_order_id = w.id and v.status = 'submitted') as billed
      from app.work_orders w join app.property_nodes n on n.tenant_id = w.tenant_id and n.id = w.node_id
      left join lateral (select r.status, r.ref, vn.name as vendor, q.amount_paise + coalesce(q.gst_paise, 0) as amount
          from app.vendor_selections vs join app.approval_requests r on r.tenant_id = vs.tenant_id and r.id = vs.approval_request_id
          join app.quotes q on q.tenant_id = vs.tenant_id and q.id = vs.quote_id join app.vendors vn on vn.tenant_id = q.tenant_id and vn.id = q.vendor_id
          where vs.work_order_id = w.id and r.status in ('pending', 'approved') order by (r.status = 'approved') desc, vs.created_at desc limit 1) s on true
      left join app.contracts c on c.tenant_id = w.tenant_id and c.work_order_id = w.id
      where w.status <> 'cancelled'
        and (exists (select 1 from app.quotes q where q.work_order_id = w.id) or exists (select 1 from app.rfqs r where r.work_order_id = w.id) or c.id is not null)
      order by w.created_at desc limit 200`);
    const purchases = rows.map(r => {
      const amount = Number(r.contract_amount ?? r.chosen_amount ?? 0), paid = Number(r.paid);
      const step = r.choice_status === 'approved'
        ? (amount && paid >= amount) || (['closed'].includes(r.status) && paid > 0) ? 'done'
          : paid > 0 ? 'paying' : r.kind === 'project' && !r.signed_on ? 'signing' : 'working'
        : r.choice_status === 'pending' ? 'deciding' : r.contract_ref ? (r.signed_on ? (paid > 0 ? 'paying' : 'working') : 'signing')
        : r.quotes >= 2 || (r.quotes >= 1 && (!r.reply_by || r.reply_by < day)) ? 'choosing' : 'asking';
      return { ...r, amount: amount || null, paid, billed: Number(r.billed), step };
    });
    // The contracts that run the site: an operator's service contract (with its monthly fee and the
    // state of its latest invoice) and each signed project contract.
    const services = await many(tx, `select c.ref, c.title, c.services, c.starts_on, c.ends_on, c.status, app.contract_live(c.status, c.starts_on, c.ends_on) as live,
        o.name as operator, cs.monthly_fee_paise,
        (select json_build_object('ref', i.ref, 'month', i.month, 'status', i.status, 'total', i.total_paise) from app.operator_invoices i
          where i.contract_id = c.id and i.tenant_id = cs.tenant_id order by i.month desc limit 1) as latest_invoice
      from app.contract_sites cs join app.service_contracts c on c.operator_id = cs.operator_id and c.id = cs.contract_id
      join app.operators o on o.id = c.operator_id order by c.starts_on`);
    const vendors = await many(tx, `select vn.id, vn.ref, vn.name, vn.categories, vn.status, vn.operator_id is not null as operator,
        coalesce(sum(v.amount_paise) filter (where v.status = 'paid' and j.txn_date >= $1), 0)::bigint as paid_this_year,
        count(distinct v.id) filter (where v.status = 'submitted')::int as bills_open,
        (select count(*)::int from app.contracts c where c.vendor_id = vn.id) as contracts
      from app.vendors vn left join app.vouchers v on v.tenant_id = vn.tenant_id and v.vendor_id = vn.id
      left join app.journals j on j.tenant_id = v.tenant_id and j.id = v.journal_id
      group by vn.id order by paid_this_year desc, vn.name limit 50`, [fy.start]);
    const counts = Object.fromEntries(STEPS.map(s => [s, purchases.filter(p => p.step === s).length]));
    const open = await one(tx, `select coalesce(sum(amount_paise), 0)::bigint as v from app.vouchers where status = 'submitted'`);
    return { today: day, fy, steps: STEPS, counts, purchases, services, vendors, billsOpen: Number(open!.v),
      canManage: actor.canAnywhere('procurement.manage') };
  }));
}
