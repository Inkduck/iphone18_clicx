import { describe, it, expect } from 'vitest';
import { seedData } from '../src/lib/seed.js';
import { normalizeData, emptyData } from '../src/lib/storage.js';
import * as ops from '../src/lib/ops.js';
import { macroTargets, isValidMacroGPerKg, entriesFor, sumEntries } from '../src/lib/calc.js';
import { createApi, createTeam, fetchTeam, syncOnce, sharedPart } from '../src/lib/sync.js';
import { createAuth } from '../src/lib/auth.js';
import { createSquadApi } from '../src/lib/squadApi.js';
import { syncOnce as syncV2, applyResult, emptyBase } from '../src/lib/v2sync.js';
import { splitData, assembleData } from '../src/lib/v2model.js';
import { createFakeSupabase } from './fakeSupabase.js';
import { createFakeV2 } from './fakeSupabaseV2.js';

const TODAY = '2026-10-13';
const withTargets = (d, id, fields) => ops.updateAthlete(d, id, { ...d.athletes.find((a) => a.id === id), ...fields }, TODAY);

describe('protein / fat targets', () => {
  it('are empty by default: nothing is shown or computed', () => {
    const d = normalizeData(seedData(TODAY));
    for (const a of d.athletes) {
      expect(a.proteinGPerKg).toBe('');
      expect(a.fatGPerKg).toBe('');
      expect(macroTargets(a, TODAY)).toEqual([]);
    }
    expect(ops.blankAthlete()).toMatchObject({ proteinGPerKg: '', fatGPerKg: '' });
  });

  it('turn g/kg into grams from the weight in effect, only for the macros the coach set', () => {
    let d = normalizeData(seedData(TODAY));
    const a = d.athletes[0]; // 72 kg
    d = withTargets(d, a.id, { proteinGPerKg: 1.6 });
    const t = macroTargets(d.athletes[0], TODAY);
    expect(t).toEqual([{ key: 'protein', label: 'Protein', gPerKg: 1.6, source: 'profile', weightValid: true, targetG: 115 }]);
    d = withTargets(d, a.id, { fatGPerKg: 1 });
    expect(macroTargets(d.athletes[0], TODAY).map((m) => [m.key, m.targetG])).toEqual([['protein', 115], ['fat', 72]]);
  });

  it('has no gram target without a valid weight, and rejects silly values', () => {
    const a = { id: 'x', proteinGPerKg: 1.6, fatGPerKg: '', weightKg: '', weightHistory: [] };
    expect(macroTargets(a, TODAY)).toEqual([{ key: 'protein', label: 'Protein', gPerKg: 1.6, source: 'profile', weightValid: false, targetG: null }]);
    for (const bad of ['', 0, -1, 9, 'abc', null]) expect(isValidMacroGPerKg(bad, 4)).toBe(false);
    expect(isValidMacroGPerKg(1.8, 4)).toBe(true);
    expect(isValidMacroGPerKg(3.1, 3)).toBe(false);
    // an invalid stored value is ignored rather than shown
    expect(macroTargets({ ...a, proteinGPerKg: 12 }, TODAY)).toEqual([]);
  });

  it('keeps old data loading: missing fields become empty', () => {
    const raw = seedData(TODAY);
    delete raw.athletes[0].proteinGPerKg;
    expect(normalizeData(raw).athletes[0].proteinGPerKg).toBe('');
  });

  it('sync in team-code mode', async () => {
    const fake = createFakeSupabase();
    const api = createApi({ url: 'https://x.supabase.co/', key: 'anon-key', fetchImpl: fake.fetchImpl });
    const A = normalizeData(seedData(TODAY));
    const { code, meta } = await createTeam({ api, local: sharedPart(A) });
    const id = A.athletes[0].id;
    const edited = withTargets(A, id, { proteinGPerKg: 1.8, fatGPerKg: 0.9 });
    await syncOnce({ api, code, meta, local: sharedPart(edited) });
    const remote = await fetchTeam({ api, code });
    expect(remote.data.athletes.find((a) => a.id === id)).toMatchObject({ proteinGPerKg: 1.8, fatGPerKg: 0.9 });
    // a second device that had the old copy receives them
    const r = await syncOnce({ api, code, meta, local: sharedPart(A) });
    const got = (r.apply?.athletes ?? remote.data.athletes).find((a) => a.id === id);
    expect(got).toMatchObject({ proteinGPerKg: 1.8, fatGPerKg: 0.9 });
  });

  it('sync in account mode: the coach sets them, the athlete sees them and cannot change them', async () => {
    const fake = createFakeV2();
    const mk = (email) => {
      const storage = { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, String(v)); }, removeItem(k) { this.m.delete(k); } };
      const auth = createAuth({ url: 'https://x.supabase.co', key: 'anon-key', storage, fetchImpl: fake.fetchImpl });
      auth.handleRedirect(fake.magicHash(email));
      return { auth, api: createSquadApi({ url: 'https://x.supabase.co', key: 'anon-key', auth, fetchImpl: fake.fetchImpl }) };
    };
    const device = (c, m, data = emptyData()) => {
      const d = { data, state: { userId: 'u', squadId: m.squadId, role: m.role, athleteId: m.athleteId, base: emptyBase() } };
      d.sync = async () => { const r = await syncV2({ api: c.api, state: d.state, data: d.data }); d.state = r.state; d.data = normalizeData(applyResult(d.data, r, d.data.preferences)); return r; };
      return d;
    };
    const coach = mk('coach@x.co');
    await coach.api.createSquad('Team', 'Coach');
    const cd = device(coach, (await coach.api.memberships())[0]);
    cd.data = ops.addAthlete(cd.data, { name: 'Ann', weightKg: 60 }, '2026-10-01');
    const ann = cd.data.athletes[0];
    cd.data = withTargets(cd.data, ann.id, { proteinGPerKg: 1.7, fatGPerKg: 1 });
    await cd.sync();

    const ath = mk('ann@x.co');
    await ath.api.acceptInvite(await coach.api.createInvite(ann.id));
    const ad = device(ath, (await ath.api.memberships())[0]);
    await ad.sync();
    expect(macroTargets(ad.data.athletes[0], TODAY).map((m) => [m.key, m.targetG])).toEqual([['protein', 102], ['fat', 60]]);

    // the athlete tries to change them: after the sync the coach's values are back
    ad.data = { ...ad.data, athletes: ad.data.athletes.map((a) => ({ ...a, proteinGPerKg: 4, fatGPerKg: 3 })) };
    const r = await ad.sync();
    expect(r.errors).toEqual([]);
    expect(ad.data.athletes[0]).toMatchObject({ proteinGPerKg: 1.7, fatGPerKg: 1 });
    await cd.sync();
    expect(cd.data.athletes[0]).toMatchObject({ proteinGPerKg: 1.7, fatGPerKg: 1 });

    // the coach changes one and clears the other: both flow to the athlete
    cd.data = withTargets(cd.data, ann.id, { proteinGPerKg: 2, fatGPerKg: '' });
    await cd.sync();
    await ad.sync();
    expect(ad.data.athletes[0]).toMatchObject({ proteinGPerKg: 2, fatGPerKg: '' });
    expect(macroTargets(ad.data.athletes[0], TODAY).map((m) => m.key)).toEqual(['protein']);
  });

  it('are part of the coach-owned athlete row (no schema change)', () => {
    let d = normalizeData(seedData(TODAY));
    d = withTargets(d, d.athletes[0].id, { proteinGPerKg: 1.6 });
    const { rows } = splitData(d, { squadId: '00000000-0000-4000-8000-000000000000', rows: {} });
    const row = Object.values(rows.athletes)[0];
    expect(Object.keys(row)).toEqual(['id', 'squad_id', 'data', 'deleted']);
    expect(row.data.proteinGPerKg).toBe(1.6);
    expect(assembleData(rows).athletes[0].proteinGPerKg).toBe(1.6);
  });

  it('progress numbers add up from the diary', () => {
    let d = normalizeData(seedData(TODAY));
    const a = d.athletes[0];
    const food = { id: 'f', name: 'Egg', servingSize: 100, servingUnit: 'g', carbs: 1, protein: 13, fat: 10, kcal: 140 };
    d = { ...d, foods: [food] };
    d = ops.addEntry(d, ops.makeEntry(food, { athleteId: a.id, date: TODAY, meal: 'lunch', amount: 200 }));
    const totals = sumEntries(entriesFor(d, a.id, TODAY));
    expect([totals.protein, totals.fat]).toEqual([26, 20]);
  });
});
