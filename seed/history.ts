// How far back the campus's made-up history goes: at least 60 days, from the first of a month, so the
// scorecards and the client's monthly report have two whole months behind the current one. Each
// generator fills the days before its earliest record once, then tops up from its latest.
import { addDays } from '../server/src/services/schedule.ts';

export const HISTORY_DAYS = 60;
export const historyStart = (today: string) => addDays(today, -HISTORY_DAYS).slice(0, 8) + '01';

// The older half of the history is a little weaker than the recent month, as on a site settling in.
export const EARLY = { response: 0.88, fix: 0.85, checks: { missed: 0.03, skipped: 0.04, blocked: 0.04, late: 0.04 }, absent: 0.025 } as const;
export const RECENT = { response: 0.95, fix: 0.95, checks: { missed: 0.01, skipped: 0.02, blocked: 0.02, late: 0.015 }, absent: 0.01 } as const;

// A number in [0, 1) fixed by the text: the same person and day always roll the same, so a re-run of
// the seed does not change who was absent.
export function steady(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}
