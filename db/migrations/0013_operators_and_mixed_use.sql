-- Pragati Cloud · 0013 operators, service contracts and mixed-use sites
--
-- Until now each community stood alone. A facility management company (an operator) now runs sites
-- for its clients under service contracts:
--
--   operator → client → service contract → the sites it covers (each site is a community, a tenant)
--
-- Two fences keep data apart:
--   * site data carries tenant_id and is limited to app.tenant_id, exactly as before;
--   * operator data carries operator_id and is limited to app.operator_id, which the application sets
--     only for the operator's own signed-in office staff (the portfolio). The two settings are never set
--     in the same transaction.
-- A site sees the contracts that cover it, and the operator and client named on them, and nothing
-- else of the operator's.
--
-- The operator's people on a site (guards, housekeeping, technicians, supervisors, the helpdesk and the
-- site manager) are people of that site whose memberships name the contract: their access lapses the
-- day the contract stops being live. A membership can also name a shift, and then works only during
-- that shift, with a grace period either side.
--
-- Homes, shops and offices sit side by side as units: each unit type says what the space is used for,
-- and a company (an office or shop occupier) can occupy units, with its own admin and employees.

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
create function app.current_operator() returns uuid
language sql stable parallel safe
as $$ select nullif(current_setting('app.operator_id', true), '')::uuid $$;

-- A contract is live on a day when it is marked live and the day falls within its dates.
create function app.contract_live(p_status text, p_starts date, p_ends date, p_on date default current_date)
returns boolean
language sql stable parallel safe
as $$ select p_status = 'live' and p_starts <= p_on and (p_ends is null or p_ends >= p_on) $$;

