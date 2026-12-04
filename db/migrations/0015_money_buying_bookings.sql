-- Pragati Cloud · 0015 money, buying and bookings
--
-- Phase 3 of the rebuild:
--   * bills by occupier type: a plan can charge homes, shops or offices, address the bill to the
--     owner or to the company occupying the unit, and share a period's actual common-area costs by
--     area (CAM), with a margin and GST; every posted bill gets its own number
--   * an operator invoices its client each month under a contract: the site's fee, less a service
--     credit worked out from the site's service levels, plus GST. The site sees only issued
--     invoices, accepts or disputes them, and pays through its own voucher and approval rules
--   * facility bookings: hours, fees, deposits, limits and approval per facility; overlapping
--     bookings are refused here in the database
-- The rest of Phase 3 (the month's close, Buying) reads tables that already exist.

insert into app.permission_catalog (key, area, label) values
  ('bookings.manage', 'Bookings', 'Run facility bookings: approve, reject or cancel them, return deposits, set hours, fees and rules');

-- ---------------------------------------------------------------------------------------------
-- The chart: GST collected, CAM income and the facility management contract
-- ---------------------------------------------------------------------------------------------
alter table app.ledger_accounts drop constraint ledger_accounts_system_key_check;
alter table app.ledger_accounts add constraint ledger_accounts_system_key_check
  check (system_key in ('receivables', 'payables', 'general_fund', 'corpus_fund', 'sinking_fund', 'maintenance', 'late_fees', 'interest',
                        'tds_payable', 'advances', 'gst_output', 'cam', 'bookings', 'deposits_held'));

-- Entries a booking makes (its fee and deposit, a refund, the deposit returned) say so.
alter table app.journals drop constraint journals_source_check;
alter table app.journals add constraint journals_source_check
  check (source in ('manual', 'billing', 'voucher', 'claim', 'import', 'opening', 'seed', 'booking'));

create or replace function app.create_default_chart() returns void
language sql
as $$
  insert into app.finance_settings default values on conflict do nothing;
  insert into app.ledger_accounts (code, name, type, system_key) values
    ('1100', 'Maintenance receivable', 'asset', 'receivables'),
    ('1200', 'Fixed deposits', 'asset', null),
    ('1300', 'Advances to vendors', 'asset', 'advances'),
    ('2100', 'Vendor payables', 'liability', 'payables'),
    ('2300', 'Refundable deposits', 'liability', 'deposits_held'),
    ('2400', 'TDS payable', 'liability', 'tds_payable'),
    ('2410', 'GST collected', 'liability', 'gst_output'),
    ('3000', 'General fund', 'funds', 'general_fund'),
    ('3100', 'Corpus fund', 'funds', 'corpus_fund'),
    ('3200', 'Sinking fund', 'funds', 'sinking_fund'),
    ('4000', 'Maintenance charges', 'income', 'maintenance'),
    ('4005', 'Common area maintenance (CAM)', 'income', 'cam'),
    ('4010', 'Late payment charges', 'income', 'late_fees'),
    ('4020', 'Facility and clubhouse bookings', 'income', 'bookings'),
    ('4030', 'Interest on deposits', 'income', 'interest'),
    ('4040', 'Parking charges', 'income', null),
    ('4090', 'Other income', 'income', null),
    ('5000', 'Staff salaries', 'expense', null),
    ('5010', 'Security services', 'expense', null),
    ('5015', 'Facility management contract', 'expense', null),
    ('5020', 'Housekeeping', 'expense', null),
    ('5030', 'Electricity for common areas', 'expense', null),
    ('5040', 'Water', 'expense', null),
    ('5050', 'Repairs and maintenance', 'expense', null),
    ('5060', 'AMC charges', 'expense', null),
    ('5070', 'Diesel for generators', 'expense', null),
    ('5080', 'Garden and landscaping', 'expense', null),
    ('5090', 'Insurance', 'expense', null),
    ('5100', 'Professional and audit fees', 'expense', null),
    ('5110', 'Bank charges', 'expense', null),
    ('5200', 'Major repairs and projects', 'expense', null),
    ('5900', 'Miscellaneous expenses', 'expense', null)
  on conflict do nothing;
  -- Communities whose chart came before these keys: the existing accounts take them, unless another has.
  update app.ledger_accounts a set system_key = 'bookings' where a.code = '4020' and a.system_key is null
    and not exists (select 1 from app.ledger_accounts x where x.system_key = 'bookings');
  update app.ledger_accounts a set system_key = 'deposits_held' where a.code = '2300' and a.system_key is null
    and not exists (select 1 from app.ledger_accounts x where x.system_key = 'deposits_held');
$$;

-- ---------------------------------------------------------------------------------------------
-- Bills by occupier type, and CAM as a share of actual costs
-- ---------------------------------------------------------------------------------------------
alter table app.charge_plans drop constraint charge_plans_basis_check;
alter table app.charge_plans add constraint charge_plans_basis_check check (basis in ('area', 'unit_type', 'flat', 'share'));
alter table app.charge_plans
  -- Which spaces the plan charges (homes, shops, offices); null keeps the older choice by category.
  add column space_uses       text[] check (space_uses is null or (space_uses <@ '{home,shop,office,other}'::text[] and cardinality(space_uses) > 0)),
  -- Whose name the bill carries: the owner's, or the company or tenant occupying the unit.
  add column bill_to          text not null default 'owner' check (bill_to in ('owner', 'occupier')),
  -- For a share of costs: the expense accounts pooled, the margin added and how the pool is split (by area_field).
  add column cost_account_ids uuid[] not null default '{}',
  add column markup_pct       numeric(5, 2) not null default 0 check (markup_pct between 0 and 50),
  add column gst_pct          numeric(4, 2) not null default 0 check (gst_pct in (0, 5, 12, 18)),
  add constraint charge_plans_share_check check (basis <> 'share' or (area_field is not null and cardinality(cost_account_ids) > 0));

alter table app.billing_runs
  add column cost_from  date,
  add column cost_to    date,
  add column pool_paise bigint check (pool_paise is null or pool_paise >= 0),
  add column gst_paise  bigint not null default 0 check (gst_paise >= 0),
  add constraint billing_runs_cost_period check ((cost_from is null) = (cost_to is null) and (cost_to is null or cost_to >= cost_from));

alter table app.billing_run_lines
  add column gst_paise bigint not null default 0 check (gst_paise >= 0),
  add column bill_no   text check (bill_no is null or length(bill_no) <= 30),
  add column bill_to   text check (bill_to is null or length(bill_to) <= 160);
create unique index billing_run_lines_bill_no_idx on app.billing_run_lines (tenant_id, bill_no) where bill_no is not null;
grant update (bill_no, bill_to) on app.billing_run_lines to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- The operator as the site's vendor, and the commercial terms of a contract
-- ---------------------------------------------------------------------------------------------
alter table app.vendors add column operator_id uuid references app.operators (id);
create unique index vendors_operator_idx on app.vendors (tenant_id, operator_id) where operator_id is not null;

alter table app.service_contracts
  add column gst_pct              numeric(4, 2) not null default 18 check (gst_pct in (0, 5, 12, 18)),
  -- Service credit: this share of the fee for each percentage point a service level falls short, up to the cap.
  add column credit_per_point_pct numeric(4, 2) not null default 1 check (credit_per_point_pct between 0 and 10),
  add column credit_cap_pct       numeric(4, 2) not null default 10 check (credit_cap_pct between 0 and 30),
  add column invoice_prefix       text check (invoice_prefix is null or invoice_prefix ~ '^[A-Z0-9-]{2,12}$');
alter table app.contract_sites add column monthly_fee_paise bigint check (monthly_fee_paise is null or monthly_fee_paise > 0);

create function platform.set_contract_terms(p_operator uuid, p_contract uuid, p_site uuid, p_fee bigint, p_gst numeric,
                                            p_credit numeric, p_cap numeric, p_prefix text) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_prev text := current_setting('app.operator_id', true);
begin
  perform set_config('app.operator_id', p_operator::text, true);
  update app.service_contracts set gst_pct = p_gst, credit_per_point_pct = p_credit, credit_cap_pct = p_cap, invoice_prefix = p_prefix
   where id = p_contract;
  update app.contract_sites set monthly_fee_paise = p_fee where contract_id = p_contract and tenant_id = p_site;
  perform set_config('app.operator_id', coalesce(v_prev, ''), true);
end $$;
revoke all on function platform.set_contract_terms(uuid, uuid, uuid, bigint, numeric, numeric, numeric, text) from public;
grant execute on function platform.set_contract_terms(uuid, uuid, uuid, bigint, numeric, numeric, numeric, text) to pragati_platform;

-- ---------------------------------------------------------------------------------------------
-- The operator's invoices to its client
-- ---------------------------------------------------------------------------------------------
create table app.operator_invoices (
  id             uuid not null default gen_random_uuid(),
  operator_id    uuid not null default app.current_operator() references app.operators (id),
  tenant_id      uuid not null references app.tenants (id),
  contract_id    uuid not null,
  ref            text not null check (ref ~ '^[A-Z0-9][A-Z0-9/-]{2,40}$'),
  month          date not null check (extract(day from month) = 1),   -- the month the fee is for
  credit_month   date check (credit_month is null or extract(day from credit_month) = 1),
  issue_on       date not null,
  due_on         date not null,
  fee_paise      bigint not null check (fee_paise > 0),
  credit_paise   bigint not null default 0 check (credit_paise >= 0),
  credit_note    text not null default '' check (length(credit_note) <= 500),
  measured       jsonb not null default '{}' check (jsonb_typeof(measured) = 'object'),
  gst_pct        numeric(4, 2) not null check (gst_pct in (0, 5, 12, 18)),
  gst_paise      bigint not null check (gst_paise >= 0),
  total_paise    bigint not null check (total_paise > 0),
  status         text not null default 'draft' check (status in ('draft', 'issued', 'accepted', 'disputed', 'paid', 'cancelled')),
  prepared_by    uuid not null,
  issued_by      uuid,
  issued_at      timestamptz,
  decided_by     uuid,
  decided_at     timestamptz,
  dispute_note   text check (dispute_note is null or length(btrim(dispute_note)) between 3 and 1000),
  voucher_id     uuid,
  paid_on        date,
  paid_reference text check (paid_reference is null or length(paid_reference) <= 100),
  cancelled_at   timestamptz,
  cancel_note    text check (cancel_note is null or length(btrim(cancel_note)) between 3 and 500),
  created_at     timestamptz not null default now(),
  primary key (id),
  unique (operator_id, id),
  unique (operator_id, ref),
  check (credit_paise < fee_paise),
  check (total_paise = fee_paise - credit_paise + gst_paise),
  check (due_on >= issue_on),
  check (status not in ('issued', 'accepted', 'disputed', 'paid') or issued_at is not null),
  check (status <> 'disputed' or dispute_note is not null),
  check (status <> 'paid' or paid_on is not null),
  check (status <> 'cancelled' or cancel_note is not null),
  foreign key (operator_id, contract_id) references app.service_contracts (operator_id, id),
  foreign key (tenant_id, contract_id) references app.contract_sites (tenant_id, contract_id),
  foreign key (operator_id, prepared_by) references app.operator_staff (operator_id, id),
  foreign key (operator_id, issued_by) references app.operator_staff (operator_id, id),
  foreign key (tenant_id, decided_by) references app.people (tenant_id, id),
  foreign key (tenant_id, voucher_id) references app.vouchers (tenant_id, id)
);
create unique index operator_invoices_once_idx on app.operator_invoices (operator_id, contract_id, tenant_id, month) where status <> 'cancelled';
create index operator_invoices_site_idx on app.operator_invoices (tenant_id, status);

-- An issued invoice is fixed. The operator issues and cancels; the site accepts, disputes and pays;
-- neither side writes the other's part.
create function app.operator_invoice_change() returns trigger
language plpgsql
as $$
declare
  by_site boolean := app.current_tenant() is not null;
begin
  if old.status <> 'draft' and (new.tenant_id, new.contract_id, new.ref, new.month, new.credit_month, new.issue_on, new.due_on, new.fee_paise,
        new.credit_paise, new.credit_note, new.measured, new.gst_pct, new.gst_paise, new.total_paise, new.prepared_by)
      is distinct from (old.tenant_id, old.contract_id, old.ref, old.month, old.credit_month, old.issue_on, old.due_on, old.fee_paise,
        old.credit_paise, old.credit_note, old.measured, old.gst_pct, old.gst_paise, old.total_paise, old.prepared_by) then
    raise exception 'An issued invoice cannot be changed. Cancel it and issue a new one.' using errcode = 'check_violation';
  end if;
  if by_site then
    if (new.issued_by, new.issued_at, new.cancelled_at, new.cancel_note) is distinct from (old.issued_by, old.issued_at, old.cancelled_at, old.cancel_note) then
      raise exception 'The site cannot change the operator''s part of an invoice.' using errcode = 'insufficient_privilege';
    end if;
    if new.status <> old.status and not ((old.status = 'issued' and new.status in ('accepted', 'disputed'))
        or (old.status = 'disputed' and new.status = 'accepted') or (old.status = 'accepted' and new.status in ('paid', 'disputed'))) then
      raise exception 'An invoice cannot go from % to %.', old.status, new.status using errcode = 'check_violation';
    end if;
  else
    if (new.decided_by, new.decided_at, new.dispute_note, new.voucher_id, new.paid_on, new.paid_reference)
        is distinct from (old.decided_by, old.decided_at, old.dispute_note, old.voucher_id, old.paid_on, old.paid_reference) then
      raise exception 'The operator cannot change the site''s part of an invoice.' using errcode = 'insufficient_privilege';
    end if;
    if new.status <> old.status and not ((old.status = 'draft' and new.status in ('issued', 'cancelled'))
        or (old.status in ('issued', 'disputed') and new.status = 'cancelled')) then
      raise exception 'An invoice cannot go from % to %.', old.status, new.status using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger operator_invoices_change before update on app.operator_invoices
  for each row execute function app.operator_invoice_change();

-- A new invoice starts as a draft or issued, with nothing of the site's part filled in.
create function app.operator_invoice_new() returns trigger
language plpgsql
as $$
begin
  if new.status not in ('draft', 'issued') or new.decided_by is not null or new.decided_at is not null or new.dispute_note is not null
     or new.voucher_id is not null or new.paid_on is not null or new.paid_reference is not null or new.cancelled_at is not null then
    raise exception 'A new invoice is a draft or issued, with nothing decided by the site.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger operator_invoices_new before insert on app.operator_invoices
  for each row execute function app.operator_invoice_new();

alter table app.operator_invoices enable row level security;
alter table app.operator_invoices force row level security;
-- The operator sees its own invoices; a site sees those addressed to it once issued, never drafts.
create policy operator_or_site on app.operator_invoices for select
  using (operator_id = (select app.current_operator()) or (tenant_id = (select app.current_tenant()) and status <> 'draft'));
create policy operator_issues on app.operator_invoices for insert
  with check (operator_id = (select app.current_operator())
              and exists (select 1 from app.contract_sites cs where cs.operator_id = operator_invoices.operator_id
                            and cs.contract_id = operator_invoices.contract_id and cs.tenant_id = operator_invoices.tenant_id));
create policy operator_or_site_update on app.operator_invoices for update
  using (operator_id = (select app.current_operator()) or (tenant_id = (select app.current_tenant()) and status <> 'draft'))
  with check (operator_id = (select app.current_operator()) or tenant_id = (select app.current_tenant()));
grant select, insert, update on app.operator_invoices to pragati_app;

-- The operator's office keeps its own trail; the site's trail records the site's side.
create table app.operator_events (
  id          bigint generated always as identity primary key,
  operator_id uuid not null default app.current_operator() references app.operators (id),
  staff_id    uuid,
  action      text not null check (length(action) between 3 and 60),
  entity_type text not null check (length(entity_type) between 2 and 40),
  entity_id   uuid,
  summary     text not null check (length(summary) <= 500),
  at          timestamptz not null default now(),
  foreign key (operator_id, staff_id) references app.operator_staff (operator_id, id)
);
create index operator_events_idx on app.operator_events (operator_id, at desc);
alter table app.operator_events enable row level security;
alter table app.operator_events force row level security;
create policy operator_isolation on app.operator_events
  using (operator_id = (select app.current_operator())) with check (operator_id = (select app.current_operator()));
grant select, insert on app.operator_events to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Facility bookings
-- ---------------------------------------------------------------------------------------------
alter table app.facilities
  add column open_to        text[] not null default '{home}' check (cardinality(open_to) > 0 and open_to <@ '{home,shop,office,other}'::text[]),
  add column opens_at       time not null default '06:00',
  add column closes_at      time not null default '22:00',
  add column slot_minutes   smallint not null default 60 check (slot_minutes in (30, 60, 120, 240)),
  add column max_hours      smallint not null default 4 check (max_hours between 1 and 16),
  add column days_ahead     smallint not null default 30 check (days_ahead between 1 and 180),
  add column per_month      smallint not null default 4 check (per_month between 1 and 60),
  add column fee_paise      bigint not null default 0 check (fee_paise >= 0),
  add column fee_per        text not null default 'booking' check (fee_per in ('booking', 'hour')),
  add column deposit_paise  bigint not null default 0 check (deposit_paise >= 0),
  add column needs_approval boolean not null default false,
  add column cancel_hours   smallint not null default 24 check (cancel_hours between 0 and 168),
  add column rules          text not null default '' check (length(rules) <= 2000),
  add constraint facilities_hours check (closes_at > opens_at);

create table app.bookings (
  id                  uuid not null default gen_random_uuid(),
  tenant_id           uuid not null default app.current_tenant() references app.tenants (id),
  ref                 text not null,
  facility_id         uuid not null,
  unit_id             uuid not null,
  person_id           uuid not null,
  starts_at           timestamptz not null,
  ends_at             timestamptz not null,
  guests              smallint check (guests is null or guests between 1 and 1000),
  purpose             text not null default '' check (length(purpose) <= 200),
  status              text not null default 'requested' check (status in ('requested', 'confirmed', 'rejected', 'cancelled')),
  fee_paise           bigint not null default 0 check (fee_paise >= 0),
  deposit_paise       bigint not null default 0 check (deposit_paise >= 0),
  charge_journal_id   uuid,
  refund_journal_id   uuid,
  deposit_journal_id  uuid,     -- the deposit returned (or kept, in part) after the booking
  deposit_kept_paise  bigint check (deposit_kept_paise is null or deposit_kept_paise >= 0),
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text check (decision_note is null or length(decision_note) <= 500),
  cancelled_by        uuid,
  cancelled_at        timestamptz,
  cancel_note         text check (cancel_note is null or length(cancel_note) <= 500),
  created_at          timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, ref),
  check (ends_at > starts_at and ends_at <= starts_at + interval '16 hours'),
  check (status <> 'rejected' or length(btrim(decision_note)) > 0),
  check (deposit_kept_paise is null or deposit_kept_paise <= deposit_paise),
  foreign key (tenant_id, facility_id) references app.facilities (tenant_id, id),
  foreign key (tenant_id, unit_id) references app.units (tenant_id, id),
  foreign key (tenant_id, person_id) references app.people (tenant_id, id),
  foreign key (tenant_id, charge_journal_id) references app.journals (tenant_id, id),
  foreign key (tenant_id, refund_journal_id) references app.journals (tenant_id, id),
  foreign key (tenant_id, deposit_journal_id) references app.journals (tenant_id, id),
  foreign key (tenant_id, decided_by) references app.people (tenant_id, id),
  foreign key (tenant_id, cancelled_by) references app.people (tenant_id, id)
);
create index bookings_facility_idx on app.bookings (tenant_id, facility_id, starts_at);
create index bookings_unit_idx on app.bookings (tenant_id, unit_id, starts_at);

