// The operator's office: the portfolio of sites its live contracts cover.
//
// These routes answer only at an operator's address, to its signed-in office staff. The list of sites
// comes from the operator's own contracts (operator-bound); each site's scorecard is then read in that
// site's own transaction (site-bound), as counts and percentages only. A site whose contract is not
// live is not opened at all.
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { many, withTenant } from '../db.ts';
import { forbidden } from '../errors.ts';
import { currentMonth, measures, monthCard, monthLabel, pointsShort, shiftMonth, type MonthCard } from '../services/scorecard.ts';
import { categoriesFor, serviceCredit, siteScorecard } from '../services/sla.ts';

// A month's card in a line: the measures, how many met their targets, and the service credit it earns
// the client on the contract's terms.
function compact(c: MonthCard, terms: { perPoint: number; cap: number }, feePaise: number | null) {
  const list = measures(c);
  const credit = serviceCredit(c, terms);
  return { month: c.month, label: monthLabel(c.from), partial: c.partial, target: c.target,
    met: list.filter(m => m.met === true).length, measured: list.filter(m => m.met !== null).length, short: pointsShort(c),
    measures: list.map(m => ({ key: m.key, label: m.label, value: m.value, target: m.target, met: m.met, count: m.count })),
    creditPct: credit.pctOfFee, creditPaise: feePaise ? Math.round(feePaise * credit.pctOfFee / 100 / 100) * 100 : null };
}

