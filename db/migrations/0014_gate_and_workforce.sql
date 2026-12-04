-- Pragati Cloud · 0014 the gate and the workforce
--
-- The gate: visitors, deliveries, cabs, service people and daily help. A home or office can approve a
-- visitor ahead with a pass (a 6-digit code), or approve on its phone when the guard asks. The guard
-- never sees residents' phone numbers: the question goes to the home in the app. Visitors' own details
-- are kept for 90 days and then removed (app.purge_gate_details).
--
-- The workforce: the standing roster is each person's shift on their membership (0013); roster changes
-- record leave and swapped or extra shifts for a day. Attendance is a check-in and check-out with a
-- selfie and the phone's location, checked against the site's location. Patrol rounds are routines with
-- checkpoints (printed QR codes by default, NFC tags where a client pays for them); scanning every
-- checkpoint in the round's window records the round. A shift ends with a handover note that the next
-- shift acknowledges and the supervisor signs off.

insert into app.permission_catalog (key, area, label) values
  ('gate.operate',     'Gate',      'Log visitors, deliveries and vehicles at the gate, and let them in or out'),
  ('gate.view',        'Gate',      'See the gate log and passes for the site'),
  ('workforce.manage', 'Workforce', 'Change the roster, see attendance and patrols, and sign off shift handovers');

alter table app.files drop constraint files_purpose_check;
alter table app.files add constraint files_purpose_check
  check (purpose in ('logo', 'approval_letter', 'ownership_document', 'import', 'other', 'work_photo', 'contract', 'quotation',
                     'invoice', 'payment_proof', 'bank_statement', 'document', 'notice', 'evidence', 'avatar', 'attendance'));

-- ---------------------------------------------------------------------------------------------
-- The site's location, for attendance check-in
-- ---------------------------------------------------------------------------------------------
alter table app.tenants add column site_lat numeric(9, 6) check (site_lat is null or site_lat between -90 and 90);
alter table app.tenants add column site_lng numeric(9, 6) check (site_lng is null or site_lng between -180 and 180);
alter table app.tenants add column site_radius_m integer not null default 300 check (site_radius_m between 50 and 5000);
grant update (site_lat, site_lng, site_radius_m) on app.tenants to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- The gate
-- ---------------------------------------------------------------------------------------------
create table app.gate_passes (
  id            uuid not null default gen_random_uuid(),
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  unit_id       uuid,                 -- the home, shop or office expecting the visitor; null for the site itself
  kind          text not null check (kind in ('guest', 'delivery', 'cab', 'service', 'daily_help', 'vendor')),
  visitor_name  text check (visitor_name is null or length(btrim(visitor_name)) between 1 and 120),
  visitor_phone text check (visitor_phone is null or visitor_phone ~ '^\+[1-9][0-9]{7,14}$'),
  vehicle_no    text check (vehicle_no is null or length(vehicle_no) <= 20),
  company       text check (company is null or length(company) <= 80),
  note          text not null default '' check (length(note) <= 500),
  code          text not null check (code ~ '^[0-9]{6}$'),
  valid_from    timestamptz not null,
  valid_until   timestamptz not null,
  multi_entry   boolean not null default false,
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  cancelled_at  timestamptz,
  primary key (id),
  unique (tenant_id, id),
  check (valid_until > valid_from and valid_until <= valid_from + interval '366 days'),
  foreign key (tenant_id, unit_id) references app.units (tenant_id, id),
  foreign key (tenant_id, created_by) references app.people (tenant_id, id)
);
create index gate_passes_valid_idx on app.gate_passes (tenant_id, valid_until) where cancelled_at is null;
create index gate_passes_code_idx on app.gate_passes (tenant_id, code) where cancelled_at is null;

create table app.gate_entries (
  id            uuid not null default gen_random_uuid(),
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  ref           text not null,
  unit_id       uuid,
  pass_id       uuid,
  kind          text not null check (kind in ('guest', 'delivery', 'cab', 'service', 'daily_help', 'vendor')),
  visitor_name  text check (visitor_name is null or length(btrim(visitor_name)) between 1 and 120),
  visitor_phone text check (visitor_phone is null or visitor_phone ~ '^\+[1-9][0-9]{7,14}$'),
  vehicle_no    text check (vehicle_no is null or length(vehicle_no) <= 20),
  company       text check (company is null or length(company) <= 80),
  purpose       text not null default '' check (length(purpose) <= 200),
  status        text not null default 'waiting' check (status in ('waiting', 'approved', 'denied', 'inside', 'left', 'turned_away')),
  approved_via  text check (approved_via in ('pass', 'app', 'guard')),
  decided_by    uuid,
  decided_at    timestamptz,
  logged_by     uuid not null,
  requested_at  timestamptz not null default now(),
  entered_at    timestamptz,
  left_at       timestamptz,
  left_logged_by uuid,
  note          text not null default '' check (length(note) <= 500),
  details_purged_at timestamptz,
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, ref),
  check (status <> 'inside' or entered_at is not null),
  check (status <> 'left' or left_at is not null),
  foreign key (tenant_id, unit_id) references app.units (tenant_id, id),
  foreign key (tenant_id, pass_id) references app.gate_passes (tenant_id, id),
  foreign key (tenant_id, decided_by) references app.people (tenant_id, id),
  foreign key (tenant_id, logged_by) references app.people (tenant_id, id),
  foreign key (tenant_id, left_logged_by) references app.people (tenant_id, id)
);
create index gate_entries_status_idx on app.gate_entries (tenant_id, status, requested_at desc);
create index gate_entries_unit_idx on app.gate_entries (tenant_id, unit_id, requested_at desc);

