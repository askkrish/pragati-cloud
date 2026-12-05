-- Phase 5: how a committee works with one site manager (learnt at JAOA in December 2026).
--
--   * Areas: the committee's areas of responsibility (electrical, lifts, security...). Each has an
--     owner on the committee; jobs, planned checks, assets and contracts belong to an area, by an
--     explicit choice or by their kind of work. Every change of owner is kept with its reason.
--   * The list: one ranked list of work for the site manager, agreed at each review (every 15 days
--     by default). Members raise work into a queue; only people allowed to steer the list rank it or
--     change its order between reviews, and every change carries its reason. Safety goes first.
--   * The daily update: the site manager's end-of-day post for the committee, with read receipts.

insert into app.permission_catalog (key, area, label) values
  ('areas.manage', 'Areas', 'Set up the committee''s areas of responsibility and record who owns each'),
  ('plan.view', 'The list', 'See the site manager''s ranked list, the queue and the daily updates'),
  ('plan.request', 'The list', 'Ask the site manager for work through the queue'),
  ('plan.steer', 'The list', 'Rank the list at each review and change its order between reviews, with a reason'),
  ('daily_update.post', 'The list', 'Post the end-of-day update for the committee');

-- ---------------------------------------------------------------------------------------------
-- Areas and their owners
-- ---------------------------------------------------------------------------------------------
create table app.areas (
  id              uuid not null default gen_random_uuid(),
  tenant_id       uuid not null default app.current_tenant() references app.tenants (id),
  number          smallint not null check (number between 1 and 99),
  name            text not null check (length(btrim(name)) between 2 and 80),
  scope           text not null default '' check (length(scope) <= 400),
  -- The kinds of work, assets and contracts that belong here unless something says otherwise.
  categories      text[] not null default '{}',
  asset_kinds     text[] not null default '{}',
  contract_kinds  text[] not null default '{}',
  -- Words in a job's title that place it here when its kind of work says nothing (a "general" job).
  keywords        text[] not null default '{}',
  owner_person_id uuid,
  owner_since     date,
  archived_at     timestamptz,
  created_at      timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, number),
  foreign key (tenant_id, owner_person_id) references app.people (tenant_id, id)
);

create table app.area_owner_changes (
  id             uuid not null default gen_random_uuid(),
  tenant_id      uuid not null default app.current_tenant() references app.tenants (id),
  area_id        uuid not null,
  from_person_id uuid,
  to_person_id   uuid,
  effective_on   date not null,
  reason         text not null check (length(btrim(reason)) between 2 and 400),
  changed_by     uuid not null,
  created_at     timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  foreign key (tenant_id, area_id) references app.areas (tenant_id, id),
  foreign key (tenant_id, from_person_id) references app.people (tenant_id, id),
  foreign key (tenant_id, to_person_id) references app.people (tenant_id, id),
  foreign key (tenant_id, changed_by) references app.people (tenant_id, id)
);
create index area_owner_changes_area_idx on app.area_owner_changes (tenant_id, area_id, created_at desc);

-- An explicit area overrides the one the kind of work, asset or contract suggests.
alter table app.work_orders add column area_id uuid;
alter table app.work_orders add foreign key (tenant_id, area_id) references app.areas (tenant_id, id);
alter table app.routines add column area_id uuid;
alter table app.routines add foreign key (tenant_id, area_id) references app.areas (tenant_id, id);
alter table app.assets add column area_id uuid;
alter table app.assets add foreign key (tenant_id, area_id) references app.areas (tenant_id, id);
alter table app.asset_contracts add column area_id uuid;
alter table app.asset_contracts add foreign key (tenant_id, area_id) references app.areas (tenant_id, id);

-- Safety goes straight to the top of the list and stays there until the job is closed.
alter table app.work_orders add column safety boolean not null default false;
alter table app.work_orders add column safety_at timestamptz;
alter table app.work_orders add constraint work_orders_safety_at check (safety = (safety_at is not null));

