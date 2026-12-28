import { describe, it, expect } from 'vitest';
import { seedData } from '../src/lib/seed.js';
import { normalizeData } from '../src/lib/storage.js';
import { sharedPart, mergeShared } from '../src/lib/sync.js';
import * as ops from '../src/lib/ops.js';
import {
  calcSweatTest, fluidRange, clampFluidPerHour, saltEstimate, summarizeByCondition, normalizeSweatTests,
  addSweatTest, updateSweatTest, deleteSweatTest, setPrimarySweatTest, primarySweatTest, sweatTestsFor,
  applyToHydration, applyToRacePlan, clearRacePlanSweat, toRow, fromRow,
} from '../src/lib/sweat.js';

const base = { date: '2026-12-20', sport: 'Run', conditions: ['Hot'], weightBeforeKg: 60, weightAfterKg: 59.2, fluidMl: 500, urineMl: 0, durationMin: 60 };
function setup() {
  const data = seedData('2026-12-28');
  return { data, aid: data.athletes[0].id, bid: data.athletes[1].id };
}

describe('calcSweatTest', () => {
  it('matches the mockup example: 1.3 L/h and 1.3% body mass', () => {
    const c = calcSweatTest(base);
    expect(c.sweatL).toBeCloseTo(1.3, 5);
    expect(c.ratePerHour).toBeCloseTo(1.3, 5);
    expect(c.pctLost).toBeCloseTo(1.333, 2);
  });
  it('subtracts urine and scales by duration', () => {
    const c = calcSweatTest({ ...base, urineMl: 300, durationMin: 90 });
    expect(c.sweatL).toBeCloseTo(1.0, 5);
    expect(c.ratePerHour).toBeCloseTo(1.0 / 1.5, 5);
  });
  it('rejects bad weights and durations', () => {
    expect(calcSweatTest({ ...base, weightBeforeKg: 10 }).valid).toBe(false);
    expect(calcSweatTest({ ...base, weightAfterKg: '' }).valid).toBe(false);
    expect(calcSweatTest({ ...base, durationMin: 0 }).valid).toBe(false);
    expect(calcSweatTest({ ...base, fluidMl: -5 }).valid).toBe(false);
  });
  it('flags weight gain and never reports a negative sweat rate', () => {
    const c = calcSweatTest({ ...base, weightAfterKg: 61, fluidMl: 0 });
    expect(c.gained).toBe(true);
    expect(c.sweatL).toBe(0);
    expect(c.ratePerHour).toBe(0);
    expect(c.inconsistent).toBe(true);
  });
});

describe('fluidRange', () => {
  it('never exceeds the sweat rate', () => {
    for (const h of [0.5, 1, 2.5, 6]) {
      const r = fluidRange(base, h);
      expect(r.high).toBeCloseTo(1.3, 5);
      expect(r.low).toBeLessThanOrEqual(r.high);
      expect(r.low).toBeGreaterThanOrEqual(0);
    }
  });
  it('low end keeps loss at 2% of body mass over the effort', () => {
    const r = fluidRange(base, 2.5);
    expect(r.low).toBeCloseTo(1.3 - (0.02 * 60) / 2.5, 5); // 0.82
  });
  it('low end is 0 for a very light sweater on a short effort and null for invalid tests', () => {
    expect(fluidRange({ ...base, weightAfterKg: 59.9, fluidMl: 0 }, 1).low).toBe(0);
    expect(fluidRange({ ...base, durationMin: 0 })).toBeNull();
  });
  it('clamps a chosen rate to the sweat rate', () => {
    const r = fluidRange(base);
    expect(clampFluidPerHour(5, r)).toBeCloseTo(1.3, 5);
    expect(clampFluidPerHour(-1, r)).toBe(0);
    expect(clampFluidPerHour(0.85, r)).toBe(0.85);
  });
});

describe('saltEstimate', () => {
  it('is a rough, labelled estimate at every level', () => {
    expect(saltEstimate([]).level).toBe('none');
    expect(saltEstimate(['stains']).level).toBe('some');
    expect(saltEstimate(['stains', 'taste', 'cramps']).level).toBe('higher');
    for (const s of [[], ['stains'], ['stains', 'taste', 'cramps']]) expect(saltEstimate(s).note).toMatch(/rough estimate/);
  });
});

