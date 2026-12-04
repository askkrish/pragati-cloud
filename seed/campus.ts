// Riverside Commons, Chennai: a made-up mixed-use campus run by a made-up operator, Demo Facility
// Services, for its made-up owners' association. Three residential towers, a retail arcade and an
// office block; a person for every role; two months of jobs and planned checks so every home and the
// portfolio have something real to show. Every name, number and amount is invented. Mobile numbers
// use the +91 90000 5xxxx and +91 95000 range.
//
// First run: builds the campus. Every later run (the pilot refreshes demo data every hour) adds the
// days of job history and planned checks since the last run, and raises again any "live" job whose
// clock has run out, so the homes always show a working day. The stale copy is withdrawn (cancelled),
// so it never counts in the scorecards.
import type pg from 'pg';
import { Actor } from '../server/src/actor.ts';
import { many, one, withTenant, type Tx } from '../server/src/db.ts';
import * as engine from '../server/src/services/approvals.ts';
import { writeAudit } from '../server/src/services/audit.ts';
import { importUnits } from '../server/src/services/import-units.ts';
import { addDays, localNow, zonedInstant } from '../server/src/services/schedule.ts';
import { topUpChecks } from './operations.ts';
import { seedCampusDay } from './campus-day.ts';
import { EARLY, historyStart, RECENT } from './history.ts';

const TZ = 'Asia/Kolkata';
export const CAMPUS = 'riverside-commons';
export const OPERATOR = 'demo-fs';
const meta = { requestId: 'seed', ip: null };

let s = 20261204;
const rand = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const fail = (m: string): never => { throw new Error(m); };

// The operator's people on the campus: [name, phone, role, shift]
const STAFF: [string, string, string, string | null][] = [
  ['Deepa Raghavan', '+919000050001', 'site_manager', null],
  ['Nisha Fernandes', '+919000050002', 'helpdesk', 'General'],
  ['Karthik Selvaraj', '+919000050003', 'supervisor', 'Day'],
  ['Joseph Dass', '+919000050004', 'supervisor', 'Night'],
  ['Arun Kumar', '+919000050005', 'technician', 'Day'],
  ['Bala Subramani', '+919000050006', 'technician', 'Night'],
  ['Murugan Sekar', '+919000050011', 'guard', 'Day'],
  ['Selvam Rajan', '+919000050012', 'guard', 'Night'],
  ['Meena Kannan', '+919000050021', 'housekeeping', 'Day'],
  ['Valli Perumal', '+919000050022', 'housekeeping', 'Night'],
];
const SHIFTS: [string, string, string, number][] = [['Day', '06:00', '18:00', 60], ['Night', '18:00', '06:00', 60], ['General', '09:00', '18:00', 90]];

// Planned checks and rounds: [title, category, place, assignee, start, end, frequency, extra]
type R = [string, string, string, string, string, string, 'daily' | 'weekly', { reading?: [string, string]; photo?: boolean; weekdays?: number[] }?];
const ROUTINES: R[] = [
  ['Gate area and visitor log check', 'security', 'Riverside Commons', 'Murugan Sekar', '07:00', '08:00', 'daily'],
  ['Basement parking patrol', 'security', 'Riverside Commons', 'Murugan Sekar', '11:00', '12:00', 'daily'],
  ['Perimeter patrol, day', 'security', 'Riverside Commons', 'Murugan Sekar', '15:00', '16:00', 'daily'],
  ['Perimeter patrol, evening', 'security', 'Riverside Commons', 'Selvam Rajan', '20:00', '21:00', 'daily'],
  ['Tower lobbies patrol', 'security', 'Riverside Commons', 'Selvam Rajan', '23:00', '23:59', 'daily'],
  ['Basement and pump room patrol', 'security', 'Riverside Commons', 'Selvam Rajan', '03:00', '04:00', 'daily'],
  ['Tower A lobby and lifts', 'housekeeping', 'Tower A', 'Meena Kannan', '07:00', '08:30', 'daily', { photo: true }],
  ['Retail arcade common areas', 'housekeeping', 'Retail arcade', 'Meena Kannan', '09:00', '10:30', 'daily'],
  ['Washrooms, office block', 'housekeeping', 'Office block', 'Meena Kannan', '12:00', '13:00', 'daily', { photo: true }],
  ['Garbage room wash', 'housekeeping', 'Riverside Commons', 'Meena Kannan', '15:00', '16:00', 'daily'],
  ['Office floors after hours', 'housekeeping', 'Office block', 'Valli Perumal', '19:00', '21:00', 'daily'],
  ['Clubhouse and gym', 'housekeeping', 'Riverside Commons', 'Valli Perumal', '21:30', '22:30', 'daily'],
  ['Tower lobbies, early morning', 'housekeeping', 'Riverside Commons', 'Valli Perumal', '04:30', '05:45', 'daily'],
  ['Main meter reading', 'electrical', 'Riverside Commons', 'Arun Kumar', '08:00', '09:00', 'daily', { reading: ['Main meter', 'kWh'] }],
  ['STP inlet and outlet check', 'water', 'Riverside Commons', 'Arun Kumar', '10:00', '11:00', 'daily', { reading: ['Outlet BOD', 'mg/l'] }],
  ['DG set 1, weekly run', 'electrical', 'Riverside Commons', 'Arun Kumar', '11:30', '12:30', 'weekly', { weekdays: [1, 4], reading: ['Running hours', 'h'] }],
  ['Lift machine rooms', 'lifts', 'Riverside Commons', 'Arun Kumar', '14:00', '15:00', 'weekly', { weekdays: [2, 5] }],
  ['Pump room check', 'plumbing', 'Riverside Commons', 'Bala Subramani', '22:00', '23:00', 'daily'],
  ['Overhead tank levels', 'water', 'Riverside Commons', 'Bala Subramani', '05:00', '05:50', 'daily', { reading: ['Tank level', '%'] }],
];

