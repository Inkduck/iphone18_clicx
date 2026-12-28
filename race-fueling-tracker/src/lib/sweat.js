// Sweat test: field estimate of sweat rate from a bathroom scale (1 kg ≈ 1 L). Pure functions only.
//
// Stored record (one per test) is { id, athleteId, ...fields }. It maps to supabase/schema-v2.sql
// `rft_sweat_tests` as { id, athlete_id: athleteId, data: <everything else> } (see toRow / fromRow).
// Derived numbers (sweat rate, % body mass) are never stored; they are recomputed from the inputs.
import { uid } from './ids.js';
import { isValidISODate } from './dates.js';
import { isValidWeight } from './calc.js';

export const SPORTS = ['Run', 'Bike', 'Swim', 'Other'];
export const CONDITIONS = ['Hot', 'Humid', 'Mild', 'Cool', 'Indoor'];
export const SALT_SIGNS = [
  { key: 'stains', label: 'White salt stains on kit or cap' },
  { key: 'taste', label: 'Sweat stings eyes or tastes very salty' },
  { key: 'cramps', label: 'Cramps on hot days' },
  { key: 'craving', label: 'Strong salt craving after training' },
];
/** Loss above this share of body mass is flagged. A common reference point, not a personal limit. */
export const LOSS_FLAG_PCT = 2;

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const numOrBlank = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? '' : Number(v));
const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Sweat rate L/h = (before − after + fluid − urine) / hours, with 1 kg ≈ 1 L.
 * Returns { valid:false, reason } for unusable input, otherwise the derived figures.
 */
export function calcSweatTest(t) {
  const before = Number(t.weightBeforeKg);
  const after = Number(t.weightAfterKg);
  const fluidL = (numOrBlank(t.fluidMl) || 0) / 1000;
  const urineL = (numOrBlank(t.urineMl) || 0) / 1000;
  const hours = Number(t.durationMin) / 60;
  if (!isValidWeight(t.weightBeforeKg) || !isValidWeight(t.weightAfterKg)) return { valid: false, reason: 'weight' };
  if (!(hours > 0)) return { valid: false, reason: 'duration' };
  if (fluidL < 0 || urineL < 0) return { valid: false, reason: 'volume' };
  const lossKg = before - after; // negative = gained weight
  const rawSweatL = lossKg + fluidL - urineL;
  const sweatL = Math.max(0, rawSweatL);
  return {
    valid: true,
    lossKg,
    gained: lossKg < 0,
    pctLost: (lossKg / before) * 100,
    sweatL,
    // Negative total (urine more than everything else) means the inputs are inconsistent.
    inconsistent: rawSweatL < 0,
    hours,
    ratePerHour: sweatL / hours,
  };
}

/**
 * Suggested fluid range per hour for an effort of `hours` (default: the test's own duration).
 * high = sweat rate (never above it: drinking more than you sweat means gaining weight);
 * low  = the rate that would keep the loss within LOSS_FLAG_PCT of body mass over `hours`.
 * A starting point to rehearse in training, not a prescription.
 */
export function fluidRange(t, hours) {
  const c = calcSweatTest(t);
  if (!c.valid) return null;
  const h = hours > 0 ? hours : c.hours;
  const high = c.ratePerHour;
  const low = Math.max(0, high - (LOSS_FLAG_PCT / 100) * Number(t.weightBeforeKg) / h);
  return { low, high, hours: h, ratePerHour: c.ratePerHour };
}

/** Clamp a chosen L/h to [0, sweat rate]. */
export function clampFluidPerHour(lPerHour, range) {
  const v = Number(lPerHour);
  if (!range || !Number.isFinite(v)) return 0;
  return r(Math.min(Math.max(v, 0), range.high), 2);
}

/** Rough salty-sweater estimate from self-reported signs. Never a measurement. */
export function saltEstimate(signs = []) {
  const n = SALT_SIGNS.filter((s) => signs.includes(s.key)).length;
  if (n >= 3) return { level: 'higher', note: 'Several signs: you may be at the higher end of sweat sodium. This is a rough estimate from signs only; try any electrolyte products in training first.' };
  if (n >= 1) return { level: 'some', note: 'Some signs: you may be a moderately salty sweater. This is a rough estimate from signs only, not a measurement.' };
  return { level: 'none', note: 'No signs ticked. This is a rough estimate from signs only, not a measurement of your sweat sodium.' };
}

// ---- records ----

export function normSweatTest(t) {
  const known = new Set(SALT_SIGNS.map((s) => s.key));
  return {
    id: typeof t.id === 'string' && t.id ? t.id : uid(),
    athleteId: String(t.athleteId ?? ''),
    date: t.date,
    sport: typeof t.sport === 'string' && t.sport ? t.sport : 'Run',
    conditions: Array.isArray(t.conditions) ? [...new Set(t.conditions.filter((c) => typeof c === 'string' && c))] : [],
    tempC: numOrBlank(t.tempC),
    humidityPct: numOrBlank(t.humidityPct),
    weightBeforeKg: numOrBlank(t.weightBeforeKg),
    weightAfterKg: numOrBlank(t.weightAfterKg),
    fluidMl: numOrBlank(t.fluidMl) === '' ? 0 : numOrBlank(t.fluidMl),
    urineMl: numOrBlank(t.urineMl) === '' ? 0 : numOrBlank(t.urineMl),
    durationMin: numOrBlank(t.durationMin),
    saltSigns: Array.isArray(t.saltSigns) ? t.saltSigns.filter((k) => known.has(k)) : [],
    primary: !!t.primary,
    notes: typeof t.notes === 'string' ? t.notes : '',
  };
}

