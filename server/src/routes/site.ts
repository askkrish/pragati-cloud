// The site: who runs it (the operator's contracts covering it), its shifts, and the companies that
// occupy its offices and shops.
import type { FastifyInstance } from 'fastify';
import type { Runner, Services } from '../app.ts';
import { clearTenantCache } from '../app.ts';
import { many, one } from '../db.ts';
import { fail, forbidden, notFound } from '../errors.ts';
import { siteBrand } from './community.ts';
import { idParam, text, uuid, z } from './z.ts';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');

export async function siteRoutes(app: FastifyInstance, run: Runner, _svc: Services) {
  // Who runs the site and on what terms. Anyone signed in sees who the operator is; the contract's
  // service levels are for those who run or oversee the site.
  app.get('/api/site', async req => run.auth(req, async ({ tx, actor }) => {
    const brand = await siteBrand(tx);
    const oversees = actor.canAnywhere('operations.view') || actor.canAnywhere('approvals.view') || actor.canAnywhere('members.manage');
    const contracts = oversees ? await many(tx, `select c.id, c.ref, c.title, c.services, c.starts_on, c.ends_on, c.status, c.sla,
        app.contract_live(c.status, c.starts_on, c.ends_on) as live, o.name as operator, cl.name as client
      from app.contract_sites cs join app.service_contracts c on c.operator_id = cs.operator_id and c.id = cs.contract_id
      join app.operators o on o.id = c.operator_id join app.operator_clients cl on cl.operator_id = c.operator_id and cl.id = c.client_id
      order by live desc, c.starts_on`) : [];
    const uses = await many(tx, `select ut.space_use, count(*)::int as units from app.units u
      join app.unit_types ut on ut.tenant_id = u.tenant_id and ut.id = u.unit_type_id where u.archived_at is null group by 1 order by 1`);
    return { site: brand.siteName, operator: brand.operator ? { name: brand.operator.name, client: brand.operator.client, contractRef: brand.operator.contract_ref } : null,
      defaultBackground: brand.defaultBackground, contracts, uses };
  }));

  // ---------------------------------------------------------------- shifts
  app.get('/api/shifts', async req => run.auth(req, async ({ tx, actor }) => {
    if (!actor.canAnywhere('members.manage') && !actor.canAnywhere('operations.manage')) forbidden();
    return many(tx, `select s.id, s.name, to_char(s.starts_at, 'HH24:MI') as starts_at, to_char(s.ends_at, 'HH24:MI') as ends_at, s.grace_minutes,
        (select count(*)::int from app.memberships m where m.shift_id = s.id and m.status = 'active') as people
      from app.shifts s where s.archived_at is null order by s.starts_at`);
  }));
  app.post('/api/shifts', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('members.manage');
    const b = z.object({ name: text(40), startsAt: time, endsAt: time, graceMinutes: z.coerce.number().int().min(0).max(180).default(60) })
      .refine(x => x.startsAt !== x.endsAt, 'a shift must start and end at different times').parse(req.body);
    const s = await one(tx, `insert into app.shifts (name, starts_at, ends_at, grace_minutes) values ($1, $2, $3, $4) returning id`,
      [b.name, b.startsAt, b.endsAt, b.graceMinutes]);
    await audit('shift.created', 'shift', s!.id, `Added the ${b.name} shift, ${b.startsAt} to ${b.endsAt}`);
    return s;
  }));

  // ---------------------------------------------------------------- companies in offices and shops
  app.get('/api/organisations', async req => run.auth(req, async ({ tx, actor }) => {
    actor.require('people.view', null);
    return many(tx, `select o.id, o.name, o.kind, o.gstin,
        coalesce((select json_agg(json_build_object('unitId', u.id, 'label', u.label, 'use', ut.space_use, 'basis', ou.basis) order by u.label)
          from app.organisation_units ou join app.units u on u.tenant_id = ou.tenant_id and u.id = ou.unit_id
          join app.unit_types ut on ut.tenant_id = u.tenant_id and ut.id = u.unit_type_id
          where ou.organisation_id = o.id and ou.ends_on is null), '[]') as units,
        coalesce((select json_agg(json_build_object('personId', p.id, 'name', p.full_name, 'position', op.position) order by op.position, p.full_name)
          from app.organisation_people op join app.people p on p.tenant_id = op.tenant_id and p.id = op.person_id
          where op.organisation_id = o.id and op.ends_on is null), '[]') as people
      from app.organisations o where o.archived_at is null order by o.name`);
  }));
  app.post('/api/organisations', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('people.manage', null);
    const b = z.object({ name: text(120), kind: z.enum(['company', 'shop', 'other']).default('company'),
      gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, 'is not a valid GSTIN').nullable().optional() }).parse(req.body);
    const o = await one(tx, `insert into app.organisations (name, kind, gstin) values ($1, $2, $3) returning id`, [b.name, b.kind, b.gstin ?? null]);
    await audit('organisation.created', 'organisation', o!.id, `Added ${b.name}`);
    return o;
  }));
  app.post('/api/organisations/:id/units', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('people.manage', null);
    const { id } = idParam.parse(req.params);
    const b = z.object({ unitId: uuid, basis: z.enum(['lease', 'licence', 'own']).default('lease') }).parse(req.body);
    const o = await one(tx, `select name from app.organisations where id = $1 and archived_at is null`, [id]) ?? notFound('That company');
    const u = await one(tx, `select label from app.units where id = $1 and archived_at is null`, [b.unitId]) ?? notFound('That unit');
    if (await one(tx, `select 1 from app.organisation_units where unit_id = $1 and ends_on is null`, [b.unitId]))
      fail(409, `${u.label} already has an occupying company. End that first.`, 'conflict');
    const r = await one(tx, `insert into app.organisation_units (organisation_id, unit_id, basis) values ($1, $2, $3) returning id`, [id, b.unitId, b.basis]);
    await audit('organisation.unit', 'organisation', id, `${o.name} occupies ${u.label}`);
    return r;
  }));
  app.post('/api/organisations/:id/people', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('people.manage', null);
    const { id } = idParam.parse(req.params);
    const b = z.object({ personId: uuid, position: z.enum(['admin', 'employee']).default('employee') }).parse(req.body);
    const o = await one(tx, `select name from app.organisations where id = $1 and archived_at is null`, [id]) ?? notFound('That company');
    const p = await one(tx, `select full_name from app.people where id = $1 and archived_at is null`, [b.personId]) ?? notFound('That person');
    const r = await one(tx, `insert into app.organisation_people (organisation_id, person_id, position) values ($1, $2, $3)
      on conflict (tenant_id, organisation_id, person_id) where ends_on is null do update set position = excluded.position returning id`,
      [id, b.personId, b.position]);
    await audit('organisation.person', 'organisation', id, `${p.full_name} added to ${o.name} as ${b.position}`);
    return r;
  }));

  // The background people see until they choose their own (on a site its association runs itself).
  app.put('/api/site/background', async req => run.auth(req, async ({ tx, actor, audit }) => {
    actor.require('settings.manage');
    const b = z.object({ background: z.enum(['white', 'sky', 'sand', 'mint', 'dark']) }).parse(req.body);
    await tx.query(`update app.tenants set default_background = $1`, [b.background]);
    clearTenantCache();
    await audit('settings.background', 'tenant', null, `Set the default background to ${b.background}`);
    return { ok: true };
  }));
}
