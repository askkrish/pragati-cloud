// Residents' ratings of finished requests, and the community's polls, for a demo community. Every
// name, answer and comment is invented. Runs on every seed: requests finished since the last run get
// rated (most of them, as residents do), and the three demo polls are made once, with the open ones
// kept open by moving their closing date on.
import { many, one, type Tx } from '../server/src/db.ts';

// A steady, made-up spread: mostly 4 and 5 stars, a few 3s, the odd unhappy resident.
const SCORES = [5, 4, 5, 5, 4, 3, 5, 4, 2, 5, 4, 4, 5, 3, 5, 1, 4, 5];
const COMMENTS: Record<number, string[]> = {
  5: ['Fixed the same day. Thank you!', 'The plumber explained what was wrong and cleaned up after.', 'Very quick, and he called before coming.', ''],
  4: ['Done well, though it took two visits.', 'Good work. The time slot was later than I asked for.', ''],
  3: ['Fixed, but I had to call the office twice to get someone.', 'It works now; the paint patch does not match.'],
  2: ['Took four days for a small leak. Please keep people informed.'],
  1: ['Marked done but the switch still sparks. Please send someone again.'],
};
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

// Association communities raise fewer demo jobs than the campus; give each a run of finished requests
// over the last six weeks (once), so request history and ratings mean something there too.
// Most are fixed within the day, as a decent site manages; two run late.
const PAST = [
  ['Bathroom tap leaking', 'plumbing', 26, 0.6], ['Corridor light not working outside the flat', 'electrical', 39, 0.4],
  ['Kitchen sink blocked', 'plumbing', 31, 0.8], ['Main door lock stiff', 'general', 22, 0.9], ['Balcony drain overflowing in rain', 'plumbing', 44, 2.8],
  ['Doorbell not ringing', 'electrical', 12, 0.6], ['Seepage patch on the bedroom wall', 'general', 36, 4.0], ['Exhaust fan noisy in the kitchen', 'electrical', 18, 0.7],
  ['Low water pressure in the shower', 'plumbing', 9, 0.5], ['Window latch broken', 'general', 28, 0.9], ['Power socket sparking in the hall', 'electrical', 15, 0.3],
  ['Mosquitoes from the duct area', 'housekeeping', 6, 0.3],
] as const;

// Housekeeping is what the operator is contracted for in the association demos, so its scorecard
// measures these: each past month gets a handful of requests, all but one fixed within the day.
const HOUSEKEEPING = [
  ['Lift lobby not swept since morning', 3], ['Garbage not collected from our floor', 5], ['Stairwell needs mopping after the rain', 4],
  ['Cobwebs along the corridor ceiling', 6], ['Bad smell near the garbage chute', 30],
] as const;

export async function seedPastRequests(tx: Tx) {
  const have = (await one(tx, `select count(*)::int as n from app.work_orders where kind = 'request' and status in ('done', 'closed')`))!.n;
  if (have >= 6) return 0;
  const fixer = await one(tx, `select p.id from app.memberships m join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id
    join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    where m.status = 'active' and r.key = any (array['technician', 'staff', 'facility_manager', 'site_manager']) order by array_position(array['technician', 'staff', 'facility_manager', 'site_manager'], r.key), p.phone_e164 limit 1`);
  const homes = await many(tx, `select distinct on (u.id) u.id as unit_id, u.node_id, o.person_id from app.units u
      join app.ownerships o on o.tenant_id = u.tenant_id and o.unit_id = u.id and o.ends_on is null
    where u.archived_at is null order by u.id, o.person_id limit 400`);
  if (!fixer || homes.length < PAST.length) return 0;
  let n = 0;
  for (const [i, [title, category, daysAgo, fixDays]] of PAST.entries()) {
    const home = homes[(hash(title) + i * 37) % homes.length];
    const created = new Date(Date.now() - daysAgo * 86_400_000 - (hash(title) % 600) * 60_000);
    const assigned = new Date(created.getTime() + (30 + hash(title) % 180) * 60_000);
    const started = new Date(assigned.getTime() + 25 * 60_000);
    const done = new Date(Math.min(created.getTime() + fixDays * 86_400_000, Date.now() - 3_600_000));
    const closed = new Date(Math.min(done.getTime() + 20 * 3_600_000, Date.now() - 1_800_000));
    const status = daysAgo > 8 ? 'closed' : 'done';
    const ref = (await one(tx, `select app.next_ref('work', 'WO') as ref`))!.ref;
    const w = (await one(tx, `insert into app.work_orders (ref, kind, title, category, priority, status, node_id, unit_id, raised_by, assignee_person_id,
        started_at, completed_at, closed_at, created_at, updated_at) values ($1, 'request', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) returning id`,
      [ref, title, category, category === 'electrical' && fixDays < 0.35 ? 'urgent' : 'normal', status, home.node_id, home.unit_id, home.person_id, fixer.id,
        started, done, status === 'closed' ? closed : null, created]))!;
    const up = (kind: string, at: Date, body: string, by: string, from: string | null = null, to: string | null = null) => tx.query(
      `insert into app.work_updates (work_order_id, person_id, kind, body, from_status, to_status, at) values ($1, $2, $3, $4, $5, $6, $7)`,
      [w.id, by, kind, body, from, to, at]);
    await up('created', created, 'Request raised', home.person_id, null, 'open');
    await up('assigned', assigned, 'Assigned to staff', fixer.id);
    await up('status', started, 'Work started', fixer.id, 'open', 'in_progress');
    await up('status', done, 'Fixed', fixer.id, 'in_progress', 'done');
    if (status === 'closed') await up('status', closed, 'Checked and closed', fixer.id, 'done', 'closed');
    n++;
  }
  return n;
}