/** Keep only tests that belong to a known athlete, have a valid date and calculable numbers. */
export function normalizeSweatTests(list, athleteIds) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!isObj(raw) || !athleteIds.has(raw.athleteId) || !isValidISODate(raw.date)) continue;
    const t = normSweatTest(raw);
    if (seen.has(t.id) || !calcSweatTest(t).valid) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/** Supabase row <-> app record (rft_sweat_tests: id, athlete_id, data jsonb). */
export function toRow(t) {
  const { id, athleteId, ...data } = t;
  return { id, athlete_id: athleteId, data };
}
export function fromRow(row) {
  return normSweatTest({ ...row.data, id: row.id, athleteId: row.athlete_id });
}

export function sweatTestsFor(data, athleteId) {
  return (data.sweatTests ?? []).filter((t) => t.athleteId === athleteId)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.id < a.id ? -1 : 1));
}

/** The test applied for an athlete: the one marked primary, else the newest. */
export function primarySweatTest(data, athleteId) {
  const list = sweatTestsFor(data, athleteId);
  return list.find((t) => t.primary) ?? list[0] ?? null;
}

/** Average sweat rate per condition tag (a test tagged Hot + Humid counts in both). */
export function summarizeByCondition(tests) {
  const groups = new Map();
  for (const t of tests) {
    const c = calcSweatTest(t);
    if (!c.valid) continue;
    for (const cond of t.conditions.length ? t.conditions : ['Untagged']) {
      const g = groups.get(cond) ?? { condition: cond, count: 0, sum: 0 };
      g.count += 1;
      g.sum += c.ratePerHour;
      groups.set(cond, g);
    }
  }
  return [...groups.values()].map((g) => ({ condition: g.condition, count: g.count, avgRate: g.sum / g.count }))
    .sort((a, b) => b.avgRate - a.avgRate);
}

// ---- state transitions ----

export function addSweatTest(data, fields) {
  const t = normSweatTest({ ...fields, id: undefined });
  if (!calcSweatTest(t).valid) return data;
  const mine = (data.sweatTests ?? []).filter((x) => x.athleteId === t.athleteId);
  t.primary = mine.length === 0; // the first test becomes primary automatically
  return { ...data, sweatTests: [...(data.sweatTests ?? []), t] };
}

export function updateSweatTest(data, id, fields) {
  return {
    ...data,
    sweatTests: (data.sweatTests ?? []).map((x) => {
      if (x.id !== id) return x;
      const next = normSweatTest({ ...x, ...fields, id, athleteId: x.athleteId, primary: x.primary });
      return calcSweatTest(next).valid ? next : x;
    }),
  };
}

export function deleteSweatTest(data, id) {
  const gone = (data.sweatTests ?? []).find((x) => x.id === id);
  let rest = (data.sweatTests ?? []).filter((x) => x.id !== id);
  if (gone?.primary) {
    const next = rest.filter((x) => x.athleteId === gone.athleteId).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (next) rest = rest.map((x) => (x.id === next.id ? { ...x, primary: true } : x));
  }
  return { ...data, sweatTests: rest };
}

export function setPrimarySweatTest(data, id) {
  const target = (data.sweatTests ?? []).find((x) => x.id === id);
  if (!target) return data;
  return { ...data, sweatTests: data.sweatTests.map((x) => (x.athleteId === target.athleteId ? { ...x, primary: x.id === id } : x)) };
}

// ---- applying a result (always an explicit user action) ----

const fmtL = (v) => r(v, 2).toFixed(2).replace(/0$/, '').replace(/\.$/, '');

/** Hydration: writes only the free-text strategy note; fluid and sodium targets stay as the user set them. */
export function applyToHydration(data, athleteId, test) {
  const range = fluidRange(test);
  if (!range) return data;
  const prev = data.hydrationTargets?.[athleteId] ?? { fluidMl: '', sodiumMg: '', note: '' };
  const note = `Sweat test ${test.date}: ${fmtL(range.ratePerHour)} L/h sweat rate. Practise ${fmtL(range.low)}–${fmtL(range.high)} L/h during similar sessions.`;
  return { ...data, hydrationTargets: { ...(data.hydrationTargets ?? {}), [athleteId]: { ...prev, note } } };
}

/** Race Day: stores the chosen fluid L/h (never above the sweat rate) on the athlete's race plan. */
export function applyToRacePlan(data, athleteId, test, lPerHour) {
  const plan = data.racePlans?.[athleteId];
  const range = fluidRange(test);
  if (!plan || !range) return data;
  const sweatFluid = { testId: test.id, testDate: test.date, ratePerHour: r(range.ratePerHour, 2), lPerHour: clampFluidPerHour(lPerHour, range) };
  return { ...data, racePlans: { ...data.racePlans, [athleteId]: { ...plan, sweatFluid } } };
}

export function clearRacePlanSweat(data, athleteId) {
  const plan = data.racePlans?.[athleteId];
  if (!plan?.sweatFluid) return data;
  const { sweatFluid: _s, ...rest } = plan;
  return { ...data, racePlans: { ...data.racePlans, [athleteId]: rest } };
}