// Jobs that are open right now, re-raised on every refresh with the same ages: [title, kind, category, place or unit, raised by, priority, minutes ago, assignee, status]
type L = [string, 'request' | 'incident', string, string, string, string, number, string | null, string];
const LIVE: L[] = [
  ['No power in the kitchen', 'request', 'electrical', 'A-702', 'Lakshmi Narayanan', 'urgent', 38, 'Arun Kumar', 'in_progress'],
  ['Shop shutter stuck halfway', 'request', 'general', 'R-04', 'Joseph Antony', 'normal', 9, null, 'new'],
  ['Air conditioning not cooling in the meeting room', 'request', 'electrical', 'O-301', 'Kavitha Iyer', 'normal', 52, null, 'new'],
  ['Corridor lights out, Tower B floor 6', 'incident', 'electrical', 'Tower B', 'Murugan Sekar', 'high', 300, 'Arun Kumar', 'open'],
  ['Water seepage near basement ramp', 'incident', 'plumbing', 'Riverside Commons', 'Selvam Rajan', 'normal', 1530, 'Bala Subramani', 'on_hold'],
  ['Lift A2 noisy between floors 4 and 5', 'request', 'lifts', 'A-504', 'Rahul Menon', 'normal', 170, 'Arun Kumar', 'open'],
  ['Garbage not collected, Tower C floor 4', 'request', 'housekeeping', 'C-402', 'Farida Begum', 'normal', 1210, 'Meena Kannan', 'done'],
  ['Tap leaking in office block washroom, floor 2', 'incident', 'plumbing', 'Office block', 'Valli Perumal', 'low', 2700, 'Bala Subramani', 'open'],
];

const HISTORY_TITLES: Record<string, string[]> = {
  electrical: ['Switchboard sparking in the living room', 'Bathroom geyser not heating', 'Lobby light flickering', 'Power trip in the kitchen', 'Fan regulator not working'],
  plumbing: ['Kitchen sink blocked', 'Low water pressure in the bathroom', 'Flush tank leaking', 'Balcony drain overflowing', 'Water meter leaking'],
  lifts: ['Lift door not closing properly', 'Lift stopped between floors', 'Lift button not working'],
  housekeeping: ['Staircase not cleaned', 'Spill in the lobby', 'Garbage chute blocked', 'Corridor needs mopping'],
  security: ['Unknown person at the parking gate', 'Delivery vehicle parked in the fire lane', 'Gate barrier not lifting'],
  general: ['Notice board glass broken', 'Intercom not working', 'Parking slot marking faded'],
};

async function nodeId(tx: Tx, name: string) {
  return (await one(tx, `select id from app.property_nodes where name = $1`, [name]))?.id ?? fail(`no place ${name}`);
}
async function person(tx: Tx, fullName: string, phone: string | null) {
  return (await one(tx, `insert into app.people (full_name, phone_e164) values ($1, $2)
    on conflict (tenant_id, phone_e164) where phone_e164 is not null and archived_at is null do update set full_name = excluded.full_name
    returning id`, [fullName, phone]))!.id as string;
}
async function grant(tx: Tx, personId: string, roleKey: string, extra: { contractId?: string; shiftId?: string } = {}) {
  const role = (await one(tx, `select id from app.roles where key = $1`, [roleKey]))!.id;
  await tx.query(`insert into app.memberships (person_id, role_id, contract_id, shift_id) values ($1, $2, $3, $4)
    on conflict (tenant_id, person_id, role_id, scope_node_id) do update set contract_id = excluded.contract_id, shift_id = excluded.shift_id, status = 'active'`,
    [personId, role, extra.contractId ?? null, extra.shiftId ?? null]);
}
const peopleByName = async (tx: Tx) => new Map((await many(tx, `select id, full_name from app.people where archived_at is null`)).map(p => [p.full_name as string, p.id as string]));