-- Visitors' own details (name, phone, vehicle) are removed after the given number of days; the entry
-- itself (when, which unit, who approved) stays for the site's records.
create function app.purge_gate_details(p_days integer default 90) returns integer
language sql
as $$
  with done as (
    update app.gate_entries set visitor_name = null, visitor_phone = null, vehicle_no = null, details_purged_at = now()
     where details_purged_at is null and requested_at < now() - make_interval(days => greatest(p_days, 30))
    returning 1)
  select count(*)::integer from done
$$;

-- ---------------------------------------------------------------------------------------------
-- Rosters and attendance
-- ---------------------------------------------------------------------------------------------
-- A change to the standing roster for one day: a different or extra shift, or a day off (shift null).
create table app.roster_entries (
  id         uuid not null default gen_random_uuid(),
  tenant_id  uuid not null default app.current_tenant() references app.tenants (id),
  person_id  uuid not null,
  day        date not null,
  shift_id   uuid,
  reason     text not null default '' check (length(reason) <= 200),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, person_id, day),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id),
  foreign key (tenant_id, shift_id) references app.shifts (tenant_id, id),
  foreign key (tenant_id, created_by) references app.people (tenant_id, id)
);

create table app.attendance (
  id              uuid not null default gen_random_uuid(),
  tenant_id       uuid not null default app.current_tenant() references app.tenants (id),
  person_id       uuid not null,
  day             date not null,       -- the roster day: a night shift belongs to the day it started
  shift_id        uuid,
  check_in_at     timestamptz not null,
  check_in_photo  uuid,
  check_in_lat    numeric(9, 6),
  check_in_lng    numeric(9, 6),
  check_in_accuracy_m integer check (check_in_accuracy_m is null or check_in_accuracy_m >= 0),
  check_in_distance_m integer check (check_in_distance_m is null or check_in_distance_m >= 0),
  within_site     boolean,
  late_minutes    integer not null default 0 check (late_minutes >= 0),
  check_out_at    timestamptz,
  check_out_lat   numeric(9, 6),
  check_out_lng   numeric(9, 6),
  note            text not null default '' check (length(note) <= 500),
  primary key (id),
  unique (tenant_id, id),
  unique nulls not distinct (tenant_id, person_id, day, shift_id),
  check (check_out_at is null or check_out_at > check_in_at),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id),
  foreign key (tenant_id, shift_id) references app.shifts (tenant_id, id),
  foreign key (tenant_id, check_in_photo) references app.files (tenant_id, id)
);
create index attendance_day_idx on app.attendance (tenant_id, day);

-- ---------------------------------------------------------------------------------------------
-- Patrol checkpoints and scans
-- ---------------------------------------------------------------------------------------------
create table app.checkpoints (
  id          uuid not null default gen_random_uuid(),
  tenant_id   uuid not null default app.current_tenant() references app.tenants (id),
  node_id     uuid not null,
  name        text not null check (length(btrim(name)) between 2 and 80),
  token       text not null check (token ~ '^[A-Za-z0-9_-]{16,40}$'),   -- printed in the QR code
  nfc_uid     text check (nfc_uid is null or nfc_uid ~ '^[0-9A-Fa-f:]{8,40}$'),
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, token),
  unique (tenant_id, name),
  foreign key (tenant_id, node_id) references app.property_nodes (tenant_id, id)
);

-- A patrol round lists its checkpoints in order.
alter table app.routines add column checkpoint_ids uuid[] not null default '{}';

create table app.patrol_scans (
  id            uuid not null default gen_random_uuid(),
  tenant_id     uuid not null default app.current_tenant() references app.tenants (id),
  checkpoint_id uuid not null,
  routine_id    uuid,
  day           date not null,
  person_id     uuid not null,
  scanned_at    timestamptz not null default now(),
  method        text not null check (method in ('qr', 'nfc', 'code')),
  lat           numeric(9, 6),
  lng           numeric(9, 6),
  note          text not null default '' check (length(note) <= 300),
  primary key (id),
  unique (tenant_id, id),
  foreign key (tenant_id, checkpoint_id) references app.checkpoints (tenant_id, id),
  foreign key (tenant_id, routine_id) references app.routines (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id)
);
create index patrol_scans_day_idx on app.patrol_scans (tenant_id, day, routine_id);

