-- Demo readiness (December 2026):
--   * Integrations a community's administrator sets on screen: the Claude key for Ask Pragathi, SMS
--     through MSG91 and WhatsApp through Meta's Cloud API. Keys are kept encrypted with the
--     installation's key (PRAGATI_SECRETS_KEY) and never sent back to a browser.
--   * A message outbox: what was sent to whom, by which channel, and what happened.
--   * Ratings of finished requests by the person who raised them.
--   * Polls for the community, one vote a person.
--   * Demo communities allow many more sign-in codes, so a demo is never stopped by the limits.

-- ---------------------------------------------------------------------------------------------
-- Sign-in limits for demo communities and demo operators
-- ---------------------------------------------------------------------------------------------
create or replace function auth_api.otp_start(p_tenant uuid, p_challenge_id uuid, p_phone text, p_code_hash text,
                                   p_ttl_seconds integer, p_ip inet)
returns table (challenge_id uuid, deliver boolean, status text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_prev   text := current_setting('app.tenant_id', true);
  v_member boolean;
  v_demo   boolean;
  v_per_phone integer;
  v_per_ip    integer;
begin
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    return query select null::uuid, false, 'invalid_phone'; return;
  end if;
  -- Demo communities (made-up people, codes shown on screen) allow many more sign-ins, so a demo
  -- that switches between people, or an audience behind one shared address, is never stopped.
  v_demo := coalesce((select t.is_demo from app.tenants t where t.id = p_tenant), false);
  v_per_phone := case when v_demo then 40 else 3 end;
  v_per_ip := case when v_demo then 2000 else 30 end;
  if (select count(*) from auth_private.otp_challenges c
       where c.phone_e164 = p_phone and c.created_at > now() - interval '15 minutes') >= v_per_phone
     or (p_ip is not null and (select count(*) from auth_private.otp_challenges c
       where c.ip = p_ip and c.created_at > now() - interval '1 hour') >= v_per_ip) then
    return query select null::uuid, false, 'rate_limited'; return;
  end if;
  if not exists (select 1 from app.tenants t where t.id = p_tenant and t.status = 'active') then
    return query select null::uuid, false, 'community_unavailable'; return;
  end if;

  perform set_config('app.tenant_id', p_tenant::text, true);
  select exists (
    select 1 from app.people p
      join app.memberships m on m.tenant_id = p.tenant_id and m.person_id = p.id and m.status = 'active'
     where p.tenant_id = p_tenant and p.phone_e164 = p_phone and p.archived_at is null)
    into v_member;
  perform set_config('app.tenant_id', coalesce(v_prev, ''), true);

  v_member := v_member and not exists (
    select 1 from auth_private.users u where u.phone_e164 = p_phone and u.disabled_at is not null);

  insert into auth_private.otp_challenges (id, tenant_id, phone_e164, code_hash, ip, expires_at)
  values (p_challenge_id, p_tenant, p_phone, case when v_member then p_code_hash end, p_ip,
          now() + make_interval(secs => greatest(60, least(p_ttl_seconds, 900))));

  return query select p_challenge_id, v_member, case when v_member then 'sent' else 'not_registered' end;
end $$;


create or replace function auth_api.operator_otp_start(p_operator uuid, p_challenge_id uuid, p_phone text, p_code_hash text,
                                            p_ttl_seconds integer, p_ip inet)
returns table (challenge_id uuid, deliver boolean, status text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_prev   text := current_setting('app.operator_id', true);
  v_member boolean;
  v_demo   boolean;
  v_per_phone integer;
  v_per_ip    integer;
begin
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    return query select null::uuid, false, 'invalid_phone'; return;
  end if;
  -- Demo communities (made-up people, codes shown on screen) allow many more sign-ins, so a demo
  -- that switches between people, or an audience behind one shared address, is never stopped.
  v_demo := coalesce((select o.is_demo from app.operators o where o.id = p_operator), false);
  v_per_phone := case when v_demo then 40 else 3 end;
  v_per_ip := case when v_demo then 2000 else 30 end;
  if (select count(*) from auth_private.otp_challenges c
       where c.phone_e164 = p_phone and c.created_at > now() - interval '15 minutes') >= v_per_phone
     or (p_ip is not null and (select count(*) from auth_private.otp_challenges c
       where c.ip = p_ip and c.created_at > now() - interval '1 hour') >= v_per_ip) then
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


-- ---------------------------------------------------------------------------------------------
-- Integrations
-- ---------------------------------------------------------------------------------------------
create table app.integration_settings (
  tenant_id   uuid not null default app.current_tenant() references app.tenants (id),
  provider    text not null check (provider in ('anthropic', 'msg91', 'whatsapp', 'messages')),
  enabled     boolean not null default false,
  -- What is not secret: template names and IDs, the sender, the phone number's ID, which events send.
  settings    jsonb not null default '{}',
  -- The key or token, encrypted (AES-256-GCM) with the installation's key; never sent to a browser.
  secret      text,
  secret_hint text check (secret_hint is null or length(secret_hint) <= 8),
  updated_by  uuid,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, provider),
  foreign key (tenant_id, updated_by) references app.people (tenant_id, id)
);

create table app.message_outbox (
  id          uuid not null default gen_random_uuid(),
  tenant_id   uuid not null default app.current_tenant() references app.tenants (id),
  event       text not null check (event in ('visitor_waiting', 'notice', 'request_done', 'daily_update', 'poll', 'test')),
  channel     text not null check (channel in ('whatsapp', 'sms')),
  person_id   uuid,
  phone       text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  params      jsonb not null default '[]',
  preview     text not null check (length(preview) <= 1000),
  status      text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  attempts    smallint not null default 0,
  provider_ref text,
  error       text check (error is null or length(error) <= 400),
  created_at  timestamptz not null default now(),
  sent_at     timestamptz,
  primary key (id),
  unique (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id)
);
create index message_outbox_queued on app.message_outbox (tenant_id, created_at) where status = 'queued';
create index message_outbox_recent on app.message_outbox (tenant_id, created_at desc);

-- A person can ask not to get WhatsApp or SMS messages from the community.
alter table app.people add column messages_opt_out boolean not null default false;

-- The message sender visits each active community in turn; this lists them (no community data).
create function app.active_tenant_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$ select t.id from app.tenants t where t.status = 'active' $$;
revoke all on function app.active_tenant_ids() from public;
grant execute on function app.active_tenant_ids() to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Ratings of finished requests
-- ---------------------------------------------------------------------------------------------
create table app.work_feedback (
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  work_order_id uuid not null,
  person_id     uuid not null,
  rating        smallint not null check (rating between 1 and 5),
  comment       text not null default '' check (length(comment) <= 500),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, work_order_id),
  foreign key (tenant_id, work_order_id) references app.work_orders (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Polls
-- ---------------------------------------------------------------------------------------------
insert into app.permission_catalog (key, area, label) values
  ('polls.manage', 'Notices', 'Run polls for the community and close them');

create table app.polls (
  id            uuid not null default gen_random_uuid(),
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  ref           text not null,
  question      text not null check (length(btrim(question)) between 5 and 200),
  details       text not null default '' check (length(details) <= 2000),
  audience      text not null default 'everyone' check (audience in ('everyone', 'owners', 'committee')),
  scope_node_id uuid,
  closes_at     timestamptz not null,
  show_results  text not null default 'always' check (show_results in ('always', 'after_close')),
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  closed_at     timestamptz,
  closed_by     uuid,
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, ref),
  foreign key (tenant_id, scope_node_id) references app.property_nodes (tenant_id, id),
  foreign key (tenant_id, created_by) references app.people (tenant_id, id),
  foreign key (tenant_id, closed_by) references app.people (tenant_id, id)
);

create table app.poll_options (
  id        uuid not null default gen_random_uuid(),
  tenant_id uuid not null default app.current_tenant() references app.tenants (id),
  poll_id   uuid not null,
  position  smallint not null check (position between 1 and 10),
  label     text not null check (length(btrim(label)) between 1 and 120),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, poll_id, position),
  foreign key (tenant_id, poll_id) references app.polls (tenant_id, id)
);