-- ---------------------------------------------------------------------------------------------
-- Operators
-- ---------------------------------------------------------------------------------------------
create table app.operators (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'),
  name               text not null check (length(btrim(name)) between 2 and 60),
  legal_name         text not null check (length(btrim(legal_name)) between 2 and 200),
  action_color       text not null default '#3346C7' check (action_color ~ '^#[0-9a-fA-F]{6}$'),
  -- The background each person sees until they choose their own on their phone.
  default_background text not null default 'white' check (default_background in ('white', 'sky', 'sand', 'mint', 'dark')),
  is_demo            boolean not null default false,
  status             text not null default 'active' check (status in ('active', 'suspended', 'closed')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create trigger operators_touch before update on app.operators for each row execute function app.touch_updated_at();

-- An operator's address and a community's address share one namespace (<slug>.<base domain>).
create function app.check_slug_free() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'operators' and exists (select 1 from app.tenants t where t.slug = new.slug) then
    raise exception 'The address % is already used by a community', new.slug using errcode = '23505';
  end if;
  if tg_table_name = 'tenants' and exists (select 1 from app.operators o where o.slug = new.slug) then
    raise exception 'The address % is already used by an operator', new.slug using errcode = '23505';
  end if;
  return new;
end $$;
create trigger operators_slug_free before insert or update of slug on app.operators
  for each row execute function app.check_slug_free();
create trigger tenants_slug_free before insert or update of slug on app.tenants
  for each row execute function app.check_slug_free();

-- The operator's clients: an owners' association, a landlord, a developer or a company.
create table app.operator_clients (
  id          uuid not null default gen_random_uuid(),
  operator_id uuid not null default app.current_operator() references app.operators (id),
  name        text not null check (length(btrim(name)) between 2 and 120),
  kind        text not null check (kind in ('association', 'landlord', 'developer', 'corporate', 'other')),
  created_at  timestamptz not null default now(),
  primary key (id),
  unique (operator_id, id),
  unique (operator_id, name)
);

-- Service level targets, in minutes, by priority: response (raised to assigned) and fix (raised to done).
create function app.standard_sla() returns jsonb
language sql immutable
as $$ select '{"response_minutes": {"urgent": 15, "high": 60, "normal": 240, "low": 1440},
               "fix_minutes": {"urgent": 240, "high": 480, "normal": 1440, "low": 4320},
               "planned_compliance_target_pct": 95}'::jsonb $$;

create table app.service_contracts (
  id                  uuid not null default gen_random_uuid(),
  operator_id         uuid not null default app.current_operator() references app.operators (id),
  client_id           uuid not null,
  ref                 text not null check (ref ~ '^[A-Z0-9][A-Z0-9/-]{1,30}$'),
  title               text not null check (length(btrim(title)) between 3 and 160),
  services            text[] not null default '{}'
                      check (services <@ array['security', 'housekeeping', 'technical', 'helpdesk', 'landscaping',
                                               'pest_control', 'management']::text[]),
  starts_on           date not null,
  ends_on             date,
  renewal_notice_days smallint not null default 90 check (renewal_notice_days between 0 and 365),
  status              text not null default 'live' check (status in ('draft', 'live', 'suspended', 'ended')),
  sla                 jsonb not null default app.standard_sla() check (jsonb_typeof(sla) = 'object'),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  primary key (id),
  unique (operator_id, id),
  unique (operator_id, ref),
  check (ends_on is null or ends_on >= starts_on),
  foreign key (operator_id, client_id) references app.operator_clients (operator_id, id)
);
create trigger service_contracts_touch before update on app.service_contracts
  for each row execute function app.touch_updated_at();

-- The sites a contract covers. A site can be covered by more than one contract (security from one
-- operator, housekeeping from another).
create table app.contract_sites (
  tenant_id   uuid not null references app.tenants (id),
  contract_id uuid not null,
  operator_id uuid not null,
  added_on    date not null default current_date,
  primary key (tenant_id, contract_id),
  foreign key (operator_id, contract_id) references app.service_contracts (operator_id, id)
);
create index contract_sites_contract_idx on app.contract_sites (operator_id, contract_id);

-- The operator's own office staff, who sign in at the operator's address rather than a site's.
create table app.operator_staff (
  id          uuid not null default gen_random_uuid(),
  operator_id uuid not null default app.current_operator() references app.operators (id),
  full_name   text not null check (length(btrim(full_name)) between 1 and 120),
  phone_e164  text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  role        text not null check (role in ('portfolio_head', 'operator_admin', 'back_office')),
  user_id     uuid,
  status      text not null default 'active' check (status in ('active', 'disabled')),
  created_at  timestamptz not null default now(),
  primary key (id),
  unique (operator_id, id),
  unique (operator_id, phone_e164)
);

-- operators is not forced, like tenants, so the owner-run address lookup can find an operator before
-- one is selected. The application role still sees only its own operator, or the operators under
-- contract at the selected site.
alter table app.operators enable row level security;
create policy operator_visible on app.operators for select using (
  id = (select app.current_operator())
  or exists (select 1 from app.contract_sites cs
              where cs.operator_id = operators.id and cs.tenant_id = (select app.current_tenant())));
create policy platform_all on app.operators for select to pragati_platform using (true);

alter table app.operator_clients enable row level security;
alter table app.operator_clients force row level security;
create policy operator_isolation on app.operator_clients
  using (operator_id = (select app.current_operator())
         or exists (select 1 from app.service_contracts c
                      join app.contract_sites cs on cs.operator_id = c.operator_id and cs.contract_id = c.id
                     where c.operator_id = operator_clients.operator_id and c.client_id = operator_clients.id
                       and cs.tenant_id = (select app.current_tenant())))
  with check (operator_id = (select app.current_operator()));

alter table app.service_contracts enable row level security;
alter table app.service_contracts force row level security;
create policy operator_isolation on app.service_contracts
  using (operator_id = (select app.current_operator())
         or exists (select 1 from app.contract_sites cs
                     where cs.operator_id = service_contracts.operator_id and cs.contract_id = service_contracts.id
                       and cs.tenant_id = (select app.current_tenant())))
  with check (operator_id = (select app.current_operator()));

alter table app.contract_sites enable row level security;
alter table app.contract_sites force row level security;
create policy site_or_operator on app.contract_sites
  using (tenant_id = (select app.current_tenant()) or operator_id = (select app.current_operator()))
  with check (operator_id = (select app.current_operator()));

alter table app.operator_staff enable row level security;
alter table app.operator_staff force row level security;
create policy operator_isolation on app.operator_staff
  using (operator_id = (select app.current_operator()))
  with check (operator_id = (select app.current_operator()));

-- An operator's office sees the names and settings of the sites its contracts cover.
create policy operator_sites on app.tenants for select using (
  exists (select 1 from app.contract_sites cs
           where cs.tenant_id = tenants.id and cs.operator_id = (select app.current_operator())));

grant execute on function app.current_operator(), app.contract_live(text, date, date, date), app.standard_sla()
  to pragati_app, pragati_platform;
grant select on app.operators, app.operator_clients, app.service_contracts, app.contract_sites, app.operator_staff
  to pragati_app;
grant select on app.operators to pragati_platform;

-- ---------------------------------------------------------------------------------------------
-- Backgrounds: a site run by its own association sets its own default
-- ---------------------------------------------------------------------------------------------
alter table app.tenants add column default_background text not null default 'white'
  check (default_background in ('white', 'sky', 'sand', 'mint', 'dark'));
grant update (default_background) on app.tenants to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Mixed use: homes, shops and offices on one site
-- ---------------------------------------------------------------------------------------------
alter table app.unit_types add column space_use text not null default 'home'
  check (space_use in ('home', 'shop', 'office', 'other'));

-- Companies that occupy offices and shops.
create table app.organisations (
  id          uuid not null default gen_random_uuid(),
  tenant_id   uuid not null default app.current_tenant() references app.tenants (id),
  name        text not null check (length(btrim(name)) between 2 and 120),
  kind        text not null default 'company' check (kind in ('company', 'shop', 'other')),
  gstin       text check (gstin is null or gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, name)
);
create trigger organisations_touch before update on app.organisations for each row execute function app.touch_updated_at();

create table app.organisation_units (
  id              uuid not null default gen_random_uuid(),
  tenant_id       uuid not null default app.current_tenant() references app.tenants (id),
  organisation_id uuid not null,
  unit_id         uuid not null,
  basis           text not null default 'lease' check (basis in ('lease', 'licence', 'own')),
  starts_on       date not null default current_date,
  ends_on         date check (ends_on is null or ends_on >= starts_on),
  created_at      timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  foreign key (tenant_id, organisation_id) references app.organisations (tenant_id, id),
  foreign key (tenant_id, unit_id) references app.units (tenant_id, id)
);
-- One occupying company per unit at a time.
create unique index organisation_units_active on app.organisation_units (tenant_id, unit_id) where ends_on is null;
create index organisation_units_org_idx on app.organisation_units (tenant_id, organisation_id);

create table app.organisation_people (
  id              uuid not null default gen_random_uuid(),
  tenant_id       uuid not null default app.current_tenant() references app.tenants (id),
  organisation_id uuid not null,
  person_id       uuid not null,
  position        text not null default 'employee' check (position in ('admin', 'employee')),
  starts_on       date not null default current_date,
  ends_on         date check (ends_on is null or ends_on >= starts_on),
  created_at      timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  foreign key (tenant_id, organisation_id) references app.organisations (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id)
);
create unique index organisation_people_active on app.organisation_people (tenant_id, organisation_id, person_id)
  where ends_on is null;
create index organisation_people_person_idx on app.organisation_people (tenant_id, person_id);

-- ---------------------------------------------------------------------------------------------
-- Shifts, and memberships limited by contract and shift
-- ---------------------------------------------------------------------------------------------
create table app.shifts (
  id            uuid not null default gen_random_uuid(),
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  name          text not null check (length(btrim(name)) between 1 and 40),
  starts_at     time not null,
  ends_at       time not null,        -- earlier than starts_at for a shift that runs past midnight
  grace_minutes smallint not null default 60 check (grace_minutes between 0 and 180),
  archived_at   timestamptz,
  created_at    timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, name),
  check (starts_at <> ends_at)
);