// The owner and the resident the demo's sign-in page offers (the first by the same order it uses)
// each have a finished request: one closed and rated, one done in the last two days and waiting for
// their rating, so the demo can show "Rate it".
async function demoPersonas(tx: Tx) {
  return many(tx, `select distinct on (r.key) r.key, p.id, h.unit_id, u.node_id from app.memberships m
      join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id
      join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null and p.phone_e164 is not null
      join lateral (select unit_id from app.ownerships where person_id = p.id and ends_on is null
                    union all select unit_id from app.occupancies where person_id = p.id and ends_on is null limit 1) h on true
      join app.units u on u.tenant_id = m.tenant_id and u.id = h.unit_id
    where m.status = 'active' and r.key in ('owner', 'resident')
    order by r.key, (p.phone_e164 like '+9190000%') desc, p.phone_e164`);
}

export async function seedPersonaRequests(tx: Tx) {
  const fixer = await one(tx, `select p.id from app.memberships m join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id
    join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    where m.status = 'active' and r.key = any (array['technician', 'staff', 'facility_manager', 'site_manager']) order by array_position(array['technician', 'staff', 'facility_manager', 'site_manager'], r.key), p.phone_e164 limit 1`);
  if (!fixer) return 0;
  let n = 0;
  for (const who of await demoPersonas(tx)) {
    const recent = await one(tx, `select 1 from app.work_orders where kind = 'request' and raised_by = $1 and status in ('done', 'closed')
      and completed_at > now() - interval '5 days'`, [who.id]);
    if (recent) continue;
    for (const [title, category, daysAgo, rating] of [['Geyser not heating', 'electrical', 12, 5], ['Water dripping from the AC outlet pipe', 'plumbing', 1.5, 0]] as const) {
      if (rating && await one(tx, `select 1 from app.work_orders where raised_by = $1 and title = $2`, [who.id, title])) continue;
      const created = new Date(Date.now() - daysAgo * 86_400_000);
      const assigned = new Date(created.getTime() + 40 * 60_000), started = new Date(created.getTime() + 75 * 60_000);
      const done = new Date(Math.min(created.getTime() + 5 * 3_600_000, Date.now() - 3_600_000));
      const closed = rating ? new Date(done.getTime() + 18 * 3_600_000) : null;
      const ref = (await one(tx, `select app.next_ref('work', 'WO') as ref`))!.ref;
      const w = (await one(tx, `insert into app.work_orders (ref, kind, title, category, priority, status, node_id, unit_id, raised_by, assignee_person_id,
          started_at, completed_at, closed_at, created_at, updated_at) values ($1, 'request', $2, $3, 'normal', $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) returning id`,
        [ref, title, category, closed ? 'closed' : 'done', who.node_id, who.unit_id, who.id, fixer.id, started, done, closed, created]))!;
      const up = (kind: string, at: Date, body: string, by: string, from: string | null = null, to: string | null = null) => tx.query(
        `insert into app.work_updates (work_order_id, person_id, kind, body, from_status, to_status, at) values ($1, $2, $3, $4, $5, $6, $7)`,
        [w.id, by, kind, body, from, to, at]);
      await up('created', created, 'Request raised', who.id, null, 'open');
      await up('assigned', assigned, 'Assigned to staff', fixer.id);
      await up('status', started, 'Work started', fixer.id, 'open', 'in_progress');
      await up('status', done, rating ? 'Heating element replaced; tested for 20 minutes.' : 'Drain pipe re-sealed and clamped. Please check it this evening.', fixer.id, 'in_progress', 'done');
      if (closed) await up('status', closed, 'Checked and closed', fixer.id, 'done', 'closed');
      if (rating) await tx.query(`insert into app.work_feedback (work_order_id, person_id, rating, comment, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)`,
        [w.id, who.id, rating, 'Came within the hour and fixed it properly.', closed]);
      n++;
    }
  }
  return n;
}

