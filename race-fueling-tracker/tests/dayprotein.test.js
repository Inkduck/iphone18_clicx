import { describe, it, expect } from 'vitest';
import { seedData } from '../src/lib/seed.js';
import { normalizeData, emptyData } from '../src/lib/storage.js';
import * as ops from '../src/lib/ops.js';
import { macroTargets } from '../src/lib/calc.js';
import { splitData, assembleData } from '../src/lib/v2model.js';
import { createApi, createTeam, fetchTeam, syncOnce, sharedPart } from '../src/lib/sync.js';
import { createFakeSupabase } from './fakeSupabase.js';

const D = '2026-10-13';
const D2 = '2026-10-14';
const base = () => normalizeData(seedData(D));
const plan = (data, a, d) => data.dayPlans[a.id]?.[d];

describe('protein target for a single day', () => {
  it('is empty by default and then nothing is assumed', () => {
    const d = base();
    const a = d.athletes[0];
    expect(plan(d, a, D)).toBeUndefined();
    expect(macroTargets(a, D, plan(d, a, D))).toEqual([]);
  });

  it('on its own gives a protein target for that day only', () => {
    let d = base();
    const a = d.athletes[0]; // 72 kg
    d = ops.setDayPlan(d, a.id, D, { proteinGPerKg: 2 });
    expect(macroTargets(a, D, plan(d, a, D)).map((m) => [m.key, m.targetG, m.source])).toEqual([['protein', 144, 'day']]);
    expect(macroTargets(a, D2, plan(d, a, D2))).toEqual([]);
  });

  it('replaces the profile protein target on that day and falls back to it on other days; fat is untouched', () => {
    let d = base();
    const a0 = d.athletes[0];
    d = ops.updateAthlete(d, a0.id, { ...a0, proteinGPerKg: 1.6, fatGPerKg: 1 }, D);
    d = ops.setDayPlan(d, a0.id, D, { proteinGPerKg: 2.2 });
    const a = d.athletes[0];
    expect(macroTargets(a, D, plan(d, a, D)).map((m) => [m.key, m.gPerKg, m.source])).toEqual([['protein', 2.2, 'day'], ['fat', 1, 'profile']]);
    expect(macroTargets(a, D2, plan(d, a, D2)).map((m) => [m.key, m.gPerKg, m.source])).toEqual([['protein', 1.6, 'profile'], ['fat', 1, 'profile']]);
  });

  it('ignores silly values and clears when emptied', () => {
    let d = base();
    const a = d.athletes[0];
    d = ops.setDayPlan(d, a.id, D, { proteinGPerKg: 9 });
    expect(macroTargets(a, D, plan(d, a, D))).toEqual([]);
    d = ops.setDayPlan(d, a.id, D, { proteinGPerKg: '' });
    expect(plan(d, a, D)).toBeUndefined(); // nothing left to store
  });

  it('lives next to the carb plan without disturbing it', () => {
    let d = base();
    const a = d.athletes[0];
    d = ops.setDayPlan(d, a.id, D, { phase: 'carb_load', gPerKg: 10 });
    d = ops.setDayPlan(d, a.id, D, { proteinGPerKg: 1.8 });
    expect(plan(d, a, D)).toMatchObject({ phase: 'carb_load', gPerKg: 10, proteinGPerKg: 1.8 });
    d = ops.setDayPlan(d, a.id, D, { phase: null, gPerKg: '' }); // "reset to suggested"
    expect(plan(d, a, D)).toMatchObject({ phase: null, gPerKg: '', proteinGPerKg: 1.8 });
    d = ops.setDayPlan(d, a.id, D, { proteinGPerKg: '' });
    expect(plan(d, a, D)).toBeUndefined();
  });

  it('survives storage normalisation and the account-mode row split (no SQL change)', () => {
    let d = base();
    const a = d.athletes[0];
    d = ops.setDayPlan(d, a.id, D, { proteinGPerKg: 2 });
    expect(normalizeData(JSON.parse(JSON.stringify(d))).dayPlans[a.id][D].proteinGPerKg).toBe(2);
    const { rows } = splitData(d, { squadId: '00000000-0000-4000-8000-000000000000', rows: {} });
    const row = Object.values(rows.day_plans).find((r) => r.day === D);
    expect(Object.keys(row)).toEqual(['athlete_id', 'day', 'data', 'deleted']);
    expect(row.data.proteinGPerKg).toBe(2);
    expect(assembleData(rows).dayPlans[a.id][D].proteinGPerKg).toBe(2);
  });

  it('syncs in team-code mode', async () => {
    const fake = createFakeSupabase();
    const api = createApi({ url: 'https://x.supabase.co/', key: 'anon-key', fetchImpl: fake.fetchImpl });
    const A = base();
    const { code, meta } = await createTeam({ api, local: sharedPart(A) });
    const a = A.athletes[0];
    const edited = ops.setDayPlan(A, a.id, D, { proteinGPerKg: 1.9 });
    await syncOnce({ api, code, meta, local: sharedPart(edited) });
    const remote = await fetchTeam({ api, code });
    expect(remote.data.dayPlans[a.id][D].proteinGPerKg).toBe(1.9);
  });
});
