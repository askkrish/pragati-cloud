import { many, one, type Tx } from './db.ts';
import { fail, forbidden } from './errors.ts';

export type NodeRef = { id: string; ancestor_ids: string[] };
export type Grant = { roleKey: string; roleName: string; perms: Set<string>; scope: string | null; scopeName: string | null;
  home?: string; contractId?: string | null; shiftName?: string | null };
// Why some of the person's roles are not working right now: outside their shift, or their
// operator's contract for this site is no longer live.
export type Duty = { offDuty: boolean; nextShift: { name: string; startsAt: string } | null; contractEnded: boolean };

// The homes a role can open to, and which wins when a person holds several roles: the work that
// runs the site comes before what they look after for themselves.
export const HOMES = ['site', 'inbox', 'team', 'jobs', 'gate', 'rounds', 'money', 'decisions', 'premises', 'my_home'] as const;
export type Home = typeof HOMES[number] | 'off_duty';

// The signed-in person and what each of their roles allows, and where. A role given for a block
// applies to that block and everything inside it; a role with no location applies community-wide.
export class Actor {
  constructor(
    public userId: string,
    public personId: string,
    public name: string,
    public phone: string,
    public grants: Grant[],
    public duty: Duty = { offDuty: false, nextShift: null, contractEnded: false },
  ) {}

  private covers(g: Grant, node?: NodeRef | null) {
    if (g.scope === null) return true;
    if (!node) return false;
    return node.id === g.scope || node.ancestor_ids.includes(g.scope);
  }
  can(perm: string, node?: NodeRef | null) {
    return this.grants.some(g => g.perms.has(perm) && this.covers(g, node));
  }
  canAnywhere(perm: string) {
    return this.grants.some(g => g.perms.has(perm));
  }
  require(perm: string, node?: NodeRef | null) {
    if (!this.can(perm, node)) forbidden();
  }
  // null = everywhere; otherwise the list of locations (and their subtrees) the permission covers.
  scopes(perm: string): string[] | null {
    const gs = this.grants.filter(g => g.perms.has(perm));
    if (!gs.length) forbidden();
    if (gs.some(g => g.scope === null)) return null;
    return [...new Set(gs.map(g => g.scope as string))];
  }
  permissions() {
    return [...new Set(this.grants.flatMap(g => [...g.perms]))].sort();
  }
  // What the person may do across the whole community, not just in one block or wing.
  wholeCommunity() {
    return [...new Set(this.grants.filter(g => g.scope === null).flatMap(g => [...g.perms]))].sort();
  }
  // The screen the person opens to. A role set to 'auto' (a community's own role) is placed by what it allows.
  home(hasHomes: { homes: boolean; premises: boolean }): Home {
    const homes = new Set(this.grants.map(g => !g.home || g.home === 'auto' ? autoHome(g.perms) : g.home));
    if (hasHomes.premises) homes.add('premises');
    if (hasHomes.homes) homes.add('my_home');
    const best = HOMES.find(h => homes.has(h));
    if (best) return best;
    return this.duty.offDuty ? 'off_duty' : 'my_home';
  }
}

