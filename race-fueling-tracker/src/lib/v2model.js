// Maps the app's data object (athletes, diary, plans …) to rows of the schema-v2 tables and back.
//
// Ownership follows the schema: the coach writes athlete profiles, targets (day plans, race plan,
// hydration target) and the food library; the athlete writes their food log, hydration log and race
// actuals. Weight is written by both. A race plan mixes both kinds of data, so it is split in two:
// the plan row holds targets, the actuals row holds what the athlete ticked off or added.
import { isUUID } from './ids.js';
import { isValidISODate } from './dates.js';

export const TABLES = ['athletes', 'foods', 'day_plans', 'race_plans', 'race_actuals', 'log_entries', 'hydration', 'sweat_tests', 'weights'];
export const WRITABLE = {
  coach: ['athletes', 'foods', 'day_plans', 'race_plans', 'weights'],
  athlete: ['race_actuals', 'log_entries', 'hydration', 'sweat_tests', 'weights'],
};
/** Admins have every coach power, so for syncing they are coaches. The platform owner ('viewer') only reads. */
export const writableTables = (role) => (role === 'viewer' ? [] : WRITABLE[role === 'athlete' ? 'athlete' : 'coach']);
const COLS = {
  athletes: ['id', 'squad_id', 'data', 'deleted'], foods: ['id', 'squad_id', 'data', 'deleted'],
  day_plans: ['athlete_id', 'day', 'data', 'deleted'], race_plans: ['athlete_id', 'data', 'deleted'],
  race_actuals: ['athlete_id', 'data', 'deleted'], log_entries: ['id', 'athlete_id', 'day', 'data', 'deleted'],
  hydration: ['athlete_id', 'day', 'data', 'deleted'], sweat_tests: ['id', 'athlete_id', 'data', 'deleted'], weights: ['athlete_id', 'day', 'kg'],
};
const KEY = {
  athletes: (r) => r.id, foods: (r) => r.id, log_entries: (r) => r.id, sweat_tests: (r) => r.id,
  race_plans: (r) => r.athlete_id, race_actuals: (r) => r.athlete_id,
  day_plans: (r) => `${r.athlete_id}|${r.day}`, hydration: (r) => `${r.athlete_id}|${r.day}`, weights: (r) => `${r.athlete_id}|${r.day}`,
};
export const rowKey = (table, row) => KEY[table](row);

// Fields of a planned fueling event that the athlete owns (what actually happened).
const EVENT_ACTUAL = { status: 'planned', replacement: '', replacementCarbs: '', note: '' };

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const without = (o, ...keys) => { const c = { ...o }; for (const k of keys) delete c[k]; return c; };
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** Order-insensitive JSON (Postgres jsonb reorders object keys). */
export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

export function canon(table, row) {
  const out = {};
  for (const c of COLS[table]) out[c] = clone(row[c]);
  return out;
}
export const sameRow = (table, a, b) => stable(canon(table, a)) === stable(canon(table, b));

const emptyRows = () => Object.fromEntries(TABLES.map((t) => [t, {}]));

/**
 * App data -> rows. `ctx.rows` is the latest known remote rows, needed to tell the athlete's
 * own extra race events apart from planned ones. Records that cannot be stored (no real UUID,
 * bad date, weight out of range) are listed in `invalid` and kept out of `rows`.
 */