export async function seedCampus(pool: pg.Pool, platform: pg.Pool, baseDomain: string) {
  let tenant = (await platform.query(`select id from app.tenants where slug = $1`, [CAMPUS])).rows[0]?.id as string | undefined;
  let operator = (await platform.query(`select id from app.operators where slug = $1`, [OPERATOR])).rows[0]?.id as string | undefined;
  if (!operator) {
    operator = (await platform.query(`select platform.create_operator($1, 'Demo Facility Services', 'Demo Facility Services Private Limited (made up)', true) as id`,
      [OPERATOR])).rows[0].id as string;
    await platform.query(`select platform.add_operator_staff($1, 'Priya Venkatesh', '+919000050100', 'portfolio_head')`, [operator]);
    console.log('Demo Facility Services: set up as a demo operator.');
  }
  if (!tenant) {
    tenant = (await platform.query(`select platform.create_tenant($1, 'Riverside Commons', 'Riverside Commons Owners Association (made up)', 'Chennai',
      'community', 'Riverside Commons', 'Vasudevan Iyer', '+919000050201', $2) as id`, [CAMPUS, [`${CAMPUS}.${baseDomain}`]])).rows[0].id as string;
    await platform.query(`select platform.set_demo($1, true)`, [tenant]);
    await withTenant(pool, tenant!, tx => tx.query(`update app.tenants set languages = '{en,ta,hi}'`));
    const client = (await platform.query(`select platform.add_client($1, 'Riverside Commons Owners Association', 'association') as id`, [operator])).rows[0].id;
    // Integrated facility management, renewing at the end of March, so its renewal is due on the portfolio.
    await platform.query(`select platform.create_contract($1, $2, 'DFS-RC-IFM-26', 'Integrated facility management, Riverside Commons',
      array['management', 'security', 'housekeeping', 'technical', 'helpdesk'], date '2026-04-01', date '2027-03-31', array[$3::uuid])`, [operator, client, tenant]);
  }
  if (!(await withTenant(pool, tenant, tx => one(tx, `select 1 from app.shifts limit 1`)))) {
    await withTenant(pool, tenant, async tx => { await tx.query(`set local statement_timeout = '600s'`); await buildCampus(tx); });
    console.log('Riverside Commons: built.');
  }
  // Other demo communities buy single services from the operator, so its portfolio has more than one site.
  for (const [slug, clientName, ref, title, services, starts, ends] of [
    ['palm-meadows', 'Palm Meadows Township Federation', 'DFS-PM-SEC-25', 'Security and housekeeping, Palm Meadows', ['security', 'housekeeping'], '2025-07-01', '2027-06-30'],
    ['maple-court', 'Maple Court Apartment Owners Association', 'DFS-MC-HK-26', 'Housekeeping, Maple Court', ['housekeeping'], '2026-01-01', '2026-12-31'],
  ] as const) {
    const site = (await platform.query(`select id from app.tenants where slug = $1 and is_demo`, [slug])).rows[0]?.id;
    const has = (await platform.query(`select platform.add_client($1, $2, 'association') as id`, [operator, clientName])).rows[0].id;
    const exists = site && (await withTenant(pool, site, tx => one(tx, `select 1 from app.contract_sites`)));
    if (site && !exists) await platform.query(`select platform.create_contract($1, $2, $3, $4, $5, $6::date, $7::date, array[$8::uuid])`,
      [operator, has, ref, title, services, starts, ends, site]);
  }
  await withTenant(pool, tenant, async tx => {
    await extendHistory(tx);
    await topUpJobHistory(tx);
    await refreshLiveJobs(tx);
    await topUpChecks(tx, null as any, {}, rand, localNow(TZ).day, { ...RECENT.checks });
  });
  // The gate, attendance, patrol checkpoints and shift handovers, in their own transaction.
  await withTenant(pool, tenant, async tx => { await tx.query(`set local statement_timeout = '300s'`); await seedCampusDay(tx); });
}