create table app.poll_votes (
  tenant_id uuid not null default app.current_tenant() references app.tenants (id),
  poll_id   uuid not null,
  person_id uuid not null,
  option_id uuid not null,
  voted_at  timestamptz not null default now(),
  primary key (tenant_id, poll_id, person_id),
  foreign key (tenant_id, poll_id) references app.polls (tenant_id, id),
  foreign key (tenant_id, option_id) references app.poll_options (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Every community table is fenced
-- ---------------------------------------------------------------------------------------------
do $$
declare tbl text;
begin
  foreach tbl in array array['integration_settings', 'message_outbox', 'work_feedback', 'polls', 'poll_options', 'poll_votes'] loop
    execute format('alter table app.%I enable row level security', tbl);
    execute format('alter table app.%I force row level security', tbl);
    execute format('create policy tenant_isolation on app.%I using (tenant_id = (select app.current_tenant())) with check (tenant_id = (select app.current_tenant()))', tbl);
  end loop;
end $$;
grant select, insert, update on app.integration_settings, app.message_outbox, app.work_feedback, app.polls, app.poll_votes to pragati_app;
grant select, insert on app.poll_options to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Roles: office bearers run polls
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
           'gate.view','areas.manage','plan.view','plan.request','plan.steer','polls.manage'], 'decisions'),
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

do $$
declare
  t record;
  new_keys text[] := array['polls.manage'];
begin
  for t in select id from app.tenants loop
    perform set_config('app.tenant_id', t.id::text, true);
    update app.roles r
       set permissions = r.permissions || array(
             select p from unnest(tpl.permissions) p where p = any (new_keys) and not (p = any (r.permissions)) order by p)
      from platform.role_templates() tpl
     where r.key = tpl.key and r.is_template;
  end loop;
  perform set_config('app.tenant_id', '', true);
end $$;