-- Two live bookings of one facility never overlap. A lock per facility makes the check safe when two
-- people book the same slot at once.
create function app.booking_no_overlap() returns trigger
language plpgsql
as $$
begin
  if new.status in ('requested', 'confirmed') then
    perform pg_advisory_xact_lock(hashtextextended('booking:' || new.facility_id::text, 0));
    if exists (select 1 from app.bookings b
                where b.tenant_id = new.tenant_id and b.facility_id = new.facility_id and b.id <> new.id
                  and b.status in ('requested', 'confirmed') and b.starts_at < new.ends_at and new.starts_at < b.ends_at) then
      raise exception 'That time is already booked.' using errcode = 'exclusion_violation';
    end if;
  end if;
  return new;
end $$;
create trigger bookings_no_overlap before insert or update of starts_at, ends_at, status on app.bookings
  for each row execute function app.booking_no_overlap();

alter table app.bookings enable row level security;
alter table app.bookings force row level security;
create policy tenant_isolation on app.bookings using (tenant_id = (select app.current_tenant()))
  with check (tenant_id = (select app.current_tenant()));
grant select, insert, update on app.bookings to pragati_app;

-- ---------------------------------------------------------------------------------------------
-- Roles: the desk runs bookings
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
           'notices.publish','documents.manage','gate.view','gate.operate','workforce.manage','bookings.manage'], 'site'),
  ('facility_manager', 'Facility manager', 'Runs day-to-day operations',
     array['property.view','units.view','people.view','approvals.view','approvals.propose','files.upload',
           'operations.view','operations.update','operations.manage','procurement.view','procurement.manage','finance.prepare',
           'notices.publish','documents.manage','gate.view','gate.operate','workforce.manage','bookings.manage'], 'site'),
  ('helpdesk', 'Helpdesk', 'Logs calls and messages as requests, sets priority, assigns and chases them',
     array['property.view','units.view','people.view','files.upload','operations.view','operations.update','operations.manage',
           'gate.view','bookings.manage'], 'inbox'),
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

-- Existing communities: the new accounts in their chart, and the new permission on their template roles.
do $$
declare
  t record;
  new_keys text[] := array['bookings.manage'];
begin
  for t in select id from app.tenants loop
    perform set_config('app.tenant_id', t.id::text, true);
    if exists (select 1 from app.ledger_accounts) then perform app.create_default_chart(); end if;
    update app.roles r
       set permissions = r.permissions || array(
             select p from unnest(tpl.permissions) p where p = any (new_keys) and not (p = any (r.permissions)) order by p)
      from platform.role_templates() tpl
     where r.key = tpl.key and r.is_template;
  end loop;
  perform set_config('app.tenant_id', '', true);
end $$;