async function buildCampus(tx: Tx) {
  // ---------- places and units ----------
  type Row = { location: string; unit: string; type: string; floor?: number; carpet?: number; super?: number; uds?: number };
  const homes: Row[] = [];
  const size = { '2BHK': [1110, 1420, 430], '3BHK': [1540, 1980, 600] } as Record<string, number[]>;
  for (const tower of ['A', 'B', 'C']) for (let f = 1; f <= 8; f++) for (let k = 1; k <= 4; k++) {
    const type = k <= 2 ? '3BHK' : '2BHK';
    homes.push({ location: `tower:Tower ${tower} > Floor ${f}`, unit: `${tower}-${f}${String(k).padStart(2, '0')}`, type, floor: f,
      carpet: size[type][0], super: size[type][1], uds: size[type][2] });
  }
  const commercial: Row[] = [];
  for (let i = 1; i <= 10; i++) commercial.push({ location: 'zone:Retail arcade', unit: `R-${String(i).padStart(2, '0')}`, type: 'Shop', carpet: 380, super: 470, uds: 140 });
  for (let f = 1; f <= 4; f++) for (let k = 1; k <= 4; k++)
    commercial.push({ location: `block:Office block > Floor ${f}`, unit: `O-${f}${String(k).padStart(2, '0')}`, type: 'Office', floor: f, carpet: 1600, super: 2050, uds: 520 });
  const FIRST = ['Aarav', 'Aditi', 'Anand', 'Anitha', 'Bhavana', 'Chitra', 'Deepak', 'Divya', 'Ganesh', 'Gayathri', 'Hari', 'Janani', 'Karthika', 'Kavya',
    'Madhavan', 'Nandini', 'Naveen', 'Padma', 'Pooja', 'Rajiv', 'Revathi', 'Sanjay', 'Shalini', 'Suresh', 'Uma', 'Varun', 'Vidya', 'Yamini'];
  const LAST = ['Raman', 'Krishnan', 'Natarajan', 'Pillai', 'Menon', 'Nair', 'Reddy', 'Rao', 'Iyengar', 'Subramanian', 'Chandrasekar', 'Murthy', 'Joseph', 'Thomas', 'Khan', 'Shah'];
  const used = new Set<string>();
  const newName = () => { for (;;) { const n = `${pick(FIRST)} ${pick(LAST)}`; if (!used.has(n)) { used.add(n); return n; } } };
  const lines = ['location,unit,type,floor,carpet_sqft,super_sqft,uds_sqft,plot_sqft,owner_name,owner_phone,owner_share'];
  let n = 0;
  for (const r of homes) {
    const owned = rand() < 0.9 && r.unit !== 'A-702' && r.unit !== 'C-402';
    const owner = owned ? newName() : '', phone = owned ? `+9195000${String(++n).padStart(5, '0')}` : '';
    lines.push([r.location, r.unit, r.type, r.floor ?? '', r.carpet ?? '', r.super ?? '', r.uds ?? '', '', owner, phone, owned ? '100' : ''].join(','));
  }
  for (const r of commercial) lines.push([r.location, r.unit, r.type, r.floor ?? '', r.carpet ?? '', r.super ?? '', r.uds ?? '', '', '', '', ''].join(','));
  const imported = await importUnits(tx, lines.join('\n'), { dryRun: false, grantOwnerAccess: true });

  // ---------- the operator's people, on contract and on shifts ----------
  const contract = (await one(tx, `select contract_id from app.contract_sites limit 1`))!.contract_id as string;
  const shift: Record<string, string> = {};
  for (const [name, starts, ends, grace] of SHIFTS)
    shift[name] = (await one(tx, `insert into app.shifts (name, starts_at, ends_at, grace_minutes) values ($1, $2, $3, $4) returning id`, [name, starts, ends, grace]))!.id;
  for (const [name, phone, role, sh] of STAFF)
    await grant(tx, await person(tx, name, phone), role, { contractId: contract, shiftId: sh ? shift[sh] : undefined });
  // The housekeeping team reads the app in Tamil.
  await tx.query(`update app.people set language = 'ta' where full_name in ('Meena Kannan', 'Valli Perumal')`);

  // ---------- the association: committee, treasurer and residents ----------
  const committeeId = (await one(tx, `select id from app.committees where kind = 'apex'`))!.id;
  const seats: [string, string, string, string][] = [
    ['president', 'Vasudevan Iyer', '+919000050201', 'office_bearer'], ['treasurer', 'Geetha Srinivasan', '+919000050202', 'treasurer'],
    ['secretary', 'Imran Sheikh', '+919000050203', 'office_bearer'], ['member', 'Saroja Venkat', '+919000050204', 'committee_member'],
    ['member', 'Anil Prabhu', '+919000050205', 'committee_member'],
  ];
  const freeHome = async () => (await one(tx, `select u.id from app.units u join app.unit_types t on t.tenant_id = u.tenant_id and t.id = u.unit_type_id
    where t.space_use = 'home' and not exists (select 1 from app.ownerships o where o.unit_id = u.id and o.ends_on is null) and u.label not in ('A-702', 'C-402')
    order by u.label limit 1`))?.id;
  for (const [position, name, phone, role] of seats) {
    const id = await person(tx, name, phone);
    await tx.query(`insert into app.committee_seats (committee_id, person_id, position, starts_on) values ($1, $2, $3, '2026-04-01')`, [committeeId, id, position]);
    await grant(tx, id, role);
    if (role !== 'committee_member') await grant(tx, id, 'committee_member');
    const unit = await freeHome();
    if (unit) {
      await tx.query(`insert into app.ownerships (unit_id, person_id, share_pct, starts_on) values ($1, $2, 100, '2020-02-01')`, [unit, id]);
      await tx.query(`insert into app.occupancies (unit_id, person_id, relation, is_primary_contact, starts_on) values ($1, $2, 'owner', true, '2020-02-01')`, [unit, id]);
    }
  }
  await tx.query(`update app.committees set name = 'Managing committee' where id = $1`, [committeeId]);
  const unitId = async (label: string) => (await one(tx, `select id from app.units where label = $1`, [label]))!.id as string;
  // The residents named in the demo: an owner in A-702, a tenant in A-504 and an owner in C-402.
  const lakshmi = await person(tx, 'Lakshmi Narayanan', '+919000050301');
  await tx.query(`insert into app.ownerships (unit_id, person_id, share_pct, starts_on) values ($1, $2, 100, '2021-08-01')`, [await unitId('A-702'), lakshmi]);
  await tx.query(`insert into app.occupancies (unit_id, person_id, relation, is_primary_contact, starts_on) values ($1, $2, 'owner', true, '2021-08-01')`, [await unitId('A-702'), lakshmi]);
  await grant(tx, lakshmi, 'owner');
  const rahul = await person(tx, 'Rahul Menon', '+919000050302');
  await tx.query(`insert into app.occupancies (unit_id, person_id, relation, is_primary_contact, starts_on) values ($1, $2, 'tenant', true, '2025-11-01')`, [await unitId('A-504'), rahul]);
  await grant(tx, rahul, 'resident');
  const farida = await person(tx, 'Farida Begum', '+919000050303');
  await tx.query(`insert into app.ownerships (unit_id, person_id, share_pct, starts_on) values ($1, $2, 100, '2019-05-01')`, [await unitId('C-402'), farida]);
  await tx.query(`insert into app.occupancies (unit_id, person_id, relation, is_primary_contact, starts_on) values ($1, $2, 'owner', true, '2019-05-01')`, [await unitId('C-402'), farida]);
  await grant(tx, farida, 'owner');
  await tx.query(`update app.units set occupancy = case when exists (select 1 from app.occupancies o where o.unit_id = units.id and o.relation = 'tenant' and o.ends_on is null)
    then 'let_out' when exists (select 1 from app.ownerships o where o.unit_id = units.id and o.ends_on is null) then 'owner_occupied' else occupancy end`);

  // ---------- companies in the offices and shops ----------
  const companies: [string, 'company' | 'shop', string[], [string, string, 'admin' | 'employee'][]][] = [
    ['Brightline Analytics', 'company', ['O-301', 'O-302'], [['Kavitha Iyer', '+919000050401', 'admin'], ['Sameer Khanna', '+919000050402', 'employee']]],
    ['Northwind Design Studio', 'company', ['O-201'], [['Rekha Pillai', '+919000050403', 'admin']]],
    ['Kaveri Legal Associates', 'company', ['O-404'], [['Mohan Rao', '+919000050404', 'admin']]],
    ['Commons Pharmacy', 'shop', ['R-04'], [['Joseph Antony', '+919000050411', 'admin']]],
    ['Filter Coffee Corner', 'shop', ['R-01'], [['Saravanan M', '+919000050412', 'admin']]],
    ['Fresh Basket Grocers', 'shop', ['R-07', 'R-08'], [['Nazia Banu', '+919000050413', 'admin']]],
  ];
  for (const [name, kind, units, people] of companies) {
    const org = (await one(tx, `insert into app.organisations (name, kind) values ($1, $2) returning id`, [name, kind]))!.id;
    for (const u of units) await tx.query(`insert into app.organisation_units (organisation_id, unit_id, basis, starts_on) values ($1, $2, 'lease', '2025-06-01')`, [org, await unitId(u)]);
    for (const [pname, phone, position] of people) {
      const id = await person(tx, pname, phone);
      await tx.query(`insert into app.organisation_people (organisation_id, person_id, position, starts_on) values ($1, $2, $3, '2025-06-01')`, [org, id, position]);
      if (position === 'admin') await grant(tx, id, 'occupier_admin');
    }
    for (const u of units) await tx.query(`update app.units set occupancy = 'let_out' where id = $1`, [await unitId(u)]);
  }

  // ---------- assets ----------
  const root = await nodeId(tx, 'Riverside Commons');
  for (const [name, kind] of [['DG set 1 (500 kVA)', 'generator'], ['DG set 2 (500 kVA)', 'generator'], ['Sewage treatment plant (250 KLD)', 'sewage_treatment'],
    ['Lift A1', 'lift'], ['Lift A2', 'lift'], ['Lift B1', 'lift'], ['Lift C1', 'lift'], ['Fire pump set', 'fire_safety'], ['Borewell pump 1', 'pump']] as const)
    await tx.query(`insert into app.assets (ref, name, kind, node_id) values (app.next_ref('asset', 'AS'), $1, $2, $3)`, [name, kind, root]);

  // ---------- planned checks and rounds ----------
  const people = await peopleByName(tx);
  const vp = (await one(tx, `select id from app.people where full_name = 'Deepa Raghavan'`))!.id;
  const began = addDays(localNow(TZ).day, -30);
  for (const [title, category, place, who, start, end, freq, extra] of ROUTINES) {
    const r = await one(tx, `insert into app.routines (ref, title, category, node_id, assignee_person_id, created_by) values (app.next_ref('routine', 'RT'), $1, $2, $3, $4, $5) returning id`,
      [title, category, await nodeId(tx, place), people.get(who) ?? fail(`no ${who}`), vp]);
    await tx.query(`insert into app.routine_schedules (routine_id, effective_from, frequency, weekdays, starts_on, start_time, end_time, reading_label, reading_unit,
        photo_required, created_by) values ($1, $2, $3, $4, $2, $5, $6, $7, $8, $9, $10)`,
      [r!.id, began, freq, freq === 'weekly' ? extra?.weekdays ?? [1] : [], start, end, extra?.reading?.[0] ?? null, extra?.reading?.[1] ?? null, !!extra?.photo, vp]);
  }

  // ---------- 30 days of jobs: mostly fixed in time, a few late ----------
  await jobHistory(tx, addDays(localNow(TZ).day, -30), addDays(localNow(TZ).day, -1));

  // ---------- decisions waiting for the committee ----------
  const seeder = (id: string, nm: string) => new Actor('', id, nm, '', [{ roleKey: 'committee_member', roleName: '', scope: null, scopeName: null,
    perms: new Set(['approvals.propose', 'approvals.view']) }]);
  const geetha = people.get('Geetha Srinivasan')!, imran = people.get('Imran Sheikh')!, saroja = people.get('Saroja Venkat')!;
  for (const [title, details, amount, votes] of [
    ['Replace the ropes of lift A2', 'The lift contractor found worn ropes on A2 during the November service. Quotation from the AMC vendor attached in the job.', 340000, [[imran, 'Imran Sheikh']]],
    ['Pest control contract for 2027', 'Quarterly treatment of common areas, basements and the retail arcade. Same vendor as this year, 6% higher.', 120000, [[imran, 'Imran Sheikh'], [saroja, 'Saroja Venkat']]],
  ] as const) {
    const res = await engine.propose(tx, seeder(geetha, 'Geetha Srinivasan'), { subjectType: 'expense', title, details, amountPaise: String(amount * 100), scopeNodeId: null });
    await writeAudit(tx, seeder(geetha, 'Geetha Srinivasan'), meta, 'approval.proposed', 'approval_request', res!.id, `${res!.ref} raised: ${title}`);
    for (const [id, nm] of votes) await engine.vote(tx, seeder(id, nm), res!.id, 'approve', '');
  }
  console.log(`Riverside Commons: ${imported.unitsCreated} units, ${imported.peopleCreated} owners`);
}

