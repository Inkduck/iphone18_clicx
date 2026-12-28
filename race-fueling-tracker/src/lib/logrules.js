// Who may write which logs. In account mode the athlete owns the food diary, hydration log, sweat tests and race
// actuals; coaches and admins can read them but the database refuses their writes. The app must say so instead of
// keeping an entry on screen that the next sync would silently drop.
import { stable } from './v2model.js';

export const STAFF_LOG_NOTE = 'Food, hydration and sweat-test logs are written by the athlete, from their own login. Coaches and admins can view them here but cannot add or change them. Invite the athlete (Account > Invite athletes) so they can log.';

/** Admins and coaches of a squad (account mode). Legacy team-code mode has no role, so nothing changes there. */
export const isStaffRole = (role) => role === 'admin' || role === 'coach';

const ACTUAL_DEFAULT = { status: 'planned', replacement: '', replacementCarbs: '', note: '' };

/** The part of the data that only the athlete may write. */
export function athleteOwnedSlice(data) {
  const race = {};
  for (const [aid, plan] of Object.entries(data.racePlans ?? {})) {
    const events = {};
    for (const e of plan.events ?? []) {
      const act = Object.fromEntries(Object.keys(ACTUAL_DEFAULT).map((k) => [k, e[k] ?? ACTUAL_DEFAULT[k]]));
      if (stable(act) !== stable(ACTUAL_DEFAULT)) events[e.id] = act;
    }
    if (plan.preRaceMealDone || Object.keys(events).length) race[aid] = { preRaceMealDone: !!plan.preRaceMealDone, events };
  }
  return { diary: data.diary ?? [], hydration: data.hydration ?? [], sweatTests: data.sweatTests ?? [], race };
}

/** True when `next` differs from `prev` in something only the athlete may write. */
export const changesAthleteLogs = (prev, next) => stable(athleteOwnedSlice(prev)) !== stable(athleteOwnedSlice(next));