export async function operatorRoutes(app: FastifyInstance, run: Runner, svc: Services) {
  app.get('/api/operator/me', async req => run.operator(req, async ({ operator, staff }) => ({
    operator: { name: operator.name, slug: operator.slug }, person: { id: staff.id, name: staff.full_name, role: staff.role, phone: staff.phone_e164 },
  })));

  app.get('/api/operator/portfolio', async req => {
    const { contracts, operatorName, fees, invoices } = await run.operator(req, async ({ tx, operator, staff }) => {
      if (!['portfolio_head', 'operator_admin'].includes(staff.role)) forbidden();
      const contracts = await many(tx, `select c.id, c.ref, c.title, c.services, c.starts_on, c.ends_on, c.renewal_notice_days, c.status,
          c.credit_per_point_pct, c.credit_cap_pct, c.starts_on::text as starts_from,
          app.contract_live(c.status, c.starts_on, c.ends_on) as live, cl.name as client, cl.kind as client_kind,
          coalesce(array_agg(cs.tenant_id) filter (where cs.tenant_id is not null), '{}') as sites
        from app.service_contracts c
        join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id
        left join app.contract_sites cs on cs.operator_id = c.operator_id and cs.contract_id = c.id
       group by c.id, cl.name, cl.kind order by c.ends_on nulls last, c.ref`);
      const fees = await many(tx, `select contract_id, tenant_id, monthly_fee_paise from app.contract_sites`);
      const invoices = await many(tx, `select tenant_id, month::text as month, ref, status, total_paise from app.operator_invoices
        where status <> 'cancelled' and month >= (current_date - interval '62 days')`);
      return { contracts, operatorName: operator.name, fees, invoices };
    });
    const live = contracts.filter(c => c.live);
    const siteIds = [...new Set(live.flatMap(c => c.sites as string[]))];
    const sites = [];
    for (const id of siteIds) {
      // Measured on the work its contracts there cover: all of it under a management contract.
      const contracts = live.filter(c => (c.sites as string[]).includes(id));
      const contract = contracts.find(c => c.services.includes('management')) ?? contracts[0];
      const categories = categoriesFor(contracts.flatMap(c => c.services as string[]));
      const terms = { perPoint: Number(contract.credit_per_point_pct), cap: Number(contract.credit_cap_pct) };
      const feeRow = fees.find(f => f.contract_id === contract.id && f.tenant_id === id);
      const fee = feeRow?.monthly_fee_paise ? Number(feeRow.monthly_fee_paise) : null;
      const card = await withTenant(svc.pool, id, async tx => {
        const t = (await many(tx, `select t.brand_name, t.city, n.name as site from app.tenants t
          left join app.property_nodes n on n.tenant_id = t.id and n.parent_id is null`))[0];
        // Last month (what the next invoice's credit rests on) and this month so far.
        const now = await currentMonth(tx);
        const thisMonth = compact(await monthCard(tx, now, { categories }), terms, fee);
        const lastMonth = String(contract.starts_from) < now
          ? compact(await monthCard(tx, shiftMonth(now, -1), { categories }), terms, fee) : null;
        return { id, name: t?.site ?? t?.brand_name, city: t?.city ?? null, services: [...new Set(contracts.flatMap(c => c.services as string[]))],
          ...(await siteScorecard(tx, 30, categories)), lastMonth, thisMonth, now };
      });
      // Weakest first: the lower of the fix-time and planned-check scores; a site with nothing measured yet sorts last.
      const scores = [card.fixPct, card.plannedPct].filter((x): x is number => x !== null);
      const invoice = invoices.find(i => i.tenant_id === id && i.month === card.now) ?? null;
      sites.push({ ...card, sla: undefined, categories: undefined, client: contract.client, contractRef: contract.ref, feePaise: fee,
        score: scores.length ? Math.min(...scores) : null, invoice: invoice && { ref: invoice.ref, status: invoice.status, totalPaise: Number(invoice.total_paise) } });
    }
    sites.sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || String(a.name).localeCompare(String(b.name)));

    // What needs the office's attention, worst first.
    const dayOfMonth = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(8, 10));
    const exceptions: { site: string | null; siteId: string | null; tone: 'late' | 'risk'; text: string; to: string }[] = [];
    for (const s of sites) {
      if (s.lateJobs) exceptions.push({ site: s.name, siteId: s.id, tone: 'late', to: `/sites/${s.id}`,
        text: `${s.lateJobs} job${s.lateJobs === 1 ? '' : 's'} past the fix time now` });
      const short = s.lastMonth?.measures.filter(m => m.met === false) ?? [];
      if (short.length) exceptions.push({ site: s.name, siteId: s.id, tone: s.lastMonth!.creditPct ? 'late' : 'risk', to: `/sites/${s.id}?month=${s.lastMonth!.month}`,
        text: `${s.lastMonth!.label}: short on ${short.map(m => `${m.label.toLowerCase()} (${m.value}%)`).join(', ')}`
          + (s.lastMonth!.creditPaise ? `; service credit ${s.lastMonth!.creditPct}% of the fee` : '') });
      // This month counts once a week of it has passed: the first days are too few to judge on.
      if (dayOfMonth >= 8 && s.thisMonth.creditPct && s.thisMonth.creditPaise) exceptions.push({ site: s.name, siteId: s.id, tone: 'risk', to: `/sites/${s.id}`,
        text: `${s.thisMonth.label} so far would earn the client a ${s.thisMonth.creditPct}% credit` });
      if (s.feePaise && !s.invoice) exceptions.push({ site: s.name, siteId: s.id, tone: 'risk', to: '/invoices',
        text: `${s.thisMonth.label} invoice not raised yet` });
      if (s.invoice?.status === 'disputed') exceptions.push({ site: s.name, siteId: s.id, tone: 'late', to: '/invoices', text: `Invoice ${s.invoice.ref} disputed by the client` });
    }
    const today = new Date().toISOString().slice(0, 10);
    const renewals = live.filter(c => c.ends_on).map(c => {
      const daysLeft = Math.round((new Date(c.ends_on).getTime() - new Date(today).getTime()) / 86_400_000);
      return { ref: c.ref, title: c.title, client: c.client, endsOn: c.ends_on, daysLeft, due: daysLeft <= c.renewal_notice_days };
    }).sort((a, b) => a.daysLeft - b.daysLeft);
    for (const r of renewals.filter(r => r.due)) exceptions.push({ site: null, siteId: null, tone: 'risk', to: '/', text: `${r.client}: ${r.ref} ends in ${r.daysLeft} days; renewal due` });
    exceptions.sort((a, b) => (a.tone === 'late' ? 0 : 1) - (b.tone === 'late' ? 0 : 1));
    return { operator: operatorName, sites, renewals, exceptions,
      contracts: contracts.map(c => ({ ref: c.ref, title: c.title, client: c.client, status: c.status, live: c.live, startsOn: c.starts_on,
        endsOn: c.ends_on, services: c.services, sites: (c.sites as string[]).length })) };
  });
}
