// The client's monthly report: how the site was looked after in a month, against the contract.
//
// One builder serves both sides. The operator prints it for its client from its office; the site's
// committee opens the same report on the site. It always runs inside the site's own transaction
// (withTenant), so it reads only what the site itself holds. A site run by its own association gets
// the same report without the contract parts.
import { many, one, type Tx } from '../db.ts';
import { addDays } from './schedule.ts';
import { jobsByCategory, monthCard, monthEnd, monthLabel, measures, shiftMonth, shortfalls, trend } from './scorecard.ts';
import { categoriesFor, serviceCredit } from './sla.ts';

const SERVICE_WORDS: Record<string, string> = { management: 'site management', security: 'security', housekeeping: 'housekeeping',
  technical: 'technical maintenance', helpdesk: 'the helpdesk', landscaping: 'landscaping', pest_control: 'pest control' };
export const servicesInWords = (s: string[]) => {
  const w = s.map(x => SERVICE_WORDS[x] ?? x.replace(/_/g, ' '));
  return w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`;
};

// The operator's contract covering the site in a month (a management contract first), if any.
export async function contractFor(tx: Tx, first: string, operatorId: string | null = null) {
  const rows = await many(tx, `select c.id, c.operator_id, c.ref, c.title, c.services, c.starts_on::text as starts_on, c.ends_on::text as ends_on, c.status,
      c.credit_per_point_pct, c.credit_cap_pct, cs.monthly_fee_paise, o.name as operator, cl.name as client
    from app.contract_sites cs join app.service_contracts c on c.operator_id = cs.operator_id and c.id = cs.contract_id
    join app.operators o on o.id = c.operator_id join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id
    where c.status in ('live', 'suspended', 'ended') and c.starts_on <= $2 and (c.ends_on is null or c.ends_on >= $1)
      and ($3::uuid is null or c.operator_id = $3)
    order by 'management' = any (c.services) desc, c.starts_on`, [first, monthEnd(first), operatorId]);
  if (!rows.length) return null;
  const c = rows[0];
  const services = [...new Set(rows.filter(r => r.operator_id === c.operator_id).flatMap(r => r.services as string[]))];
  return { id: c.id as string, operatorId: c.operator_id as string, ref: c.ref as string, title: c.title as string, services, operator: c.operator as string,
    client: c.client as string, startsOn: c.starts_on as string, endsOn: c.ends_on as string | null, categories: categoriesFor(services),
    terms: { perPoint: Number(c.credit_per_point_pct), cap: Number(c.credit_cap_pct) }, feePaise: c.monthly_fee_paise === null ? null : Number(c.monthly_fee_paise) };
}

export type ReportOptions = {
  money: boolean;          // the site's own collections (its finance viewers only)
  commercial: boolean;     // the fee, the service credit and the operator's invoices
  operatorId?: string | null;
};

export async function monthlyReport(tx: Tx, first: string, opts: ReportOptions) {
  const contract = await contractFor(tx, first, opts.operatorId ?? null);
  const categories = contract?.categories ?? null;
  const site = (await one(tx, `select t.platform_name, t.legal_name, t.city, coalesce(n.name, t.brand_name) as name
    from app.tenants t left join app.property_nodes n on n.tenant_id = t.id and n.parent_id is null`))!;
  const card = await monthCard(tx, first, { categories, money: opts.money });
  const list = measures(card);
  const end = monthEnd(first);

  // The service credit this month earns the client: it comes off the fee on next month's invoice.
  let credit = null;
  if (contract && opts.commercial) {
    const c = serviceCredit(card, contract.terms);
    const paise = contract.feePaise ? Math.round(contract.feePaise * c.pctOfFee / 100 / 100) * 100 : null;
    credit = { ...c, paise, feePaise: contract.feePaise, terms: contract.terms, appliesTo: shiftMonth(first, 1).slice(0, 7), partial: card.partial };
  }
  const invoices = contract && opts.commercial ? await many(tx, `select i.id, i.ref, i.month::text as month, i.credit_month::text as credit_month, i.status,
      i.fee_paise, i.credit_paise, i.gst_paise, i.total_paise, i.credit_note, i.measured, i.issue_on::text as issue_on, i.due_on::text as due_on, i.paid_on::text as paid_on
    from app.operator_invoices i where i.contract_id = $1 and (i.month = $2 or i.credit_month = $2) and i.status <> 'cancelled'
    order by i.month`, [contract.id, first]) : [];

  const incidents = await many(tx, `select w.ref, w.title, w.category, w.priority, w.status, w.created_at, w.completed_at
    from app.work_orders w join app.tenants t on t.id = w.tenant_id where w.kind = 'incident' and w.status <> 'cancelled'
      and ($3::text[] is null or w.category = any ($3)) and (w.created_at at time zone t.timezone)::date between $1 and $2
    order by case w.priority when 'urgent' then 0 when 'high' then 1 else 2 end, w.created_at limit 8`, [first, end, categories]);
  const planned = await many(tx, `select r.category, count(*)::int as routines from app.routines r where r.archived_at is null
    and ($1::text[] is null or r.category = any ($1)) group by 1 order by 2 desc`, [categories]);

  // Coming up: what is carried into next month, and the contract's renewal.
  const next = shiftMonth(first, 1);
  const renewal = contract?.endsOn && contract.endsOn <= addDays(end, 120) && contract.endsOn >= first
    ? { endsOn: contract.endsOn, days: Math.round((Date.parse(contract.endsOn) - Date.parse(end)) / 86_400_000) } : null;
  const approvals = await one(tx, `select count(*)::int as n from app.approval_requests where status = 'pending'`);

  const met = list.filter(m => m.met === true).length, measured = list.filter(m => m.met !== null).length;
  return {
    month: card.month, label: monthLabel(first), from: first, to: card.to, partial: card.partial, preparedAt: new Date().toISOString(),
    site: { name: site.name as string, legal: site.legal_name as string, city: site.city as string | null },
    contract: contract && { ref: contract.ref, title: contract.title, operator: contract.operator, client: contract.client, services: contract.services,
      servicesInWords: servicesInWords(contract.services), wholeSite: categories === null, startsOn: contract.startsOn, endsOn: contract.endsOn },
    scope: categories, summary: { met, measured },
    card, measures: list, trend: await trend(tx, first, 6, { categories, money: opts.money }),
    byCategory: await jobsByCategory(tx, first, categories), shortfalls: await shortfalls(tx, first, categories),
    incidents, planned, credit, invoices,
    comingUp: { month: next.slice(0, 7), openJobs: card.work.openAtEnd, oldestOpen: card.work.oldestOpen, renewal, pendingApprovals: approvals?.n ?? 0 },
  };
}

// A draft agenda and draft resolutions for the annual general meeting, for the secretary to adapt.
// Blanks are left where the meeting decides (the auditor's fee, the charges); nothing here is sent.
export function agmDraft(p: { legal: string; label: string; nextLabel: string; start: string; end: string; complete: boolean; auditor: string | null;
  contract: { ref: string; title: string; operator: string; endsOn: string | null } | null }) {
  const day = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const nextStart = addDays(p.end, 1);
  const agenda = [
    'Welcome by the president and confirmation of the quorum.',
    'To read and confirm the minutes of the last general body meeting.',
    `To receive and adopt the audited accounts for ${p.label}, with the auditor's report${p.complete ? '' : ' (once the year is closed and audited)'}.`,
    `To review how the site was looked after in ${p.label}: the scorecard in this pack.`,
    `To appoint the auditor for ${p.nextLabel} and fix the fee.`,
    `To approve the budget for ${p.nextLabel} and the maintenance charges from ${day(nextStart)}.`,
    ...(p.contract ? [`To review contract ${p.contract.ref} with ${p.contract.operator} (${p.contract.title.charAt(0).toLowerCase() + p.contract.title.slice(1)})`
      + `${p.contract.endsOn ? `, which ends on ${day(p.contract.endsOn)}: renew, retender or end it` : ''}.`] : []),
    'To elect the managing committee, if due under the bye-laws.',
    'Any other matter, with the permission of the chair.',
  ];
  const resolutions = [
    { title: 'Accounts', text: `RESOLVED THAT the audited accounts of ${p.legal} for the year ${day(p.start)} to ${day(p.end)}, together with the auditor's report, `
      + 'as placed before the meeting, be and are hereby adopted.' },
    { title: 'Auditor', text: `RESOLVED THAT ${p.auditor ?? '____________________'}, Chartered Accountants, be and are hereby appointed auditor of the association `
      + `for the year ${p.nextLabel}, at a fee of ₹__________ plus taxes.` },
    { title: 'Budget and charges', text: `RESOLVED THAT the budget for ${p.nextLabel}, as placed before the meeting, be and is hereby approved, and that the `
      + `maintenance charges be ₹______ per square foot per month from ${day(nextStart)}.` },
    ...(p.contract ? [{ title: 'Facility management contract', text: `RESOLVED THAT the managing committee be and is hereby authorised to `
      + `${p.contract.endsOn ? 'renew, retender or end' : 'review'} the contract ${p.contract.ref} with ${p.contract.operator}, on service levels and a service `
      + 'credit no less favourable than the present ones, and to report the outcome to the members.' }] : []),
  ];
  return { agenda, resolutions };
}