-- Work a committee member asked for through the list's queue, waiting for the next review.
alter table app.work_orders add column plan_requested_by uuid;
alter table app.work_orders add column plan_requested_at timestamptz;
alter table app.work_orders add foreign key (tenant_id, plan_requested_by) references app.people (tenant_id, id);
alter table app.work_orders add constraint work_orders_plan_requested check ((plan_requested_by is null) = (plan_requested_at is null));

-- The area something belongs to: its own choice, else the area that takes its kind of asset, then
-- its kind of contract, then its kind of work. Runs with the caller's rights, so the fence applies.
-- Last of all, the words of its title: the area with the most of its words in the title.
create function app.area_for(p_area uuid, p_category text, p_asset_kind text, p_contract_kind text, p_title text) returns uuid
language sql stable set search_path = ''
as $$
  select coalesce(
    (select x.id from app.areas x where x.id = p_area),
    (select x.id from app.areas x where x.archived_at is null and p_asset_kind = any (x.asset_kinds) order by x.number limit 1),
    (select x.id from app.areas x where x.archived_at is null and p_contract_kind = any (x.contract_kinds) order by x.number limit 1),
    (select x.id from app.areas x where x.archived_at is null and p_category = any (x.categories) order by x.number limit 1),
    (select x.id from app.areas x
       cross join lateral (select count(*) as hits from unnest(x.keywords) k where strpos(lower(p_title), lower(k)) > 0) m
      where x.archived_at is null and m.hits > 0 order by m.hits desc, x.number limit 1));
$$;
grant execute on function app.area_for(uuid, text, text, text, text) to pragati_app;

-- The twelve areas a community starts with; the committee renames, merges or reassigns them.
create function app.ensure_default_areas() returns void
language sql set search_path = ''
as $$
  insert into app.areas (number, name, scope, categories, asset_kinds, contract_kinds, keywords)
  select d.number, d.name, d.scope, d.categories, d.asset_kinds, d.contract_kinds, d.keywords
    from (values
      (1, 'Electrical & Power', 'Electrical maintenance, the transformer, generators and electrical safety.',
          array['electrical'], array['generator', 'transformer', 'electrical', 'solar'], array[]::text[], array['power', 'electric', 'light', 'wiring', 'generator', 'transformer', 'earthing', 'inverter', 'switch', 'socket', 'meter']),
      (2, 'Water & Plumbing', 'Pumps, borewells, tanks, valves and pipelines; water and sewage treatment.',
          array['plumbing', 'water'], array['pump', 'water_treatment', 'sewage_treatment'], array[]::text[], array['leak', 'pipe', 'drain', 'sump', 'tank', 'pump', 'borewell', 'valve', 'toilet', 'flush', 'geyser', 'sewage', 'plumb']),
      (3, 'Civil & Structural', 'Seepage, structural repairs, waterproofing and exterior works.',
          array[]::text[], array[]::text[], array[]::text[], array['seepage', 'crack', 'plaster', 'waterproof', 'paint', 'railing', 'tile', 'terrace', 'wall', 'ceiling', 'roof', 'civil', 'marking']),
      (4, 'Lifts', 'Lift maintenance contracts, breakdowns, safety and reliability.',
          array['lifts'], array['lift'], array[]::text[], array['lift', 'elevator']),
      (5, 'Fire & Emergency Safety', 'Fire systems, inspections, drills and emergency readiness.',
          array['fire_safety'], array['fire_safety'], array[]::text[], array['fire', 'extinguisher', 'hydrant', 'sprinkler', 'smoke', 'alarm', 'drill', 'emergency']),
      (6, 'Security & Access', 'The gate, cameras, barriers, parking and security staff.',
          array['security'], array['cctv', 'access_control', 'vehicle'], array[]::text[], array['gate', 'cctv', 'camera', 'guard', 'boom', 'barrier', 'intercom', 'parking', 'visitor', 'security']),
      (7, 'Housekeeping & Environment', 'Cleaning, waste, gardens and common-area upkeep.',
          array['housekeeping', 'garden', 'waste'], array['garden'], array[]::text[], array['clean', 'garbage', 'waste', 'pest', 'tree', 'garden', 'sweep', 'chute', 'housekeeping', 'lawn']),
      (8, 'Amenities & Assets', 'Pool, gym, halls and common facilities; the asset register and its lifecycle.',
          array['pool'], array['pool', 'gym', 'hvac'], array[]::text[], array['gym', 'pool', 'clubhouse', 'treadmill', 'court', 'play area', 'party hall', 'amenit']),
      (9, 'Governance & Communication', 'Planning, legal matters and communication with owners.',
          array[]::text[], array[]::text[], array[]::text[], array['notice', 'legal', 'bye-law', 'meeting', 'survey', 'circular']),
      (10, 'Finance & Accounts', 'Collections, budgets, payments, audit and reserves.',
          array[]::text[], array[]::text[], array[]::text[], array['dues', 'invoice', 'payment', 'budget', 'audit', 'bank', 'collection', 'receipt']),
      (11, 'Staff & Administration', 'Staff, attendance, documentation and training.',
          array[]::text[], array[]::text[], array[]::text[], array['staff', 'attendance', 'uniform', 'training', 'salary', 'roster']),
      (12, 'Preventive Maintenance & Compliance', 'The inspection calendar, renewals, licences, insurance and compliance.',
          array[]::text[], array[]::text[], array['licence', 'inspection', 'insurance'], array['amc', 'renewal', 'licence', 'license', 'insurance', 'inspection', 'compliance', 'certificate'])
    ) as d (number, name, scope, categories, asset_kinds, contract_kinds, keywords)
   where not exists (select 1 from app.areas)
  on conflict (tenant_id, number) do nothing;