-- ---------------------------------------------------------------------------------------------
-- Shift handovers
-- ---------------------------------------------------------------------------------------------
create table app.shift_handovers (
  id              uuid not null default gen_random_uuid(),
  tenant_id       uuid not null default app.current_tenant() references app.tenants (id),
  shift_id        uuid not null,
  day             date not null,
  team            text not null check (team in ('security', 'housekeeping', 'technical', 'general')),
  written_by      uuid not null,
  written_at      timestamptz not null default now(),
  body            text not null check (length(btrim(body)) between 3 and 4000),
  issues          text not null default '' check (length(issues) <= 2000),
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  signed_off_by   uuid,
  signed_off_at   timestamptz,
  sign_off_note   text not null default '' check (length(sign_off_note) <= 1000),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, shift_id, day, team),
  foreign key (tenant_id, shift_id) references app.shifts (tenant_id, id),
  foreign key (tenant_id, written_by) references app.people (tenant_id, id),
  foreign key (tenant_id, acknowledged_by) references app.people (tenant_id, id),
  foreign key (tenant_id, signed_off_by) references app.people (tenant_id, id)
);

-- ---------------------------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['gate_passes', 'gate_entries', 'roster_entries', 'attendance', 'checkpoints', 'patrol_scans', 'shift_handovers']
  loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format('create policy tenant_isolation on app.%I using (tenant_id = (select app.current_tenant())) '
                   'with check (tenant_id = (select app.current_tenant()))', t);
  end loop;
end $$;
grant select, insert, update on app.gate_passes, app.gate_entries, app.attendance, app.checkpoints, app.shift_handovers to pragati_app;
grant select, insert, update, delete on app.roster_entries to pragati_app;
grant select, insert on app.patrol_scans to pragati_app;
grant update (checkpoint_ids) on app.routines to pragati_app;
grant execute on function app.purge_gate_details(integer) to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Roles: who runs the gate and the workforce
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
           'notices.publish','documents.manage','permits.decide'], 'money'),
  ('office_bearer', 'Office bearer', 'President, Secretary or Treasurer: committee access plus signed-letter approvals',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','approvals.override','audit.view','files.upload','operations.view',
           'procurement.view','procurement.manage','finance.view','notices.publish','documents.manage','permits.decide',
           'gate.view'], 'decisions'),
  ('committee_member', 'Committee member', 'Sees the community''s records and raises approval requests',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','finance.view','permits.decide'], 'decisions'),
  ('block_committee_member', 'Block committee member', 'Committee access limited to one block or phase',
     array['property.view','units.view','people.view','committees.view','approval_rules.view','approvals.view',
           'approvals.propose','files.upload','operations.view','procurement.view','notices.publish','permits.decide'], 'decisions'),
  ('site_manager', 'Site manager', 'Runs the site for the operator: service levels, staff, vendors and the monthly report',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage','gate.view','gate.operate','workforce.manage'], 'site'),
  ('facility_manager', 'Facility manager', 'Runs day-to-day operations',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage','gate.view','gate.operate','workforce.manage'], 'site'),
  ('helpdesk', 'Helpdesk', 'Logs calls and messages as requests, sets priority, assigns and chases them',
     array['property.view','units.view','people.view','files.upload','operations.view','operations.update','operations.manage',
           'gate.view'], 'inbox'),
  ('supervisor', 'Supervisor', 'Leads a team on a shift: attendance, rounds, inspections and reassigning work',
     array['property.view','units.view','files.upload','operations.view','operations.update','operations.manage',
           'gate.view','gate.operate','workforce.manage'], 'team'),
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
           'audit.view','data.export','operations.view','procurement.view','finance.view','gate.view'], 'money')
$$;
revoke all on function platform.role_templates() from public;
grant execute on function platform.role_templates() to pragati_platform;

-- Existing communities: the new permissions on their template roles (administrators get every permission).
do $$
declare
  t record;
  new_keys text[] := array['gate.operate', 'gate.view', 'workforce.manage'];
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

-- The pilot's demo refresh removes old visitor details across demo communities; real installations run
-- the same purge on their own schedule.
create function platform.purge_gate_details(p_days integer default 90) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  t      record;
  n      integer := 0;
  v_prev text := current_setting('app.tenant_id', true);
begin
  for t in select id from app.tenants loop
    perform set_config('app.tenant_id', t.id::text, true);
    n := n + app.purge_gate_details(p_days);
  end loop;
  perform set_config('app.tenant_id', coalesce(v_prev, ''), true);
  return n;
end $$;
revoke all on function platform.purge_gate_details(integer) from public;
grant execute on function platform.purge_gate_details(integer) to pragati_platform;
