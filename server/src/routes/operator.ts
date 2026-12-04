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
import { categoriesFor, siteScorecard } from '../services/sla.ts';

export async function operatorRoutes(app: FastifyInstance, run: Runner, svc: Services) {
  app.get('/api/operator/me', async req => run.operator(req, async ({ operator, staff }) => ({
    operator: { name: operator.name, slug: operator.slug }, person: { id: staff.id, name: staff.full_name, role: staff.role, phone: staff.phone_e164 },
  })));

  app.get('/api/operator/portfolio', async req => {
    const { contracts, operatorName } = await run.operator(req, async ({ tx, operator, staff }) => {
      if (!['portfolio_head', 'operator_admin'].includes(staff.role)) forbidden();
      const contracts = await many(tx, `select c.id, c.ref, c.title, c.services, c.starts_on, c.ends_on, c.renewal_notice_days, c.status,
          app.contract_live(c.status, c.starts_on, c.ends_on) as live, cl.name as client, cl.kind as client_kind,
          coalesce(array_agg(cs.tenant_id) filter (where cs.tenant_id is not null), '{}') as sites
        from app.service_contracts c
        join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id
        left join app.contract_sites cs on cs.operator_id = c.operator_id and cs.contract_id = c.id
       group by c.id, cl.name, cl.kind order by c.ends_on nulls last, c.ref`);
      return { contracts, operatorName: operator.name };
    });
    const live = contracts.filter(c => c.live);
    const siteIds = [...new Set(live.flatMap(c => c.sites as string[]))];
    const sites = [];
    for (const id of siteIds) {
      // Measured on the work its contracts there cover: all of it under a management contract.
      const contracts = live.filter(c => (c.sites as string[]).includes(id));
      const contract = contracts.find(c => c.services.includes('management')) ?? contracts[0];
      const categories = categoriesFor(contracts.flatMap(c => c.services as string[]));
      const card = await withTenant(svc.pool, id, async tx => {
        const t = (await many(tx, `select t.brand_name, t.city, n.name as site from app.tenants t
          left join app.property_nodes n on n.tenant_id = t.id and n.parent_id is null`))[0];
        return { id, name: t?.site ?? t?.brand_name, city: t?.city ?? null, services: [...new Set(contracts.flatMap(c => c.services as string[]))],
          ...(await siteScorecard(tx, 30, categories)) };
      });
      // Weakest first: the lower of the fix-time and planned-check scores; a site with nothing measured yet sorts last.
      const scores = [card.fixPct, card.plannedPct].filter((x): x is number => x !== null);
      sites.push({ ...card, sla: undefined, categories: undefined, client: contract.client, contractRef: contract.ref, score: scores.length ? Math.min(...scores) : null });
    }
    sites.sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || String(a.name).localeCompare(String(b.name)));
    const today = new Date().toISOString().slice(0, 10);
    const renewals = live.filter(c => c.ends_on).map(c => {
      const daysLeft = Math.round((new Date(c.ends_on).getTime() - new Date(today).getTime()) / 86_400_000);
      return { ref: c.ref, title: c.title, client: c.client, endsOn: c.ends_on, daysLeft, due: daysLeft <= c.renewal_notice_days };
    }).sort((a, b) => a.daysLeft - b.daysLeft);
    return { operator: operatorName, sites, renewals,
      contracts: contracts.map(c => ({ ref: c.ref, title: c.title, client: c.client, status: c.status, live: c.live, startsOn: c.starts_on,
        endsOn: c.ends_on, services: c.services, sites: (c.sites as string[]).length })) };
  });
}
