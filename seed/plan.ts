// The committee's areas, the site manager's list and the daily updates for a demo community. Every
// name, job and note is invented. Runs on every seed: the first run sets things up; later runs roll
// the list on when its review date has passed and fill in the daily updates of days that have none,
// so the demo always shows a live list and a week of updates.
import { Actor } from '../server/src/actor.ts';
import { many, one, type Tx } from '../server/src/db.ts';
import { writeAudit } from '../server/src/services/audit.ts';
import * as plan from '../server/src/services/plan.ts';
import { addDays } from '../server/src/services/schedule.ts';

const meta = { requestId: 'seed', ip: null };
const NOTES = [
  'Pump 2 serviced; pressure normal again on the top floors. Waiting for the lift vendor to confirm Thursday.',
  'Two housekeeping staff on leave; common areas covered by the morning team. Terrace door lock replaced.',
  'Generator test run done, 18 minutes, no fault. Painter visited for the railings and will send a quote tomorrow.',
  'Water tanker came at 7am as the borewell level is low. Asked the plumber to check the float valve in tank 3.',
  'CCTV camera at the north gate back up after a cable fix. Need the committee to decide on the pest control renewal.',
  'Storm drain cover by the north gate barricaded and the welder booked for tomorrow morning.',
  'Lift A2 rope replacement waiting for approval; lift kept running under the vendor’s weekly check.',
];
const READERS = 3;

const actorFor = (id: string, name: string) =>
  new Actor('', id, name, '', [{ roleKey: 'seed', roleName: '', scope: null, scopeName: null, perms: new Set(['plan.request', 'plan.steer']) }]);

async function personByRole(tx: Tx, keys: string[]) {
  return one(tx, `select p.id, p.full_name from app.memberships m join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id
    join app.people p on p.tenant_id = m.tenant_id and p.id = m.person_id and p.archived_at is null
    where m.status = 'active' and r.key = any ($1::text[]) order by array_position($1::text[], r.key), p.phone_e164 limit 1`, [keys]);
}