alter table app.memberships add column contract_id uuid;
alter table app.memberships add column shift_id uuid;
alter table app.memberships add constraint memberships_contract_fk
  foreign key (tenant_id, contract_id) references app.contract_sites (tenant_id, contract_id);
alter table app.memberships add constraint memberships_shift_fk
  foreign key (tenant_id, shift_id) references app.shifts (tenant_id, id);
create index memberships_contract_idx on app.memberships (tenant_id, contract_id) where contract_id is not null;

-- ---------------------------------------------------------------------------------------------
-- Each role opens to its own home
-- ---------------------------------------------------------------------------------------------
alter table app.roles add column home text not null default 'auto'
  check (home in ('auto', 'gate', 'rounds', 'jobs', 'team', 'inbox', 'site', 'decisions', 'money', 'my_home', 'premises'));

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
           'notices.publish','documents.manage','permits.decide'], 'money'),
  ('office_bearer', 'Office bearer', 'President, Secretary or Treasurer: committee access plus signed-letter approvals',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','approvals.override','audit.view','files.upload','operations.view',
           'procurement.view','procurement.manage','finance.view','notices.publish','documents.manage','permits.decide'], 'decisions'),
  ('committee_member', 'Committee member', 'Sees the community''s records and raises approval requests',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','finance.view','permits.decide'], 'decisions'),
  ('block_committee_member', 'Block committee member', 'Committee access limited to one block or phase',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','notices.publish','permits.decide'], 'decisions'),
  ('site_manager', 'Site manager', 'Runs the site for the operator: service levels, staff, vendors and the monthly report',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage'], 'site'),
  ('facility_manager', 'Facility manager', 'Runs day-to-day operations',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage'], 'site'),
  ('helpdesk', 'Helpdesk', 'Logs calls and messages as requests, sets priority, assigns and chases them',
     array['property.view','units.view','people.view','files.upload','operations.view','operations.update','operations.manage'], 'inbox'),
  ('supervisor', 'Supervisor', 'Leads a team on a shift: attendance, rounds, inspections and reassigning work',
     array['property.view','units.view','files.upload','operations.view','operations.update','operations.manage'], 'team'),
  ('technician', 'Technician', 'Electrical, plumbing, air conditioning and lift jobs, planned checks and readings',
     array['property.view','units.view','files.upload','operations.view','operations.update'], 'jobs'),
  ('housekeeping', 'Housekeeping', 'Cleaning rounds and checklists, with photos as proof',
     array['property.view','operations.update'], 'rounds'),
  ('guard', 'Security guard', 'The gate, patrols and incidents; never sees money or phone numbers',
     array['property.view','operations.update'], 'gate'),
  ('staff', 'Staff', 'On-site staff: their own routines and work', array['property.view','units.view','operations.update'], 'jobs'),
  ('occupier_admin', 'Office or shop admin', 'Looks after a company''s office or shop: shared costs, requests and permits',
     array[]::text[], 'premises'),
  ('owner', 'Owner', 'Sees their own homes, dues, notices and requests', array[]::text[], 'my_home'),
  ('resident', 'Resident', 'Tenant or family member living in a home', array[]::text[], 'my_home'),
  ('auditor', 'Auditor (view only)', 'Reads records and the audit trail, and can export data',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'audit.view','data.export','operations.view','procurement.view','finance.view'], 'money')
$$;
revoke all on function platform.role_templates() from public;
grant execute on function platform.role_templates() to pragati_platform;

-- Template roles take their home from the templates when created (platform.create_tenant inserts them).
create function app.role_template_home() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.is_template and new.home = 'auto' then
    select coalesce(t.home, 'auto') into new.home from platform.role_templates() t where t.key = new.key;
    new.home := coalesce(new.home, 'auto');
  end if;
  return new;
end $$;
create trigger roles_template_home before insert on app.roles for each row execute function app.role_template_home();

-- Existing communities: homes for their template roles, the new roles, and what each unit type is for.
do $$
declare t record;
begin
  for t in select id from app.tenants loop
    perform set_config('app.tenant_id', t.id::text, true);
    update app.roles r set home = tpl.home from platform.role_templates() tpl where r.key = tpl.key and r.is_template;
    insert into app.roles (key, name, description, permissions, is_template, home)
    select tpl.key, tpl.name, tpl.description, tpl.permissions, true, tpl.home from platform.role_templates() tpl
     where not exists (select 1 from app.roles r where r.key = tpl.key);
    update app.unit_types set space_use = case when code = 'shop' then 'shop' when category = 'commercial' then 'office'
                                               when category = 'other' then 'other' else 'home' end;
  end loop;
  perform set_config('app.tenant_id', '', true);
end $$;

-- New communities get the same unit uses when their unit types are created.
create function app.unit_type_use() returns trigger
language plpgsql
as $$
begin
  if new.space_use = 'home' and new.category in ('commercial', 'other') then
    new.space_use := case when new.code = 'shop' then 'shop' when new.category = 'commercial' then 'office' else 'other' end;
  end if;
  return new;
end $$;
create trigger unit_types_use before insert on app.unit_types for each row execute function app.unit_type_use();

-- ---------------------------------------------------------------------------------------------
-- Row-level security and grants for the new site tables
-- ---------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['organisations', 'organisation_units', 'organisation_people', 'shifts']
  loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format('create policy tenant_isolation on app.%I using (tenant_id = (select app.current_tenant())) '
                   'with check (tenant_id = (select app.current_tenant()))', t);
  end loop;
end $$;
grant select, insert, update on app.organisations, app.organisation_units, app.organisation_people, app.shifts to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Signing in at an operator's address
-- ---------------------------------------------------------------------------------------------
alter table auth_private.otp_challenges alter column tenant_id drop not null;
alter table auth_private.otp_challenges add column operator_id uuid references app.operators (id) on delete cascade;
alter table auth_private.otp_challenges add constraint otp_challenges_one_place check (num_nonnulls(tenant_id, operator_id) = 1);
alter table auth_private.sessions alter column tenant_id drop not null;
alter table auth_private.sessions add column operator_id uuid references app.operators (id) on delete cascade;
alter table auth_private.sessions add constraint sessions_one_place check (num_nonnulls(tenant_id, operator_id) = 1);
create index sessions_operator_idx on auth_private.sessions (operator_id) where operator_id is not null;

-- Finds an operator by its address, <slug>.<base domain>. A community at the same address wins.
create function app.resolve_operator(p_host text, p_base_domain text)
returns table (id uuid, slug text, name text, action_color text, default_background text, is_demo boolean, status text)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.slug, o.name, o.action_color, o.default_background, o.is_demo, o.status
    from app.operators o
   where lower(p_host) = o.slug || '.' || lower(p_base_domain)
$$;
-- The demo sites and operators a visitor may choose at the pilot's shared address. Demo ones hold
-- only made-up data; real communities are never listed.
create function app.demo_places()
returns table (place text, kind text, name text, city text)
language sql stable security definer set search_path = ''
as $$
  select 'op:' || o.slug, 'operator', o.name, null::text from app.operators o where o.is_demo and o.status = 'active'
  union all
  select 'site:' || t.slug, 'site', t.brand_name, t.city from app.tenants t where t.is_demo and t.status = 'active'
  order by 2 desc, 3
$$;
revoke all on function app.demo_places() from public;
grant execute on function app.demo_places() to pragati_app;

revoke all on function app.resolve_operator(text, text) from public;
grant execute on function app.resolve_operator(text, text) to pragati_app, pragati_platform;

create function auth_api.operator_otp_start(p_operator uuid, p_challenge_id uuid, p_phone text, p_code_hash text,
                                            p_ttl_seconds integer, p_ip inet)
returns table (challenge_id uuid, deliver boolean, status text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_prev   text := current_setting('app.operator_id', true);
  v_member boolean;
begin
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    return query select null::uuid, false, 'invalid_phone'; return;
  end if;
  if (select count(*) from auth_private.otp_challenges c
       where c.phone_e164 = p_phone and c.created_at > now() - interval '15 minutes') >= 3
     or (p_ip is not null and (select count(*) from auth_private.otp_challenges c
       where c.ip = p_ip and c.created_at > now() - interval '1 hour') >= 30) then
    return query select null::uuid, false, 'rate_limited'; return;
  end if;
  if not exists (select 1 from app.operators o where o.id = p_operator and o.status = 'active') then
    return query select null::uuid, false, 'operator_unavailable'; return;
  end if;

  perform set_config('app.operator_id', p_operator::text, true);
  select exists (select 1 from app.operator_staff s
                  where s.operator_id = p_operator and s.phone_e164 = p_phone and s.status = 'active')
    into v_member;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);

  v_member := v_member and not exists (
    select 1 from auth_private.users u where u.phone_e164 = p_phone and u.disabled_at is not null);

  insert into auth_private.otp_challenges (id, operator_id, phone_e164, code_hash, ip, expires_at)
  values (p_challenge_id, p_operator, p_phone, case when v_member then p_code_hash end, p_ip,
          now() + make_interval(secs => greatest(60, least(p_ttl_seconds, 900))));
  return query select p_challenge_id, v_member, case when v_member then 'sent' else 'not_registered' end;
end $$;

create function auth_api.operator_otp_verify(p_operator uuid, p_challenge_id uuid, p_code_hash text, p_token_hash bytea,
                                             p_session_days integer, p_ip inet, p_user_agent text)
returns table (status text, user_id uuid, session_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  c         auth_private.otp_challenges;
  v_prev    text := current_setting('app.operator_id', true);
  v_user    uuid;
  v_off     timestamptz;
  v_session uuid;
  v_expires timestamptz;
begin
  select * into c from auth_private.otp_challenges
   where id = p_challenge_id and operator_id = p_operator for update;
  if not found or c.code_hash is null then
    return query select 'invalid'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if c.consumed_at is not null then
    return query select 'used'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if c.expires_at < now() then
    return query select 'expired'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  if c.attempts >= 5 then
    return query select 'locked'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;

  update auth_private.otp_challenges set attempts = attempts + 1 where id = c.id;
  if c.code_hash <> p_code_hash then
    return query select 'invalid'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;
  update auth_private.otp_challenges set consumed_at = now() where id = c.id;

  insert into auth_private.users (phone_e164, last_login_at) values (c.phone_e164, now())
  on conflict (phone_e164) do update set last_login_at = now()
  returning id, disabled_at into v_user, v_off;
  if v_off is not null then
    return query select 'disabled'::text, null::uuid, null::uuid, null::timestamptz; return;
  end if;

  perform set_config('app.operator_id', p_operator::text, true);
  update app.operator_staff s set user_id = v_user
   where s.operator_id = p_operator and s.phone_e164 = c.phone_e164 and s.user_id is distinct from v_user;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);

  insert into auth_private.sessions (token_hash, user_id, operator_id, expires_at, ip, user_agent)
  values (p_token_hash, v_user, p_operator, now() + make_interval(days => greatest(1, least(p_session_days, 90))),
          p_ip, left(p_user_agent, 300))
  returning id, sessions.expires_at into v_session, v_expires;

  return query select 'ok'::text, v_user, v_session, v_expires;
end $$;

-- An operator session works only at that operator's address.
create function auth_api.operator_session_resolve(p_operator uuid, p_token_hash bytea, p_idle_days integer)
returns table (session_id uuid, user_id uuid, phone_e164 text, expires_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id    uuid;
  v_user  uuid;
  v_phone text;
  v_exp   timestamptz;
  v_seen  timestamptz;
begin
  select s.id, s.user_id, u.phone_e164, s.expires_at, s.last_seen_at
    into v_id, v_user, v_phone, v_exp, v_seen
    from auth_private.sessions s
    join auth_private.users u on u.id = s.user_id
   where s.token_hash = p_token_hash and s.operator_id = p_operator and s.revoked_at is null
     and s.expires_at > now() and u.disabled_at is null
     and s.last_seen_at > now() - make_interval(days => p_idle_days);
  if not found then return; end if;
  if v_seen < now() - interval '5 minutes' then
    update auth_private.sessions set last_seen_at = now() where id = v_id;
  end if;
  return query select v_id, v_user, v_phone, v_exp;
end $$;

revoke all on function auth_api.operator_otp_start(uuid, uuid, text, text, integer, inet),
                       auth_api.operator_otp_verify(uuid, uuid, text, bytea, integer, inet, text),
                       auth_api.operator_session_resolve(uuid, bytea, integer) from public;
grant execute on function auth_api.operator_otp_start(uuid, uuid, text, text, integer, inet),
                          auth_api.operator_otp_verify(uuid, uuid, text, bytea, integer, inet, text),
                          auth_api.operator_session_resolve(uuid, bytea, integer) to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Platform operations: setting up operators, clients and contracts (our onboarding team)
-- ---------------------------------------------------------------------------------------------
create function platform.create_operator(p_slug text, p_name text, p_legal_name text,
                                         p_is_demo boolean default false) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  insert into app.operators (slug, name, legal_name, is_demo) values (p_slug, p_name, p_legal_name, p_is_demo)
  returning id into v_id;
  return v_id;
end $$;

create function platform.add_operator_staff(p_operator uuid, p_name text, p_phone text, p_role text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_prev text := current_setting('app.operator_id', true);
  v_id   uuid;
begin
  perform set_config('app.operator_id', p_operator::text, true);
  insert into app.operator_staff (operator_id, full_name, phone_e164, role) values (p_operator, p_name, p_phone, p_role)
  on conflict (operator_id, phone_e164) do update set full_name = excluded.full_name, role = excluded.role, status = 'active'
  returning id into v_id;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);
  return v_id;
end $$;

create function platform.add_client(p_operator uuid, p_name text, p_kind text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_prev text := current_setting('app.operator_id', true);
  v_id   uuid;
begin
  perform set_config('app.operator_id', p_operator::text, true);
  insert into app.operator_clients (operator_id, name, kind) values (p_operator, p_name, p_kind)
  on conflict (operator_id, name) do update set kind = excluded.kind
  returning id into v_id;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);
  return v_id;
end $$;

create function platform.create_contract(p_operator uuid, p_client uuid, p_ref text, p_title text, p_services text[],
                                         p_starts date, p_ends date, p_sites uuid[]) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_prev text := current_setting('app.operator_id', true);
  v_id   uuid;
  s      uuid;
begin
  perform set_config('app.operator_id', p_operator::text, true);
  insert into app.service_contracts (operator_id, client_id, ref, title, services, starts_on, ends_on)
  values (p_operator, p_client, p_ref, p_title, p_services, p_starts, p_ends) returning id into v_id;
  foreach s in array coalesce(p_sites, '{}') loop
    insert into app.contract_sites (tenant_id, contract_id, operator_id) values (s, v_id, p_operator);
  end loop;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);
  return v_id;
end $$;

create function platform.set_contract_status(p_operator uuid, p_contract uuid, p_status text, p_ends date default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare v_prev text := current_setting('app.operator_id', true);
begin
  perform set_config('app.operator_id', p_operator::text, true);
  update app.service_contracts set status = p_status, ends_on = coalesce(p_ends, ends_on) where id = p_contract;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);
end $$;

-- The pilot's shared address shows one demo community until the visitor picks another; this moves it
-- between demo communities only.
create function platform.move_demo_domain(p_domain text, p_tenant uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from app.tenants t where t.id = p_tenant and t.is_demo) then
    raise exception 'Only a demo community can take the shared demo address' using errcode = '22023';
  end if;
  if exists (select 1 from app.tenant_domains d join app.tenants t on t.id = d.tenant_id where d.domain = lower(p_domain) and not t.is_demo) then
    raise exception 'That address belongs to a real community' using errcode = '22023';
  end if;
  insert into app.tenant_domains (domain, tenant_id, is_primary) values (lower(p_domain), p_tenant, false)
  on conflict (domain) do update set tenant_id = excluded.tenant_id;
end $$;
revoke all on function platform.move_demo_domain(text, uuid) from public;
grant execute on function platform.move_demo_domain(text, uuid) to pragati_platform;

revoke all on function platform.create_operator(text, text, text, boolean), platform.add_operator_staff(uuid, text, text, text),
                       platform.add_client(uuid, text, text),
                       platform.create_contract(uuid, uuid, text, text, text[], date, date, uuid[]),
                       platform.set_contract_status(uuid, uuid, text, date) from public;
grant execute on function platform.create_operator(text, text, text, boolean), platform.add_operator_staff(uuid, text, text, text),
                          platform.add_client(uuid, text, text),
                          platform.create_contract(uuid, uuid, text, text, text[], date, date, uuid[]),
                          platform.set_contract_status(uuid, uuid, text, date) to pragati_platform;