describe('records and history', () => {
  it('first test becomes primary; primary moves on delete; edits keep athlete and primary', () => {
    const { data, aid } = setup();
    let d = addSweatTest(data, { ...base, athleteId: aid });
    d = addSweatTest(d, { ...base, athleteId: aid, date: '2026-12-14', conditions: ['Cool'] });
    const [newest, older] = sweatTestsFor(d, aid);
    expect(newest.date).toBe('2026-12-20');
    expect(newest.primary).toBe(true);
    expect(older.primary).toBe(false);
    d = updateSweatTest(d, older.id, { weightAfterKg: 59.5, athleteId: 'someone-else', primary: true });
    const edited = d.sweatTests.find((t) => t.id === older.id);
    expect(edited.weightAfterKg).toBe(59.5);
    expect(edited.athleteId).toBe(aid);
    expect(edited.primary).toBe(false);
    d = setPrimarySweatTest(d, older.id);
    expect(primarySweatTest(d, aid).id).toBe(older.id);
    d = deleteSweatTest(d, older.id);
    expect(primarySweatTest(d, aid).id).toBe(newest.id);
    expect(d.sweatTests.find((t) => t.id === newest.id).primary).toBe(true);
  });
  it('ignores invalid tests and keeps primary per athlete', () => {
    const { data, aid, bid } = setup();
    expect(addSweatTest(data, { ...base, athleteId: aid, weightAfterKg: '' })).toBe(data);
    let d = addSweatTest(data, { ...base, athleteId: aid });
    d = addSweatTest(d, { ...base, athleteId: bid });
    expect(d.sweatTests.every((t) => t.primary)).toBe(true);
    d = setPrimarySweatTest(d, d.sweatTests[0].id);
    expect(d.sweatTests[1].primary).toBe(true);
  });
  it('averages by condition, counting multi-tag tests in each tag', () => {
    const tests = [
      { ...base, conditions: ['Hot', 'Humid'] },
      { ...base, conditions: ['Hot'], weightAfterKg: 59.0 },
      { ...base, conditions: ['Cool'], weightAfterKg: 59.7, fluidMl: 300 },
      { ...base, conditions: [] },
    ];
    const by = Object.fromEntries(summarizeByCondition(tests).map((g) => [g.condition, g]));
    expect(by.Hot.count).toBe(2);
    expect(by.Hot.avgRate).toBeCloseTo((1.3 + 1.5) / 2, 5);
    expect(by.Humid.count).toBe(1);
    expect(by.Cool.avgRate).toBeCloseTo(0.6, 5);
    expect(by.Untagged.count).toBe(1);
  });
  it('deleting an athlete removes their tests', () => {
    const { data, aid, bid } = setup();
    let d = addSweatTest(addSweatTest(data, { ...base, athleteId: aid }), { ...base, athleteId: bid });
    d = ops.deleteAthlete(d, aid);
    expect(d.sweatTests.map((t) => t.athleteId)).toEqual([bid]);
  });
});

describe('persistence and sync compatibility', () => {
  it('round-trips through normalizeData and drops orphans and uncalculable records', () => {
    const { data, aid } = setup();
    const d = addSweatTest(data, { ...base, athleteId: aid });
    const raw = { ...d, sweatTests: [...d.sweatTests, { ...base, id: 'x', athleteId: 'nobody' }, { ...base, id: 'y', athleteId: aid, date: 'bad' }, { ...base, id: 'z', athleteId: aid, weightAfterKg: '' }] };
    const n = normalizeData(JSON.parse(JSON.stringify(raw)));
    expect(n.sweatTests).toEqual(d.sweatTests);
    expect(normalizeData({ ...data, sweatTests: undefined }).sweatTests).toEqual([]);
    expect(normalizeSweatTests('nope', new Set([aid]))).toEqual([]);
  });
  it('maps to the rft_sweat_tests row shape (id, athlete_id, data) and back', () => {
    const { data, aid } = setup();
    const t = addSweatTest(data, { ...base, athleteId: aid, saltSigns: ['stains'] }).sweatTests[0];
    const row = toRow(t);
    expect(Object.keys(row).sort()).toEqual(['athlete_id', 'data', 'id']);
    expect(row.athlete_id).toBe(aid);
    expect(row.data.id).toBeUndefined();
    expect(row.data.weightBeforeKg).toBe(60);
    expect(fromRow(JSON.parse(JSON.stringify(row)))).toEqual(t);
  });
  it('sweat tests are part of the shared (team-synced) data and merge per record', () => {
    const { data, aid } = setup();
    const d = addSweatTest(data, { ...base, athleteId: aid });
    expect(sharedPart(d).sweatTests).toHaveLength(1);
    const local = sharedPart(d);
    const remote = { ...sharedPart(data), sweatTests: [{ id: 'r1', athleteId: aid }] };
    const merged = mergeShared(sharedPart(data), local, remote);
    expect(merged.sweatTests.map((t) => t.id).sort()).toEqual(['r1', d.sweatTests[0].id].sort());
  });
});

describe('applying a result is explicit and prescribes no universal target', () => {
  it('Hydration: writes only the strategy note', () => {
    const { data, aid } = setup();
    const d = addSweatTest(data, { ...base, athleteId: aid });
    expect(d.hydrationTargets[aid]).toBeUndefined(); // nothing applied automatically
    const a = applyToHydration(d, aid, d.sweatTests[0]);
    const t = a.hydrationTargets[aid];
    expect(t.note).toContain('1.3 L/h');
    expect(t.fluidMl).toBe('');
    expect(t.sodiumMg).toBe('');
    const keep = applyToHydration({ ...d, hydrationTargets: { [aid]: { fluidMl: 2000, sodiumMg: 900, note: 'x' } } }, aid, d.sweatTests[0]);
    expect(keep.hydrationTargets[aid].fluidMl).toBe(2000);
    expect(keep.hydrationTargets[aid].sodiumMg).toBe(900);
  });
  it('Race Day: stores a chosen rate capped at the sweat rate, and can be removed', () => {
    const { data, aid } = setup();
    const d = addSweatTest(data, { ...base, athleteId: aid });
    expect(d.racePlans[aid].sweatFluid).toBeUndefined();
    const a = applyToRacePlan(d, aid, d.sweatTests[0], 3);
    expect(a.racePlans[aid].sweatFluid.lPerHour).toBeCloseTo(1.3, 5);
    expect(a.racePlans[aid].sweatFluid.testId).toBe(d.sweatTests[0].id);
    const b = applyToRacePlan(d, aid, d.sweatTests[0], 0.85);
    expect(b.racePlans[aid].sweatFluid.lPerHour).toBe(0.85);
    expect(clearRacePlanSweat(b, aid).racePlans[aid].sweatFluid).toBeUndefined();
    expect(normalizeData(JSON.parse(JSON.stringify(b))).racePlans[aid].sweatFluid.lPerHour).toBe(0.85);
  });
});