export async function seedHousekeeping(tx: Tx) {
  const homes = await many(tx, `select distinct on (u.id) u.id as unit_id, u.node_id, o.person_id from app.units u
      join app.ownerships o on o.tenant_id = u.tenant_id and o.unit_id = u.id and o.ends_on is null
    where u.archived_at is null order by u.id, o.person_id limit 200`);
  const fixer = await one(tx, `select p.id from app.memberships m join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id
    join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    where m.status = 'active' and r.key = any (array['housekeeping', 'staff', 'facility_manager', 'site_manager']) order by array_position(array['housekeeping', 'staff', 'facility_manager', 'site_manager'], r.key), p.phone_e164 limit 1`);
  if (!fixer || homes.length < 5) return 0;
  let n = 0;
  // The last two whole months, and this month so far.
  for (const back of [2, 1, 0]) {
    const start = (await one(tx, `select (date_trunc('month', now() at time zone t.timezone) - make_interval(months => $1))::date as d,
        (date_trunc('month', now() at time zone t.timezone) - make_interval(months => $1 - 1))::date as e from app.tenants t`, [back]))!;
    const have = (await one(tx, `select count(*)::int as n from app.work_orders where kind = 'request' and category = 'housekeeping'
      and created_at >= $1::date and created_at < $2::date`, [start.d, start.e]))!.n;
    const want = back === 0 ? 2 : HOUSEKEEPING.length;
    for (const [i, [title, hours]] of HOUSEKEEPING.slice(0, Math.max(0, want - have)).entries()) {
      const day = new Date(new Date(start.d).getTime() + (3 + i * 5) * 86_400_000 + (9 + i) * 3_600_000 - 5.5 * 3_600_000);
      if (day.getTime() + hours * 3_600_000 > Date.now() - 3_600_000) continue;
      const home = homes[(hash(title) + back * 11) % homes.length];
      const assigned = new Date(day.getTime() + 25 * 60_000), started = new Date(day.getTime() + 50 * 60_000);
      const done = new Date(day.getTime() + hours * 3_600_000), closed = new Date(done.getTime() + 6 * 3_600_000);
      const ref = (await one(tx, `select app.next_ref('work', 'WO') as ref`))!.ref;
      const w = (await one(tx, `insert into app.work_orders (ref, kind, title, category, priority, status, node_id, unit_id, raised_by, assignee_person_id,
          started_at, completed_at, closed_at, created_at, updated_at) values ($1, 'request', $2, 'housekeeping', 'normal', 'closed', $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
        [ref, title, home.node_id, home.unit_id, home.person_id, fixer.id, started, done, closed, day]))!;
      const up = (kind: string, at: Date, body: string, by: string, from: string | null = null, to: string | null = null) => tx.query(
        `insert into app.work_updates (work_order_id, person_id, kind, body, from_status, to_status, at) values ($1, $2, $3, $4, $5, $6, $7)`,
        [w.id, by, kind, body, from, to, at]);
      await up('created', day, 'Request raised', home.person_id, null, 'open');
      await up('assigned', assigned, 'Assigned to staff', fixer.id);
      await up('status', started, 'Work started', fixer.id, 'open', 'in_progress');
      await up('status', done, 'Cleaned and checked', fixer.id, 'in_progress', 'done');
      await up('status', closed, 'Checked and closed', fixer.id, 'done', 'closed');
      n++;
    }
  }
  return n;
}

export async function seedRatings(tx: Tx) {
  // Requests raised by a resident, finished in the last 70 days and not yet rated; about three in four get a rating.
  const done = await many(tx, `select w.id, w.ref, w.raised_by, w.completed_at from app.work_orders w
    where w.kind = 'request' and w.status in ('done', 'closed') and w.raised_by is not null and w.completed_at > now() - interval '70 days'
      and not exists (select 1 from app.work_feedback f where f.work_order_id = w.id)
      and not (w.raised_by = any ($1::uuid[]) and w.completed_at > now() - interval '5 days')
      and exists (select 1 from app.ownerships o where o.person_id = w.raised_by union select 1 from app.occupancies c where c.person_id = w.raised_by)`,
    [(await demoPersonas(tx)).map(p => p.id)]);
  let n = 0;
  for (const w of done) {
    const h = hash(w.ref);
    if (h % 4 === 0) continue;
    const rating = SCORES[h % SCORES.length];
    const said = COMMENTS[rating][(h >> 3) % COMMENTS[rating].length];
    const at = new Date(Math.min(Date.now() - 60_000, new Date(w.completed_at).getTime() + (2 + h % 30) * 3_600_000));
    await tx.query(`insert into app.work_feedback (work_order_id, person_id, rating, comment, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)
      on conflict do nothing`, [w.id, w.raised_by, rating, said, at]);
    n++;
  }
  return n;
}

const POLLS = [
  { question: 'Which Sunday suits you for cleaning the overhead water tanks?', audience: 'everyone', showResults: 'always',
    details: 'Water will be off from 8am to 2pm in the blocks being cleaned. Choose the Sunday that suits your home best.',
    options: ['The coming Sunday', 'The Sunday after', 'The last Sunday of the month'], openDays: 5, ageDays: 3, turnout: 0.45, lean: [5, 3, 2] },
  { question: 'Should we put EV charging points in the basement car park?', audience: 'owners', showResults: 'after_close',
    details: 'The electrician\'s estimate is about ₹4.2 lakh for six points with separate meters. The committee will take the result to the next general body meeting.',
    options: ['Yes, shared by all owners', 'Yes, paid only by those who use them', 'Not now'], openDays: 9, ageDays: 2, turnout: 0.35, lean: [2, 6, 3] },
  { question: 'Where should the New Year gathering be held?', audience: 'everyone', showResults: 'always',
    details: 'Snacks and music from 8pm to 11pm, paid from the events fund.',
    options: ['Community hall', 'Terrace garden', 'Near the pool'], openDays: -6, ageDays: 16, turnout: 0.5, lean: [3, 5, 1] },
];

export async function seedPolls(tx: Tx) {
  const creator = await one(tx, `select s.person_id as id from app.committee_seats s where s.ends_on is null
    order by array_position(array['secretary', 'president', 'treasurer'], s.position::text) nulls last limit 1`);
  if (!creator) return 0;
  const residents = await many(tx, `select x.person_id as id, bool_or(x.owner) as owner from (
      select person_id, true as owner from app.ownerships where ends_on is null
      union all select person_id, false from app.occupancies where ends_on is null) x group by x.person_id order by x.person_id`);
  let made = 0;
  for (const p of POLLS) {
    const have = await one(tx, `select id, closed_at from app.polls where question = $1`, [p.question]);
    if (have) {
      // Keep the open demo polls open: move the closing date on when it has passed.
      if (p.openDays > 0 && !have.closed_at)
        await tx.query(`update app.polls set closes_at = greatest(closes_at, now() + make_interval(days => $2)) where id = $1`, [have.id, Math.min(3, p.openDays)]);
      continue;
    }
    const ref = (await one(tx, `select app.next_ref('poll', 'PL') as ref`))!.ref;
    const created = new Date(Date.now() - p.ageDays * 86_400_000);
    const closes = new Date(Date.now() + p.openDays * 86_400_000);
    const poll = (await one(tx, `insert into app.polls (ref, question, details, audience, closes_at, show_results, created_by, created_at, closed_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [ref, p.question, p.details, p.audience, closes, p.showResults, creator.id, created, p.openDays < 0 ? closes : null]))!;
    const options = [];
    for (const [i, label] of p.options.entries())
      options.push((await one(tx, `insert into app.poll_options (poll_id, position, label) values ($1, $2, $3) returning id`, [poll.id, i + 1, label]))!.id);
    // The demo's owner and resident leave the open polls for the presenter to answer.
    const keep = p.openDays > 0 ? new Set((await demoPersonas(tx)).map(x => x.id)) : new Set<string>();
    const voters = residents.filter(r => (p.audience !== 'owners' || r.owner) && !keep.has(r.id));
    const total = p.lean.reduce((a, b) => a + b, 0);
    for (const v of voters) {
      const h = hash(`${p.question}${v.id}`);
      if ((h % 1000) / 1000 >= p.turnout) continue;
      let pick = (h >> 10) % total, k = 0;
      while (pick >= p.lean[k]) pick -= p.lean[k++];
      const at = new Date(created.getTime() + (h % Math.max(1, Math.min(p.ageDays, p.ageDays + p.openDays))) * 86_400_000 + (h % 600) * 60_000);
      await tx.query(`insert into app.poll_votes (poll_id, person_id, option_id, voted_at) values ($1, $2, $3, $4) on conflict do nothing`,
        [poll.id, v.id, options[k], new Date(Math.min(at.getTime(), Date.now() - 60_000))]);
    }
    made++;
  }
  return made;
}