// Past jobs, one to three a day: residents' requests and staff's incidents, most answered and fixed
// within their targets, a few late.
async function jobHistory(tx: Tx, from: string, to: string, rates: { response: number; fix: number } = RECENT) {
  const people = await peopleByName(tx);
  const root = await nodeId(tx, 'Riverside Commons');
  const homesWithPeople = await many(tx, `select u.id as unit, u.label, u.node_id, coalesce(o.person_id, oc.person_id) as person
    from app.units u left join app.ownerships o on o.unit_id = u.id and o.ends_on is null
    left join app.occupancies oc on oc.unit_id = u.id and oc.ends_on is null and oc.relation = 'tenant'
    where coalesce(o.person_id, oc.person_id) is not null order by u.label`);
  const sla = { response: { urgent: 15, high: 60, normal: 240, low: 1440 }, fix: { urgent: 240, high: 480, normal: 1440, low: 4320 } } as const;
  const guards = ['Murugan Sekar', 'Selvam Rajan'], cleaners = ['Meena Kannan', 'Valli Perumal'], techs = ['Arun Kumar', 'Bala Subramani'];
  let added = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) {
    for (let k = 0, count = 1 + Math.floor(rand() * 3); k < count; k++) {
      const incident = rand() < 0.3;
      const category = incident ? pick(['security', 'plumbing', 'electrical', 'housekeeping'] as const) : pick(['electrical', 'plumbing', 'lifts', 'housekeeping', 'general'] as const);
      const priority = incident ? pick(['high', 'normal', 'normal', 'low'] as const) : (rand() < 0.15 ? 'urgent' : 'normal');
      const hour = 7 + Math.floor(rand() * 14), minute = Math.floor(rand() * 60);
      const created = zonedInstant(day, `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, TZ);
      const home = pick(homesWithPeople);
      const raisedBy = incident ? people.get(pick(category === 'housekeeping' ? cleaners : guards))! : home.person;
      const assignee = people.get(category === 'housekeeping' ? pick(cleaners) : pick(techs))!;
      const responseIn = rand() < rates.response ? Math.max(2, Math.round(sla.response[priority] * (0.15 + rand() * 0.7))) : Math.round(sla.response[priority] * (1.1 + rand()));
      const fixIn = rand() < rates.fix ? Math.round(sla.fix[priority] * (0.2 + rand() * 0.7)) : Math.round(sla.fix[priority] * (1.05 + rand() * 0.8));
      // A job still running at the time of this run stays open; its clock carries on.
      if (created.getTime() + fixIn * 60_000 > Date.now()) continue;
      await addJob(tx, { title: pick(HISTORY_TITLES[category]), kind: incident ? 'incident' : 'request', category, priority,
        node: incident ? root : home.node_id, unit: incident ? null : home.unit, raisedBy, assignee, created, responseIn, fixIn, status: 'closed' });
      added++;
    }
  }
  if (added) console.log(`  Riverside Commons: ${added} past jobs added up to ${to}`);
}

type Job = { title: string; kind: string; category: string; priority: string; node: string; unit: string | null; raisedBy: string;
  assignee: string | null; created: Date; responseIn: number | null; fixIn: number | null; status: string; note?: string };

async function addJob(tx: Tx, j: Job) {
  const at = (mins: number) => new Date(j.created.getTime() + mins * 60_000);
  const assignedAt = j.assignee && j.responseIn !== null ? at(j.responseIn) : null;
  const doneAt = j.fixIn !== null && ['done', 'closed'].includes(j.status) ? at(j.fixIn) : null;
  const closedAt = j.status === 'closed' && doneAt ? new Date(Math.min(doneAt.getTime() + 90 * 60_000, Date.now() - 60_000)) : null;
  const started = j.assignee && ['in_progress', 'on_hold', 'done', 'closed'].includes(j.status) && assignedAt ? new Date(assignedAt.getTime() + 10 * 60_000) : null;
  const ref = (await one(tx, `select app.next_ref('work', 'WO') as ref`))!.ref;
  const w = await one(tx, `insert into app.work_orders (ref, kind, title, category, priority, status, node_id, unit_id, raised_by, assignee_person_id,
      started_at, completed_at, closed_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) returning id`,
    [ref, j.kind, j.title, j.category, j.priority, j.status, j.node, j.unit, j.raisedBy, j.assignee, started, doneAt, closedAt, j.created]);
  const up = (kind: string, when: Date, body: string, from?: string, to?: string, staff = false) => tx.query(
    `insert into app.work_updates (work_order_id, person_id, kind, body, from_status, to_status, staff_only, at) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [w!.id, kind === 'created' ? j.raisedBy : j.assignee ?? j.raisedBy, kind, body, from ?? null, to ?? null, staff, when]);
  await up('created', j.created, j.kind === 'request' ? 'Request raised' : 'Incident reported', undefined, j.status === 'new' ? 'new' : 'open');
  if (assignedAt) await up('assigned', assignedAt, 'Assigned to staff');
  if (started) await up('status', started, 'Work started', 'open', 'in_progress');
  if (j.status === 'on_hold' && started) await up('status', new Date(started.getTime() + 40 * 60_000), j.note ?? 'Waiting for the waterproofing vendor', 'in_progress', 'on_hold');
  if (doneAt) await up('status', doneAt, 'Fixed', 'in_progress', 'done');
  if (closedAt) await up('status', closedAt, 'Checked and closed', 'done', 'closed');
  return w!.id as string;
}

// The open jobs the homes show. Each is raised again, at its usual age, when it has none open or its
// clock has run out (the seepage is meant to be late, until it is six hours past its time). The stale
// copy is withdrawn, so it never counts in the scorecards.
async function refreshLiveJobs(tx: Tx) {
  const people = await peopleByName(tx);
  const now = Date.now();
  const fix: Record<string, number> = { urgent: 240, high: 480, normal: 1440, low: 4320 };
  const respond: Record<string, number> = { urgent: 15, high: 60, normal: 240, low: 1440 };
  const root = await nodeId(tx, 'Riverside Commons');
  let raised = 0;
  for (const [title, kind, category, where, by, priority, ago, who, status] of LIVE) {
    const open = await one(tx, `select id, status, created_at, assignee_person_id from app.work_orders
      where title = $1 and status not in ('closed', 'cancelled') order by created_at desc limit 1`, [title]);
    if (open) {
      const age = (now - new Date(open.created_at).getTime()) / 60_000;
      const limit = status === 'done' ? 3 * 1440 : !open.assignee_person_id ? respond[priority] : fix[priority];
      const meantLate = ago > limit;
      if (meantLate ? age < ago + 360 : age < limit) continue;
      const assignee = open.assignee_person_id ?? people.get('Nisha Fernandes')!;
      await tx.query(`update app.work_orders set status = 'cancelled', closed_at = now() where id = $1`, [open.id]);
      await tx.query(`insert into app.work_updates (work_order_id, person_id, kind, body, from_status, to_status) values ($1, $2, 'status', $3, $4, 'cancelled')`,
        [open.id, assignee, 'Withdrawn: demo request raised again', open.status]);
    }
    const unit = /^[A-Z]-\d+$/.test(where) ? await one(tx, `select id, node_id from app.units where label = $1`, [where]) : null;
    const node = unit ? unit.node_id : where === 'Riverside Commons' ? root : await nodeId(tx, where);
    await addJob(tx, { title, kind, category, priority, node, unit: unit?.id ?? null, raisedBy: people.get(by) ?? fail(`no ${by}`),
      assignee: who ? people.get(who)! : null, created: new Date(now - ago * 60_000), responseIn: who ? Math.min(ago - 1, Math.max(3, Math.round(ago * 0.08))) : null,
      fixIn: status === 'done' ? Math.min(ago - 5, Math.round(fix[priority] * 0.6)) : null, status });
    raised++;
  }
  if (raised) console.log(`  Riverside Commons: ${raised} live jobs raised`);
}

// Days of past jobs since the last run.
// The history reaches back to the start of the month 60 days ago. A campus built with less (the first
// pilot kept 30 days) is extended once: each routine's schedule starts at the beginning of the history
// and its checks are filled in before the first one, and past jobs are added before the earliest.
async function extendHistory(tx: Tx) {
  const today = localNow(TZ).day, start = historyStart(today);
  const moved = await tx.query(`update app.routine_schedules s set effective_from = $1, starts_on = least(s.starts_on, $1::date)
    where s.effective_from > $1::date and s.effective_from = (select min(x.effective_from) from app.routine_schedules x where x.routine_id = s.routine_id)
      and not exists (select 1 from app.routine_checks c where c.routine_id = s.routine_id and c.occurrence_on < $1::date)`, [start]);
  if (moved.rowCount) await topUpChecks(tx, null as any, {}, rand, addDays(today, -1), { ...EARLY.checks });
  const live = LIVE.map(l => l[0]);
  const first = await one(tx, `select min((created_at at time zone 'Asia/Kolkata')::date)::text as day from app.work_orders
    where status = 'closed' and kind in ('request', 'incident') and not (title = any ($1))`, [live]);
  if (first?.day && first.day > addDays(start, 1)) await jobHistory(tx, start, addDays(first.day, -1), EARLY);
}

async function topUpJobHistory(tx: Tx) {
  const live = LIVE.map(l => l[0]);
  const last = await one(tx, `select max((created_at at time zone 'Asia/Kolkata')::date)::text as day from app.work_orders
    where status = 'closed' and not (title = any ($1))`, [live]);
  const yesterday = addDays(localNow(TZ).day, -1);
  if (last?.day && last.day < yesterday) await jobHistory(tx, addDays(last.day, 1), yesterday);
}