$$;
grant execute on function app.ensure_default_areas() to pragati_app;

-- A new community gets its starting areas when platform.create_tenant writes its template roles.
create function app.areas_for_new_community() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform app.ensure_default_areas();
  return null;
end $$;
create trigger roles_default_areas after insert on app.roles for each row
  when (new.is_template and new.key = 'administrator') execute function app.areas_for_new_community();

-- ---------------------------------------------------------------------------------------------
-- The list: cycles, the ranked items and every change between reviews
-- ---------------------------------------------------------------------------------------------
create table app.plan_cycles (
  id         uuid not null default gen_random_uuid(),
  tenant_id  uuid not null default app.current_tenant() references app.tenants (id),
  number     integer not null check (number > 0),
  starts_on  date not null,
  ends_on    date not null,
  status     text not null default 'active' check (status in ('active', 'closed')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  closed_by  uuid,
  closed_at  timestamptz,
  -- What became of each item when the next list replaced this one: done, slipped, carried or dropped.
  outcomes   jsonb not null default '{}',
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, number),
  check (ends_on >= starts_on),
  check ((status = 'closed') = (closed_at is not null)),
  foreign key (tenant_id, created_by) references app.people (tenant_id, id),
  foreign key (tenant_id, closed_by) references app.people (tenant_id, id)
);
create unique index plan_cycles_one_active on app.plan_cycles (tenant_id) where status = 'active';

create table app.plan_items (
  id              uuid not null default gen_random_uuid(),
  tenant_id       uuid not null default app.current_tenant() references app.tenants (id),
  cycle_id        uuid not null,
  work_order_id   uuid not null,
  position        smallint not null check (position between 1 and 30),
  commitment      text not null check (length(btrim(commitment)) between 2 and 240),
  due_on          date,
  cost_paise      bigint check (cost_paise is null or cost_paise >= 0),
  safety          boolean not null default false,
  owner_person_id uuid,
  added_by        uuid not null,
  added_at        timestamptz not null default now(),
  removed_at      timestamptz,
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, cycle_id, work_order_id),
  foreign key (tenant_id, cycle_id) references app.plan_cycles (tenant_id, id),
  foreign key (tenant_id, work_order_id) references app.work_orders (tenant_id, id),
  foreign key (tenant_id, owner_person_id) references app.people (tenant_id, id),
  foreign key (tenant_id, added_by) references app.people (tenant_id, id)
);
create index plan_items_cycle_idx on app.plan_items (tenant_id, cycle_id, position) where removed_at is null;

