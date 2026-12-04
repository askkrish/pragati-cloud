// Who is on shift now. The standing roster is each person's shift on their membership; a roster change
// for a day gives a different or extra shift, or the day off. A shift past midnight belongs to the day
// it started (its roster day).
import { onShift } from '../actor.ts';
import { many, one, type Tx } from '../db.ts';

export type ShiftDef = { id: string; name: string; starts: string; ends: string; grace: number };
export type RosterChange = { day: string; shift: ShiftDef | null };
export type Clock = { localMin: number; today: string; yesterday: string };

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// The roster day of a shift's run that covers (or is about to cover) this moment.
export function rosterDayOf(s: ShiftDef, c: Clock): string {
  const start = toMin(s.starts), end = toMin(s.ends);
  return end < start && c.localMin <= end + s.grace ? c.yesterday : c.today;
}

// The shift a person is working now, if any.
export function shiftNow(standing: ShiftDef | null, changes: RosterChange[], c: Clock): { shift: ShiftDef; day: string } | null {
  for (const ch of changes) {
    if (ch.shift && onShift(c.localMin, ch.shift.starts, ch.shift.ends, ch.shift.grace) && rosterDayOf(ch.shift, c) === ch.day)
      return { shift: ch.shift, day: ch.day };
  }
  if (standing && onShift(c.localMin, standing.starts, standing.ends, standing.grace)) {
    const day = rosterDayOf(standing, c);
    if (!changes.some(ch => ch.day === day)) return { shift: standing, day };
  }
  return null;
}

// The site's clock: minutes after midnight, today and yesterday, in the site's own time zone.
export async function siteClock(tx: Tx): Promise<Clock & { tz: string; now: Date }> {
  const r = (await one(tx, `select t.timezone as tz, (now() at time zone t.timezone)::date::text as today,
      ((now() at time zone t.timezone)::date - 1)::text as yesterday,
      extract(hour from now() at time zone t.timezone)::int * 60 + extract(minute from now() at time zone t.timezone)::int as local_min
    from app.tenants t`))!;
  return { tz: r.tz, today: r.today, yesterday: r.yesterday, localMin: r.local_min, now: new Date() };
}

export const SHIFT_COLS = (s = 's') => `${s}.id, ${s}.name, to_char(${s}.starts_at, 'HH24:MI') as starts, to_char(${s}.ends_at, 'HH24:MI') as ends, ${s}.grace_minutes as grace`;

// Roster changes for these people on these days.
export async function rosterChanges(tx: Tx, personIds: string[], days: string[]): Promise<Map<string, RosterChange[]>> {
  const rows = await many(tx, `select r.person_id, r.day::text as day, r.shift_id, ${SHIFT_COLS()}
    from app.roster_entries r left join app.shifts s on s.tenant_id = r.tenant_id and s.id = r.shift_id
    where r.person_id = any ($1) and r.day = any ($2::date[])`, [personIds, days]);
  const out = new Map<string, RosterChange[]>();
  for (const r of rows) out.set(r.person_id, [...(out.get(r.person_id) ?? []),
    { day: r.day, shift: r.shift_id ? { id: r.shift_id, name: r.name, starts: r.starts, ends: r.ends, grace: r.grace } : null }]);
  return out;
}

// Which team a role belongs to, for shift handovers.
export const teamOf = (roleKeys: string[]) => roleKeys.includes('guard') ? 'security' : roleKeys.includes('housekeeping') ? 'housekeeping'
  : roleKeys.includes('technician') ? 'technical' : 'general';
