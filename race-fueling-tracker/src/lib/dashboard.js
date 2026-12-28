// Pure helpers for the dashboard: macro split, rings and the plain-language insight.
import { dayTarget, entriesFor, hydrationFor, sumEntries, progress, phaseLabel } from './calc.js';
import { daysBetween, isValidISODate } from './dates.js';

const KCAL_PER_G = { carbs: 4, protein: 4, fat: 9 };

/** Share of energy from carbs / protein / fat (whole %, adds to 100). Null when nothing is logged. */
export function macroSplit(totals) {
  const e = {
    carbs: (Number(totals?.carbs) || 0) * KCAL_PER_G.carbs,
    protein: (Number(totals?.protein) || 0) * KCAL_PER_G.protein,
    fat: (Number(totals?.fat) || 0) * KCAL_PER_G.fat,
  };
  const sum = e.carbs + e.protein + e.fat;
  if (!(sum > 0)) return null;
  const carbs = Math.round((e.carbs / sum) * 100);
  const protein = Math.round((e.protein / sum) * 100);
  return { carbs, protein, fat: 100 - carbs - protein };
}

/** Clamp a percentage for drawing a ring (0–100). Null stays null. */
export const ringPct = (pct) => (pct == null || !Number.isFinite(pct) ? null : Math.max(0, Math.min(100, pct)));

/** Fluid (ml) logged in the hydration log for a day, and progress against the user's own target. */
export function fluidToday(data, athleteId, date) {
  const logs = hydrationFor(data, athleteId, date);
  const ml = logs.reduce((a, h) => a + (Number(h.waterMl) || 0) + (Number(h.sportsDrinkMl) || 0), 0);
  const target = Number(data.hydrationTargets?.[athleteId]?.fluidMl);
  return { ml, ...progress(target > 0 ? target : null, ml) };
}

/** Race countdown ring: fills over the final `window` days. Null when there is no future race date. */
export function countdown(raceDate, today, window = 14) {
  if (!isValidISODate(raceDate)) return null;
  const days = daysBetween(today, raceDate);
  if (days < 0) return { days, pct: 100 };
  return { days, pct: Math.round((1 - Math.min(days, window) / window) * 100) || 0 };
}

/** Everything the dashboard shows for one athlete on one day. */
export function dayOverview(data, athlete, date) {
  const t = dayTarget(data, athlete, date);
  const totals = sumEntries(entriesFor(data, athlete.id, date));
  return {
    t,
    totals,
    carbs: progress(t.targetG, totals.carbs),
    fluid: fluidToday(data, athlete.id, date),
    split: macroSplit(totals),
    race: countdown(athlete.raceDate, date),
    entryCount: entriesFor(data, athlete.id, date).length,
  };
}

/**
 * Short, factual headline + text. Only states what the data shows; no medical claims
 * and never asks to make up missed intake in one go.
 */
export function insight(overview, date) {
  const { t, carbs, race, entryCount } = overview;
  const phase = phaseLabel(t.phase);
  const when = race == null ? '' : race.days === 0 ? ' It is race day.' : race.days === 1 ? ' The race is tomorrow.' : race.days > 1 ? ` ${race.days} days to the race.` : '';
  if (carbs.target == null) {
    return { emoji: '⚖️', title: 'Add a body weight', text: `Phase: ${phase}.${when} Add a valid body weight in Athletes to calculate a daily carb target.` };
  }
  if (entryCount === 0) {
    return { emoji: '📝', title: 'Nothing logged yet', text: `Phase: ${phase}.${when} Today's carb target is ${Math.round(carbs.target)} g. Log meals in the Food Diary to see progress.` };
  }
  const left = Math.round(carbs.remaining);
  if (carbs.pct > 110) {
    return { emoji: '📈', title: 'Above the carb target', text: `Phase: ${phase}.${when} Logged ${Math.round(carbs.consumed)} g, about ${-left} g above the ${Math.round(carbs.target)} g target. Check the target with your coach if this is intended.` };
  }
  if (carbs.pct >= 90) {
    return { emoji: '✅', title: 'On target', text: `Phase: ${phase}.${when} Logged ${Math.round(carbs.consumed)} g of ${Math.round(carbs.target)} g carbs (${carbs.pct}%).` };
  }
  return { emoji: '🍚', title: `${left} g of carbs to go`, text: `Phase: ${phase}.${when} Logged ${Math.round(carbs.consumed)} g of ${Math.round(carbs.target)} g (${carbs.pct}%). Spread the rest across your remaining meals; there is no need to catch up all at once.` };
}