create table app.plan_changes (
  id            uuid not null default gen_random_uuid(),
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  cycle_id      uuid not null,
  work_order_id uuid not null,
  kind          text not null check (kind in ('added', 'moved', 'removed', 'safety')),
  from_position smallint,
  to_position   smallint,
  reason        text not null check (length(btrim(reason)) between 2 and 400),
  changed_by    uuid not null,
  changed_at    timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  foreign key (tenant_id, cycle_id) references app.plan_cycles (tenant_id, id),
  foreign key (tenant_id, work_order_id) references app.work_orders (tenant_id, id),
  foreign key (tenant_id, changed_by) references app.people (tenant_id, id)
);
create index plan_changes_cycle_idx on app.plan_changes (tenant_id, cycle_id, changed_at desc);

-- ---------------------------------------------------------------------------------------------
-- The site manager's daily update
-- ---------------------------------------------------------------------------------------------
create table app.daily_updates (
  id         uuid not null default gen_random_uuid(),
  tenant_id  uuid not null default app.current_tenant() references app.tenants (id),
  day        date not null,
  note       text not null default '' check (length(note) <= 1500),
  -- The figures and items drafted from the day's records when it was posted.
  summary    jsonb not null,
  revisions  integer not null default 0 check (revisions >= 0),
  posted_by  uuid not null,
  posted_at  timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, day),
  foreign key (tenant_id, posted_by) references app.people (tenant_id, id)
);