function autoHome(perms: Set<string>): Home {
  if (perms.has('operations.manage')) return 'site';
  if (perms.has('finance.manage')) return 'money';
  if (perms.has('approvals.view')) return 'decisions';
  if (perms.has('operations.update')) return 'jobs';
  return 'my_home';
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
// Whether a local time (minutes after midnight) falls within a shift and its grace period either side.
// A shift may run past midnight (ends earlier than it starts).
export function onShift(localMin: number, startsAt: string, endsAt: string, graceMinutes: number) {
  const start = toMin(startsAt), end = toMin(endsAt);
  const length = (end - start + 1440) % 1440 + 2 * graceMinutes;
  if (length >= 1440) return true;
  const from = (start - graceMinutes + 1440) % 1440, to = (end + graceMinutes) % 1440;
  return from <= to ? localMin >= from && localMin <= to : localMin >= from || localMin <= to;
}

export async function loadActor(tx: Tx, userId: string, phone: string): Promise<Actor | null> {
  const person = await one(tx,
    `select id, full_name from app.people where user_id = $1 and archived_at is null order by created_at limit 1`, [userId]);
  if (!person) return null;
  // Roles given under an operator's contract work only while the contract is live; roles given for
  // a shift work only during that shift. The day and time are the site's own.
  const rows = await many(tx,
    `select r.key, r.name, r.permissions, r.home, m.scope_node_id, n.name as scope_name, m.contract_id,
            m.contract_id is null or coalesce(app.contract_live(c.status, c.starts_on, c.ends_on, (now() at time zone t.timezone)::date), false)
              as contract_live,
            s.id as shift_id, s.name as shift_name, to_char(s.starts_at, 'HH24:MI') as shift_starts, to_char(s.ends_at, 'HH24:MI') as shift_ends,
            s.grace_minutes, extract(hour from now() at time zone t.timezone)::int * 60
              + extract(minute from now() at time zone t.timezone)::int as local_min,
            (now() at time zone t.timezone)::date::text as today, ((now() at time zone t.timezone)::date - 1)::text as yesterday
       from app.memberships m
       join app.roles r on r.tenant_id = m.tenant_id and r.id = m.role_id and r.archived_at is null
       join app.tenants t on t.id = m.tenant_id
       left join app.property_nodes n on n.tenant_id = m.tenant_id and n.id = m.scope_node_id
       left join app.service_contracts c on c.id = m.contract_id
       left join app.shifts s on s.tenant_id = m.tenant_id and s.id = m.shift_id
      where m.person_id = $1 and m.status = 'active'`, [person.id]);
  if (!rows.length) return null;
  // Roster changes (leave, a swapped or extra shift) for today and last night.
  const { rosterChanges, shiftNow } = await import('./services/roster.ts');
  const changes = (await rosterChanges(tx, [person.id], [rows[0].today, rows[0].yesterday])).get(person.id) ?? [];
  const clock = { localMin: rows[0].local_min, today: rows[0].today, yesterday: rows[0].yesterday };
  const duty: Duty = { offDuty: false, nextShift: null, contractEnded: false };
  const grants: Grant[] = [];
  let next: { name: string; startsAt: string; wait: number } | null = null;
  for (const r of rows) {
    if (!r.contract_live) { duty.contractEnded = true; continue; }
    const standing = r.shift_id ? { id: r.shift_id, name: r.shift_name, starts: r.shift_starts, ends: r.shift_ends, grace: r.grace_minutes } : null;
    if (standing && !shiftNow(standing, changes, clock)) {
      duty.offDuty = true;
      // The next start of this shift, from now.
      const wait = (toMin(r.shift_starts) - r.grace_minutes - r.local_min + 1440) % 1440;
      if (!next || wait < next.wait) next = { name: r.shift_name, startsAt: r.shift_starts, wait };
      continue;
    }
    grants.push({ roleKey: r.key, roleName: r.name, perms: new Set<string>(r.permissions), scope: r.scope_node_id,
      scopeName: r.scope_name, home: r.home, contractId: r.contract_id, shiftName: r.shift_name });
  }
  if (next) duty.nextShift = { name: next.name, startsAt: next.startsAt };
  // Someone with another role still working is not off duty; their home comes from that role.
  if (grants.length) duty.offDuty = false;
  return new Actor(userId, person.id, person.full_name, phone, grants, duty);
}

export async function getNode(tx: Tx, id: string | null | undefined) {
  const node = id
    ? await one(tx, `select * from app.property_nodes where id = $1`, [id])
    : await one(tx, `select * from app.property_nodes where parent_id is null`);
  return node ?? fail(404, 'That location was not found.', 'not_found');
}

export async function rootNode(tx: Tx) {
  return getNode(tx, null);
}