export async function seedPlan(tx: Tx, slug: string) {
  await plan.ensureAreas(tx);
  const { day } = await plan.siteDay(tx);
  const committee = await many(tx, `select distinct p.id, p.full_name, p.phone_e164 from app.committee_seats s
      join app.people p on p.tenant_id = s.tenant_id and p.id = s.person_id and p.archived_at is null
    where s.ends_on is null order by p.phone_e164 limit 8`);
  if (committee.length < 2) return;
  const manager = await personByRole(tx, ['site_manager', 'facility_manager']);
  const lead = committee[0];

  // ---------- owners for the areas, and a coordinator, once ----------
  if (!await one(tx, `select 1 from app.area_owner_changes limit 1`)) {
    const coordRole = (await one(tx, `select id from app.roles where key = 'coordinator'`))?.id;
    // A member who is not an office bearer steers the list with the committee, as at JAOA.
    const coordinator = committee[Math.min(3, committee.length - 1)];
    if (coordRole && !await one(tx, `select 1 from app.memberships where person_id = $1 and role_id = $2`, [coordinator.id, coordRole]))
      await tx.query(`insert into app.memberships (person_id, role_id) values ($1, $2)`, [coordinator.id, coordRole]);
    const areas = await many(tx, `select id, number, name from app.areas where archived_at is null order by number`);
    const since = addDays(day, -40);
    // The treasurer looks after finance; the rest are shared round the committee.
    const treasurer = await one(tx, `select s.person_id as id from app.committee_seats s where s.position = 'treasurer' and s.ends_on is null limit 1`);
    const others = committee.filter(c => c.id !== treasurer?.id);
    for (const [i, a] of areas.entries()) {
      const owner = a.number === 10 && treasurer ? committee.find(c => c.id === treasurer.id)! : others[i % others.length];
      await tx.query(`update app.areas set owner_person_id = $2, owner_since = $3 where id = $1`, [a.id, owner.id, since]);
      await tx.query(`insert into app.area_owner_changes (area_id, from_person_id, to_person_id, effective_on, reason, changed_by, created_at)
        values ($1, null, $2, $3, 'Agreed at the committee meeting', $4, $3::date + time '20:30')`, [a.id, owner.id, since, lead.id]);
    }
    // One handover between members, to show the history.
    if (others.length > 2 && areas[3]) {
      const was = others[3 % others.length], now = others[(3 + 1) % others.length];
      await tx.query(`update app.areas set owner_person_id = $2, owner_since = $3 where id = $1`, [areas[3].id, now.id, addDays(day, -12)]);
      await tx.query(`insert into app.area_owner_changes (area_id, from_person_id, to_person_id, effective_on, reason, changed_by, created_at)
        values ($1, $2, $3, $4, $5, $6, $4::date + time '19:00')`,
        [areas[3].id, was.id, now.id, addDays(day, -12), `${was.full_name.split(' ')[0]} is travelling until February`, lead.id]);
    }
    await writeAudit(tx, actorFor(lead.id, lead.full_name), meta, 'area.owner', 'area', null, `Owners agreed for ${areas.length} areas`);
  }

  // ---------- what members asked for, and a safety matter, once ----------
  if (!await one(tx, `select 1 from app.work_orders where plan_requested_at is not null limit 1`)) {
    const root = (await one(tx, `select id from app.property_nodes where parent_id is null and archived_at is null order by sort_order limit 1`))!.id;
    const asks: [number, string, string, string, boolean][] = [
      [1, 'Repaint the clubhouse railings before the new year', 'Rust is showing on the pool side; residents have mentioned it twice.', 'general', false],
      [2, 'Trim the trees over the visitor parking', 'Branches touch the cars after the rains.', 'garden', false],
      [0, 'Loose cover on the storm drain by the north gate', 'The cover rocks when a car passes; a child could trip on the edge.', 'general', true],
    ];
    for (const [who, title, details, category, safety] of asks) {
      const by = committee[who % committee.length];
      const ref = (await one(tx, `select app.next_ref('work', 'WO') as ref`))!.ref;
      const w = (await one(tx, `insert into app.work_orders (ref, kind, title, details, category, priority, status, node_id, raised_by,
          safety, safety_at, plan_requested_by, plan_requested_at, created_at)
        values ($1, $2, $3, $4, $5, $6, 'new', $7, $8, $9, case when $9 then now() - interval '2 days' end, $8, now() - interval '8 days', now() - interval '8 days') returning id`,
        [ref, safety ? 'incident' : 'maintenance', title, details, category, safety ? 'urgent' : 'normal', root, by.id, safety]))!;
      await tx.query(`insert into app.work_updates (work_order_id, person_id, kind, body, to_status, at) values ($1, $2, 'created', $3, 'new', now() - interval '8 days')`,
        [w.id, by.id, safety ? 'Raised as a safety matter through the list' : 'Asked for through the list; waiting for the next review']);
    }
  }

  // ---------- the list: started six days ago the first time, then rolled on at each review ----------
  let cycle = await plan.activeCycle(tx);
  if (!cycle || cycle.ends_on < day) {
    const startsOn = cycle ? day : addDays(day, -6);
    const steer = (await plan.holders(tx, ['plan.steer']))[0] ?? { id: lead.id, name: lead.full_name };
    const carried = cycle ? (await plan.items(tx, cycle.id, day)).filter(i => !i.finished) : [];
    const queue = await plan.queue(tx, cycle?.id ?? null, day);
    const others = await many(tx, `select w.id as "workOrderId", w.title, w.status, w.kind from app.work_orders w where w.status in ('open', 'in_progress')
      and w.kind in ('maintenance', 'incident', 'project') order by w.priority = 'high' desc, w.created_at limit 12`);
    const seen = new Set<string>();
    const entries: plan.ListEntry[] = [];
    const put = (id: string, commitment: string, due: number | null) => {
      if (seen.has(id) || entries.length >= 9) return;
      seen.add(id); entries.push({ workOrderId: id, commitment, dueOn: due === null ? null : addDays(startsOn, due) });
    };
    // What the site manager commits to by the review, in the words a committee would use.
    const promise = (j: { title: string; status?: string; kind?: string; requestedBy?: string | null }, n: number) =>
      j.requestedBy ? 'Quotes from two vendors, for the committee to choose'
        : j.kind === 'project' ? ['Vendor chosen and the start date fixed', 'Work started, with weekly photos', 'Half done; handover date agreed'][n % 3]
        : j.status === 'in_progress' ? ['Finished, with photos, for the area owner to check', 'Done and the vendor’s report filed'][n % 2]
        : ['Started this week and finished by the date', 'Vendor visit booked and the fix done', 'Fixed, with before and after photos'][n % 3];
    for (const c of carried) put(c.workOrderId, c.commitment, 7);
    for (const [n, q] of queue.filter(q => !q.safety).entries()) put(q.workOrderId, promise(q, n), 10);
    for (const [n, o] of others.entries()) put(o.workOrderId, promise(o, n), 12);
    if (entries.length) {
      const started = await plan.startCycle(tx, steer.id, { startsOn, days: plan.DEFAULT_DAYS, entries });
      await tx.query(`update app.plan_cycles set created_at = $2::date + time '20:45' where id = $1`, [started.id, startsOn]);
      await tx.query(`update app.plan_items set added_at = $2::date + time '20:45' where cycle_id = $1`, [started.id, startsOn]);
      await writeAudit(tx, actorFor(steer.id, steer.name), meta, 'plan.started', 'plan_cycle', started.id,
        `List ${started.number} agreed: ${started.items} jobs, ${started.startsOn} to ${started.endsOn}`);
      // Two changes between reviews, each with its reason, the first time.
      if (started.number === 1) {
        const live = await plan.items(tx, started.id, day);
        const plain = live.filter(i => !i.safety);
        if (plain.length >= 3) {
          await plan.changeList(tx, steer.id, { kind: 'moved', workOrderId: plain[plain.length - 1].workOrderId, toPosition: plain[0].position,
            reason: 'Residents raised it at the open house; the vendor can come this week' });
          await plan.changeList(tx, steer.id, { kind: 'removed', workOrderId: plain[1].workOrderId, reason: 'Waiting for the insurer’s surveyor; back at the next review' });
        }
      }
      cycle = await plan.activeCycle(tx);
    }
  }

  // ---------- the list follows re-raised demo jobs ----------
  // The campus raises its demo jobs again when their clocks run out and withdraws the stale copy
  // (campus.ts); the list moves to the new copy, so it never shows a withdrawn job.
  if (cycle) {
    const stale = await many(tx, `select i.id, w.title from app.plan_items i join app.work_orders w on w.tenant_id = i.tenant_id and w.id = i.work_order_id
      where i.cycle_id = $1 and w.status = 'cancelled'`, [cycle.id]);
    for (const x of stale) {
      const fresh = await one(tx, `select w.id from app.work_orders w where w.title = $1 and w.status not in ('closed', 'cancelled')
        and not exists (select 1 from app.plan_items i where i.cycle_id = $2 and i.work_order_id = w.id) order by w.created_at desc limit 1`, [x.title, cycle.id]);
      if (fresh) await tx.query(`update app.plan_items set work_order_id = $2 where id = $1`, [x.id, fresh.id]);
    }
  }

  // ---------- the last week of daily updates, with who read them ----------
  if (manager) {
    const readers = committee.slice(0, READERS);
    for (let back = 6; back >= 1; back--) {
      const d = addDays(day, -back);
      if (await one(tx, `select 1 from app.daily_updates where day = $1`, [d])) continue;
      const summary = await plan.dailyDraft(tx, d);
      const u = (await one(tx, `insert into app.daily_updates (day, note, summary, posted_by, posted_at)
        values ($1, $2, $3, $4, ($1::date + time '19:05' + ($5 * interval '7 minutes')) at time zone (select timezone from app.tenants)) returning id`,
        [d, NOTES[(Date.parse(d) / 86_400_000) % NOTES.length], JSON.stringify(summary), manager.id, back]))!;
      for (const [i, r] of readers.entries()) {
        if (back === 1 && i > 0) continue;
        await tx.query(`insert into app.daily_update_reads (update_id, person_id, read_at)
          values ($1, $2, ($3::date + time '20:10' + ($4 * interval '41 minutes')) at time zone (select timezone from app.tenants)) on conflict do nothing`, [u.id, r.id, d, i]);
      }
    }
  }
  const n = await one(tx, `select (select count(*) from app.plan_items i join app.plan_cycles c on c.id = i.cycle_id and c.status = 'active' where i.removed_at is null)::int as items,
    (select count(*) from app.daily_updates)::int as updates`);
  console.log(`${slug}: areas with owners, a list of ${n?.items ?? 0} jobs, ${n?.updates ?? 0} daily updates`);
}