create table app.daily_update_reads (
  tenant_id uuid not null default app.current_tenant() references app.tenants (id),
  update_id uuid not null,
  person_id uuid not null,
  read_at   timestamptz not null default now(),
  primary key (tenant_id, update_id, person_id),
  foreign key (tenant_id, update_id) references app.daily_updates (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Every community table is fenced
-- ---------------------------------------------------------------------------------------------
do $$
declare tbl text;
begin
  foreach tbl in array array['areas', 'area_owner_changes', 'plan_cycles', 'plan_items', 'plan_changes', 'daily_updates', 'daily_update_reads'] loop
    execute format('alter table app.%I enable row level security', tbl);
    execute format('alter table app.%I force row level security', tbl);
    execute format('create policy tenant_isolation on app.%I using (tenant_id = (select app.current_tenant())) with check (tenant_id = (select app.current_tenant()))', tbl);
  end loop;
end $$;
grant select, insert, update on app.areas, app.plan_cycles, app.plan_items to pragati_app;
grant select, insert on app.area_owner_changes, app.plan_changes, app.daily_update_reads to pragati_app;
grant select, insert, update on app.daily_updates to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Roles: who sees, asks for, steers and posts; and a coordinator for the committee
-- ---------------------------------------------------------------------------------------------
drop function platform.role_templates();
create function platform.role_templates()
returns table (key text, name text, description text, permissions text[], home text)
language sql stable set search_path = ''
as $$
  values
  ('administrator', 'Administrator', 'Full access to the community''s platform',
     array(select c.key from app.permission_catalog c order by c.key), 'decisions'),
  ('treasurer', 'Treasurer', 'Keeps the books: billing, receipts, payments and the bank',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','approvals.override','audit.view','files.upload','operations.view',
           'procurement.view','procurement.manage','finance.view','finance.prepare','finance.manage','data.export',
           'notices.publish','documents.manage','permits.decide','plan.view','plan.request'], 'money'),
  ('office_bearer', 'Office bearer', 'President, Secretary or Treasurer: committee access plus signed-letter approvals',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','approvals.override','audit.view','files.upload','operations.view',
           'procurement.view','procurement.manage','finance.view','notices.publish','documents.manage','permits.decide',
           'gate.view','areas.manage','plan.view','plan.request','plan.steer'], 'decisions'),
  ('coordinator', 'Committee coordinator', 'Ranks the site manager''s list with the committee and changes its order between reviews',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','finance.view','permits.decide',
           'plan.view','plan.request','plan.steer'], 'decisions'),
  ('committee_member', 'Committee member', 'Sees the community''s records and raises approval requests',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','finance.view','permits.decide',
           'plan.view','plan.request'], 'decisions'),
  ('block_committee_member', 'Block committee member', 'Committee access limited to one block or phase',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','notices.publish','permits.decide',
           'plan.view','plan.request'], 'decisions'),
  ('site_manager', 'Site manager', 'Runs the site for the operator: service levels, staff, vendors and the monthly report',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage','gate.view','gate.operate','workforce.manage','bookings.manage',
           'plan.view','daily_update.post'], 'site'),
  ('facility_manager', 'Facility manager', 'Runs day-to-day operations',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage','gate.view','gate.operate','workforce.manage','bookings.manage',
           'plan.view','daily_update.post'], 'site'),
  ('helpdesk', 'Helpdesk', 'Logs calls and messages as requests, sets priority, assigns and chases them',
     array['property.view','units.view','people.view','files.upload','operations.view','operations.update','operations.manage',
           'gate.view','bookings.manage','plan.view'], 'inbox'),
  ('supervisor', 'Supervisor', 'Leads a team on a shift: attendance, rounds, inspections and reassigning work',
     array['property.view','units.view','files.upload','operations.view','operations.update','operations.manage',
           'gate.view','gate.operate','workforce.manage','plan.view'], 'team'),
  ('technician', 'Technician', 'Electrical, plumbing, air conditioning and lift jobs, planned checks and readings',
     array['property.view','units.view','files.upload','operations.view','operations.update'], 'jobs'),
  ('housekeeping', 'Housekeeping', 'Cleaning rounds and checklists, with photos as proof',
     array['property.view','operations.update'], 'rounds'),
  ('guard', 'Security guard', 'The gate, patrols and incidents; never sees money or phone numbers',
     array['property.view','operations.update','gate.operate'], 'gate'),
  ('staff', 'Staff', 'On-site staff: their own routines and work', array['property.view','units.view','operations.update'], 'jobs'),
  ('occupier_admin', 'Office or shop admin', 'Looks after a company''s office or shop: shared costs, requests and permits',
     array[]::text[], 'premises'),
  ('owner', 'Owner', 'Sees their own homes, dues, notices and requests', array[]::text[], 'my_home'),
  ('resident', 'Resident', 'Tenant or family member living in a home', array[]::text[], 'my_home'),
  ('auditor', 'Auditor (view only)', 'Reads records and the audit trail, and can export data',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'audit.view','data.export','operations.view','procurement.view','finance.view','gate.view','plan.view'], 'money')
$$;
revoke all on function platform.role_templates() from public;
grant execute on function platform.role_templates() to pragati_platform;

-- Existing communities: the new permissions on their template roles, the coordinator role, and
-- the twelve starting areas.
do $$
declare
  t record;
  new_keys text[] := array['areas.manage', 'plan.view', 'plan.request', 'plan.steer', 'daily_update.post'];
begin
  for t in select id from app.tenants loop
    perform set_config('app.tenant_id', t.id::text, true);
    update app.roles r
       set permissions = r.permissions || array(
             select p from unnest(tpl.permissions) p where p = any (new_keys) and not (p = any (r.permissions)) order by p)
      from platform.role_templates() tpl
     where r.key = tpl.key and r.is_template;
    insert into app.roles (key, name, description, permissions, is_template, home)
    select tpl.key, tpl.name, tpl.description, tpl.permissions, true, tpl.home from platform.role_templates() tpl
     where not exists (select 1 from app.roles r where r.key = tpl.key);
    perform app.ensure_default_areas();
  end loop;
  perform set_config('app.tenant_id', '', true);
end $$;