export function splitData(data, ctx) {
  const rows = emptyRows();
  const invalid = [];
  const put = (table, row, label) => { rows[table][rowKey(table, row)] = row; return label; };
  const bad = (what) => invalid.push(what);
  const athleteIds = new Set();

  for (const a of data.athletes ?? []) {
    if (!isUUID(a.id)) { bad(`athlete "${a.name}"`); continue; }
    athleteIds.add(a.id);
    put('athletes', { id: a.id, squad_id: ctx.squadId, data: without(a, 'id', 'weightKg', 'weightHistory'), deleted: false });
    const byDay = new Map();
    for (const h of a.weightHistory ?? []) {
      if (!isValidISODate(h.date)) { bad(`weight of "${a.name}"`); continue; }
      if (h.kg !== null && !(Number(h.kg) >= 25 && Number(h.kg) <= 250)) { bad(`weight ${h.kg} of "${a.name}"`); continue; }
      byDay.set(h.date, h.kg === null ? null : Number(h.kg));
    }
    for (const [day, kg] of byDay) put('weights', { athlete_id: a.id, day, kg });
  }
  for (const f of data.foods ?? []) {
    if (!isUUID(f.id)) { bad(`food "${f.name}"`); continue; }
    put('foods', { id: f.id, squad_id: ctx.squadId, data: without(f, 'id'), deleted: false });
  }
  for (const [aid, days] of Object.entries(data.dayPlans ?? {})) {
    if (!athleteIds.has(aid)) continue;
    for (const [day, plan] of Object.entries(days)) put('day_plans', { athlete_id: aid, day, data: plan, deleted: false });
  }
  for (const [aid, plan] of Object.entries(data.racePlans ?? {})) {
    if (!athleteIds.has(aid)) continue;
    const actualsRow = ctx.rows?.race_actuals?.[aid];
    const planRow = ctx.rows?.race_plans?.[aid];
    const extraIds = new Set((actualsRow?.data?.extraEvents ?? []).map((e) => e.id));
    const plannedIds = new Set((planRow?.data?.events ?? []).map((e) => e.id));
    const events = plan.events ?? [];
    // What the coach owns: the plan with every actual field reset, and without the athlete's own extra events.
    const planned = events.filter((e) => !extraIds.has(e.id)).map((e) => ({ ...e, ...EVENT_ACTUAL }));
    put('race_plans', {
      athlete_id: aid,
      data: { ...without(plan, 'events', 'preRaceMealDone'), events: planned, preRaceMealDone: false, hydrationTarget: data.hydrationTargets?.[aid] ?? null },
      deleted: false,
    });
    // What the athlete owns.
    const eventActuals = {};
    for (const e of events) {
      const act = Object.fromEntries(Object.keys(EVENT_ACTUAL).map((k) => [k, e[k] ?? EVENT_ACTUAL[k]]));
      if (stable(act) !== stable(EVENT_ACTUAL)) eventActuals[e.id] = act;
    }
    const extraEvents = planRow ? events.filter((e) => !plannedIds.has(e.id) || extraIds.has(e.id)) : [];
    const actuals = { preRaceMealDone: !!plan.preRaceMealDone, eventActuals, extraEvents };
    const nothingYet = !actuals.preRaceMealDone && !extraEvents.length && !Object.keys(eventActuals).length;
    if (actualsRow || !nothingYet) put('race_actuals', { athlete_id: aid, data: actuals, deleted: false }); // no empty rows
  }
  for (const e of data.diary ?? []) {
    if (!isUUID(e.id) || !athleteIds.has(e.athleteId) || !isValidISODate(e.date)) { bad(`diary entry "${e.foodName}"`); continue; }
    put('log_entries', { id: e.id, athlete_id: e.athleteId, day: e.date, data: without(e, 'id', 'athleteId', 'date'), deleted: false });
  }
  for (const t of data.sweatTests ?? []) {
    if (!isUUID(t.id) || !athleteIds.has(t.athleteId)) { bad('sweat test'); continue; }
    put('sweat_tests', { id: t.id, athlete_id: t.athleteId, data: without(t, 'id', 'athleteId'), deleted: false });
  }
  const hyd = new Map();
  for (const h of data.hydration ?? []) {
    if (!athleteIds.has(h.athleteId) || !isValidISODate(h.date)) { bad('hydration entry'); continue; }
    const k = `${h.athleteId}|${h.date}`;
    if (!hyd.has(k)) hyd.set(k, { athlete_id: h.athleteId, day: h.date, data: { entries: [] }, deleted: false });
    hyd.get(k).data.entries.push(without(h, 'athleteId', 'date'));
  }
  for (const row of hyd.values()) put('hydration', row);

  for (const t of TABLES) for (const [k, r] of Object.entries(rows[t])) rows[t][k] = canon(t, r);
  return { rows, invalid };
}

/** Rows -> app data (without `preferences`). Soft-deleted rows are left out. */
export function assembleData(rows) {
  const live = (t) => Object.values(rows[t] ?? {}).filter((r) => !r.deleted);
  const weights = new Map();
  for (const w of Object.values(rows.weights ?? {})) {
    if (!weights.has(w.athlete_id)) weights.set(w.athlete_id, []);
    weights.get(w.athlete_id).push({ date: w.day, kg: w.kg === null ? null : Number(w.kg) });
  }
  const athletes = live('athletes').map((r) => {
    const hist = (weights.get(r.id) ?? []).sort((a, b) => (a.date < b.date ? -1 : 1));
    const last = [...hist].reverse().find((h) => h.kg !== null);
    return { ...r.data, id: r.id, weightKg: last ? last.kg : '', weightHistory: hist };
  });
  const dayPlans = {};
  for (const r of live('day_plans')) (dayPlans[r.athlete_id] ??= {})[r.day] = r.data;
  const racePlans = {};
  const hydrationTargets = {};
  for (const r of live('race_plans')) {
    const act = rows.race_actuals?.[r.athlete_id];
    const a = act && !act.deleted ? act.data : {};
    const events = (r.data.events ?? []).map((e) => ({ ...e, ...(a.eventActuals?.[e.id] ?? {}) }));
    racePlans[r.athlete_id] = { ...without(r.data, 'hydrationTarget'), events: [...events, ...(a.extraEvents ?? [])], preRaceMealDone: !!a.preRaceMealDone };
    if (r.data.hydrationTarget) hydrationTargets[r.athlete_id] = r.data.hydrationTarget;
  }
  return {
    athletes,
    foods: live('foods').map((r) => ({ ...r.data, id: r.id })),
    diary: live('log_entries').map((r) => ({ ...r.data, id: r.id, athleteId: r.athlete_id, date: r.day })),
    hydration: live('hydration').flatMap((r) => (r.data.entries ?? []).map((e) => ({ ...e, athleteId: r.athlete_id, date: r.day }))),
    sweatTests: live('sweat_tests').map((r) => ({ ...r.data, id: r.id, athleteId: r.athlete_id })),
    dayPlans, racePlans, hydrationTargets,
  };
}
