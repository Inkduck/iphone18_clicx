// Per-row sync between the app's local data and the schema-v2 tables.
//
// Local-first: the UI reads/writes the local data (localStorage is the offline cache). A sync
// round pulls every visible row, works out which local rows differ from the last synced copy
// (`base`) — those are the queued writes — and upserts only those the user's role may write.
// Deleting a record writes a soft-delete row. If the same row changed on two devices, the
// device that has the unsent edit wins that row (other rows are unaffected).
import { SyncError } from './sync.js';
import { SCHEMA_VERSION } from './storage.js';
import { TABLES, writableTables, assembleData, canon, rowKey, sameRow, splitData } from './v2model.js';

export const V2_STATE_KEY = 'race-fueling-tracker-v2-sync';

export const emptyBase = () => Object.fromEntries(TABLES.map((t) => [t, {}]));

function tombstone(table, row) {
  return table === 'weights' ? { ...row, kg: null } : { ...row, deleted: true };
}
const isGone = (table, row) => (table === 'weights' ? row.kg === null : row.deleted === true);

/** Local rows that differ from `base` (new, edited, or removed since the last sync). */
export function dirtyRows(table, local, base) {
  const out = [];
  for (const [k, row] of Object.entries(local)) {
    if (!base[k] || !sameRow(table, row, base[k])) out.push(row);
  }
  for (const [k, row] of Object.entries(base)) {
    if (!local[k] && !isGone(table, row)) out.push(tombstone(table, canon(table, row)));
  }
  return out;
}

/** How many writes are waiting to be sent for this user. */
export function pendingCount(state, data) {
  if (!state) return 0;
  const { rows } = splitData(data, { squadId: state.squadId, rows: state.base });
  return writableTables(state.role).reduce((n, t) => n + dirtyRows(t, rows[t], state.base[t] ?? {}).length, 0);
}

const ID_CHUNK = 40;

async function pullAll(api, squadId, role) {
  const perAthlete = TABLES.filter((t) => t !== 'athletes' && t !== 'foods');
  const remote = emptyBase();
  if (role === 'viewer') {
    // The platform owner can read every squad, so ask for this squad's athletes first and then only their rows.
    const [athletes, foods] = await Promise.all([api.select('athletes', { squadId }), api.select('foods', { squadId })]);
    for (const r of athletes) remote.athletes[rowKey('athletes', r)] = canon('athletes', r);
    for (const r of foods) remote.foods[rowKey('foods', r)] = canon('foods', r);
    const ids = athletes.map((a) => a.id);
    const chunks = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
    await Promise.all(perAthlete.map(async (t) => {
      for (const part of await Promise.all(chunks.map((c) => api.select(t, { athleteIds: c })))) {
        for (const r of part) remote[t][rowKey(t, r)] = canon(t, r);
      }
    }));
    return remote;
  }
  const lists = await Promise.all(TABLES.map((t) => api.select(t, { squadId: t === 'athletes' || t === 'foods' ? squadId : undefined })));
  TABLES.forEach((t, i) => { for (const r of lists[i]) remote[t][rowKey(t, r)] = canon(t, r); });
  // Per-athlete tables are not filtered by squad server-side; keep this squad's athletes only.
  const ours = new Set(Object.keys(remote.athletes));
  for (const t of TABLES) {
    if (t === 'athletes' || t === 'foods') continue;
    for (const [k, r] of Object.entries(remote[t])) if (!ours.has(r.athlete_id)) delete remote[t][k];
  }
  return remote;
}

/** Send rows; if the batch is refused, find the rows that are refused so one bad row cannot block the rest. */
async function push(api, table, rows) {
  const sent = [];
  const refused = [];
  try {
    await api.upsert(table, rows);
    return { sent: rows, refused };
  } catch (err) {
    if (!['rejected', 'forbidden'].includes(err.kind) || rows.length === 1) {
      if (['rejected', 'forbidden'].includes(err.kind)) return { sent, refused: [{ row: rows[0], error: err.message }] };
      throw err;
    }
  }
  for (const row of rows) {
    try { await api.upsert(table, [row]); sent.push(row); } catch (err) {
      if (!['rejected', 'forbidden'].includes(err.kind)) throw err;
      refused.push({ row, error: err.message });
    }
  }
  return { sent, refused };
}

/**
 * One sync round. `state` = { squadId, role, athleteId, base }. Returns the new state and
 * `merged` rows (remote + this device's unsent edits) plus `snap` (this device's rows when the
 * round started), which `applyResult` uses to fold the outcome into whatever the data looks like by then.
 */
export async function syncOnce({ api, state, data }) {
  const remote = await pullAll(api, state.squadId, state.role);
  const { rows: snap, invalid } = splitData(data, { squadId: state.squadId, rows: remote });
  const merged = emptyBase();
  const base = emptyBase();
  const errors = [];
  let pushed = 0;
  let pending = 0;

  for (const t of TABLES) {
    Object.assign(merged[t], remote[t]);
    Object.assign(base[t], remote[t]);
    if (!writableTables(state.role).includes(t)) continue; // read-only for this role: remote always wins
    const dirty = dirtyRows(t, snap[t], state.base[t] ?? {});
    for (const row of dirty) merged[t][rowKey(t, row)] = row; // unsent edits stay visible locally
    // Rows invalid for the database stay local but are never sent.
    if (dirty.length === 0) continue;
    const res = await push(api, t, dirty);
    for (const row of res.sent) { base[t][rowKey(t, row)] = row; pushed += 1; }
    for (const { row, error } of res.refused) { errors.push(`${t}: ${error}`); pending += 1; merged[t][rowKey(t, row)] = row; }
  }
  // Invalid local records were already dropped from `snap`; the caller keeps them (see applyResult).
  return { state: { ...state, base }, merged, snap, pushed, pending, errors, invalid };
}

/**
 * Fold a sync result into the data as it is now. A row edited while the request was in flight
 * keeps its newer local value (it is sent next round); everything else takes the merged value.
 * Records the database cannot store stay exactly as they are.
 */
export function applyResult(cur, result, preferences) {
  const { rows: curRows } = splitData(cur, { squadId: result.state.squadId, rows: result.merged });
  const out = emptyBase();
  for (const t of TABLES) {
    const keys = new Set([...Object.keys(result.merged[t]), ...Object.keys(curRows[t]), ...Object.keys(result.snap[t])]);
    for (const k of keys) {
      const edited = !(curRows[t][k] && result.snap[t][k] ? sameRow(t, curRows[t][k], result.snap[t][k]) : !curRows[t][k] && !result.snap[t][k]);
      const row = edited ? curRows[t][k] : result.merged[t][k];
      if (row) out[t][k] = row;
      else if (edited) { const b = result.state.base[t][k]; if (b && !isGone(t, b)) out[t][k] = tombstone(t, canon(t, b)); }
    }
  }
  return { ...assembleData(out), version: SCHEMA_VERSION, preferences };
}

// ---- Persisted state (per device) ----
export function loadV2State(storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage?.getItem(V2_STATE_KEY) ?? 'null');
    if (v?.squadId && ['admin', 'coach', 'athlete'].includes(v.role)) return { ...v, base: { ...emptyBase(), ...(v.base ?? {}) } };
  } catch { /* ignore */ }
  return null;
}
export function saveV2State(state, storage = globalThis.localStorage) {
  try { if (state) storage?.setItem(V2_STATE_KEY, JSON.stringify(state)); else storage?.removeItem(V2_STATE_KEY); } catch { /* next sync re-pulls */ }
}
export { SyncError };
