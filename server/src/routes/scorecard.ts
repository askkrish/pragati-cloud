// Scorecards and the client's monthly report.
//
// The site sees its own scorecard (the whole site) and the monthly report (the work under its
// operator's contract, or the whole site when it runs itself). The operator's office opens the same
// scorecard and report for a site its contract covers: the contract is checked in the operator's own
// transaction, then the site is read in the site's own transaction, never both at once.
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import type { Actor } from '../actor.ts';
import { many, one, withTenant, type Tx } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { contractFor, monthlyReport } from '../services/reports.ts';
import { currentMonth, jobsByCategory, monthCard, measures, monthLabel, shiftMonth, shortfalls, trend } from '../services/scorecard.ts';
import { categoriesFor } from '../services/sla.ts';
import { canViewBooks } from './finance.ts';
import { idParam, z } from './z.ts';

const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use YYYY-MM').optional() });
const OFFICE = ['portfolio_head', 'operator_admin', 'back_office'];

// The months a site has something to show, newest first: from its first job or planned check to now.
async function monthsOf(tx: Tx) {
  const now = await currentMonth(tx);
  const first = (await one(tx, `select least((select min(created_at) from app.work_orders), (select min(occurrence_on)::timestamptz from app.routine_checks)) as at`))?.at;
  const out: string[] = [];
  let m = now;
  const floor = first ? new Date(first).toISOString().slice(0, 8) + '01' : now;
  while (m >= floor && out.length < 24) { out.push(m.slice(0, 7)); m = shiftMonth(m, -1); }
  return out;
}

// The month asked for (this month by default, or last month for a report), never one still to come.
async function pickMonth(tx: Tx, q: unknown, fallback: 'current' | 'last') {
  const now = await currentMonth(tx);
  const { month } = monthQuery.parse(q);
  const first = month ? `${month}-01` : fallback === 'current' ? now : shiftMonth(now, -1);
  if (first > now) fail(400, 'Choose a month that has started.', 'invalid');
  return first;
}

export async function siteScorecardFor(tx: Tx, first: string, opts: { categories: string[] | null; money: boolean }) {
  const card = await monthCard(tx, first, opts);
  const list = measures(card);
  return {
    month: card.month, label: monthLabel(first), partial: card.partial, card, measures: list,
    summary: { met: list.filter(m => m.met === true).length, measured: list.filter(m => m.met !== null).length },
    trend: await trend(tx, first, 6, opts), byCategory: await jobsByCategory(tx, first, opts.categories),
    shortfalls: await shortfalls(tx, first, opts.categories), months: await monthsOf(tx),
  };
}

// Those who run the site (the site manager, supervisors, the helpdesk) and those who oversee it (the
// committee). Not the residents, and not the technicians and guards doing the work.
const seesScorecard = (a: Actor) => a.canAnywhere('operations.manage') || a.canAnywhere('committees.view');

export async function scorecardRoutes(app: FastifyInstance, run: Runner, svc: Services) {
  // ---------------------------------------------------------------- the site's own
  app.get('/api/scorecard', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesScorecard(actor)) forbidden();
    const first = await pickMonth(tx, req.query, 'current');
    const contract = await contractFor(tx, first);
    return { ...(await siteScorecardFor(tx, first, { categories: null, money: canViewBooks(actor) })),
      contract: contract && { operator: contract.operator, ref: contract.ref, services: contract.services, wholeSite: contract.categories === null } };
  }));

  app.get('/api/reports/monthly', async req => run.auth(req, async ({ tx, actor }) => {
    if (!seesScorecard(actor)) forbidden();
    const first = await pickMonth(tx, req.query, 'last');
    // The fee and the service credit are for those who see the books (the committee and the treasurer).
    return { ...(await monthlyReport(tx, first, { money: canViewBooks(actor), commercial: canViewBooks(actor) })), months: await monthsOf(tx) };
  }));

  // ---------------------------------------------------------------- the operator's office
  // A site this operator's contracts cover, with its categories: checked in the operator's transaction.
  const coveredSite = async (req: any) => run.operator(req, async ({ tx, operator, staff }) => {
    if (!OFFICE.includes(staff.role)) forbidden();
    const { id } = idParam.parse(req.params);
    const rows = await many(tx, `select c.services, app.contract_live(c.status, c.starts_on, c.ends_on) as live, t.brand_name, t.city
      from app.contract_sites cs join app.service_contracts c on c.operator_id = cs.operator_id and c.id = cs.contract_id
      join app.tenants t on t.id = cs.tenant_id where cs.tenant_id = $1 and c.status <> 'draft'`, [id]);
    if (!rows.length) notFound('That site');
    return { id, operatorId: operator.id as string, live: rows.some(r => r.live),
      categories: categoriesFor([...new Set(rows.flatMap(r => r.services as string[]))]) };
  });

  app.get('/api/operator/sites/:id/scorecard', async req => {
    const site = await coveredSite(req);
    return withTenant(svc.pool, site.id, async tx => {
      const first = await pickMonth(tx, req.query, 'current');
      const contract = await contractFor(tx, first, site.operatorId);
      const name = (await one(tx, `select coalesce(n.name, t.brand_name) as name, t.city from app.tenants t
        left join app.property_nodes n on n.tenant_id = t.id and n.parent_id is null`))!;
      return { site: { id: site.id, name: name.name, city: name.city }, live: site.live,
        contract: contract && { ref: contract.ref, title: contract.title, client: contract.client, services: contract.services, wholeSite: contract.categories === null },
        ...(await siteScorecardFor(tx, first, { categories: contract?.categories ?? site.categories, money: false })) };
    });
  });

  app.get('/api/operator/sites/:id/report', async req => {
    const site = await coveredSite(req);
    return withTenant(svc.pool, site.id, async tx => {
      const first = await pickMonth(tx, req.query, 'last');
      const report = await monthlyReport(tx, first, { money: false, commercial: true, operatorId: site.operatorId });
      if (!report.contract) fail(400, `No contract of yours covered this site in ${report.label}.`, 'invalid');
      return { ...report, months: await monthsOf(tx) };
    });
  });
}
