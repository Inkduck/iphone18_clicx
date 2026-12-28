import { describe, it, expect } from 'vitest';
import { createAuth } from '../src/lib/auth.js';
import { createSquadApi } from '../src/lib/squadApi.js';
import { syncOnce, applyResult, pendingCount, emptyBase } from '../src/lib/v2sync.js';
import { normalizeData, emptyData } from '../src/lib/storage.js';
import * as ops from '../src/lib/ops.js';
import { entriesFor } from '../src/lib/calc.js';
import { changesAthleteLogs, isStaffRole, STAFF_LOG_NOTE } from '../src/lib/logrules.js';
import { seedData } from '../src/lib/seed.js';
import { createRacePlan } from '../src/lib/fueling.js';
import { createFakeV2 } from './fakeSupabaseV2.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const URL_ = 'https://x.supabase.co';
const D = '2026-10-13';
function client(fake, email) {
  const auth = createAuth({ url: URL_, key: 'anon-key', storage: memStore(), fetchImpl: fake.fetchImpl });
  auth.handleRedirect(fake.magicHash(email));
  return { auth, api: createSquadApi({ url: URL_, key: 'anon-key', auth, fetchImpl: fake.fetchImpl }) };
}
function device(c, member, data = emptyData()) {
  const d = { data, state: { userId: 'u', squadId: member.squadId, role: member.role, athleteId: member.athleteId, base: emptyBase() } };
  d.sync = async () => {
    const r = await syncOnce({ api: c.api, state: d.state, data: d.data });
    d.state = r.state;
    d.data = normalizeData(applyResult(d.data, r, d.data.preferences));
    return r;
  };
  return d;
}

async function world() {
  const fake = createFakeV2();
  const admin = client(fake, 'admin@x.co');
  await admin.api.createSquad('NTC', 'Admin');
  const coach = device(admin, (await admin.api.memberships())[0]);
  coach.data = ops.addAthlete(coach.data, { name: 'NJ', weightKg: 60 }, '2026-10-01');
  coach.data = ops.saveFood(coach.data, { name: 'Chicken rice', servingSize: 350, servingUnit: 'g', carbs: 65, protein: 25, fat: 18, kcal: 520 });
  await coach.sync();
  const nj = coach.data.athletes[0];
  const athC = client(fake, 'nj@x.co');
  await athC.api.acceptInvite(await admin.api.createInvite(nj.id), 'NJ');
  const ath = device(athC, (await athC.api.memberships())[0]);
  await ath.sync();
  return { fake, coach, ath, nj };
}
const food = (d) => d.foods[0];

describe('food logs belong to the athlete (account mode)', () => {
  it('cause of the report: an entry a coach adds locally is never sent, and the next sync removes it', async () => {
    const { fake, coach, nj } = await world();
    coach.data = ops.addEntry(coach.data, ops.makeEntry(food(coach.data), { athleteId: nj.id, date: D, meal: 'breakfast', amount: 350 }));
    expect(entriesFor(coach.data, nj.id, D)).toHaveLength(1);
    await coach.sync();
    await coach.sync();
    expect(entriesFor(coach.data, nj.id, D)).toHaveLength(0);
    expect(fake.tables.log_entries.size).toBe(0);
  });

  it('the app refuses that edit up front: the guard flags it, and ordinary coach edits pass', () => {
    const data = normalizeData(seedData(D));
    const a = data.athletes[0];
    const f = data.foods[0];
    expect(isStaffRole('admin') && isStaffRole('coach') && !isStaffRole('athlete') && !isStaffRole(null)).toBe(true);
    expect(changesAthleteLogs(data, ops.addEntry(data, ops.makeEntry(f, { athleteId: a.id, date: D, meal: 'lunch', amount: 100 })))).toBe(true);
    expect(changesAthleteLogs(data, ops.updateAthlete(data, a.id, { ...a, notes: 'x', proteinGPerKg: 1.6 }, D))).toBe(false);
    expect(changesAthleteLogs(data, ops.saveFood(data, { name: 'New', servingSize: 100, servingUnit: 'g', carbs: 10, protein: 1, fat: 1, kcal: 50 }))).toBe(false);
    expect(changesAthleteLogs(data, ops.setDayPlan(data, a.id, D, { phase: null, gPerKg: 8 }))).toBe(false);
    expect(STAFF_LOG_NOTE).toMatch(/written by the athlete/);
  });

  it('the athlete\'s own entries all survive, reach the database, and the coach sees them without removing them', async () => {
    const { fake, coach, ath, nj } = await world();
    const f = food(ath.data);
    ath.data = ops.addEntry(ath.data, ops.makeEntry(f, { athleteId: nj.id, date: D, meal: 'breakfast', amount: 350 }));
    await ath.sync();
    ath.data = ops.addEntry(ath.data, ops.makeEntry(f, { athleteId: nj.id, date: D, meal: 'lunch', amount: 175 }));
    await ath.sync();
    await ath.sync();
    expect(entriesFor(ath.data, nj.id, D)).toHaveLength(2);
    expect(fake.tables.log_entries.size).toBe(2);
    await coach.sync();
    expect(entriesFor(coach.data, nj.id, D)).toHaveLength(2);
    await coach.sync();
    await ath.sync();
    expect(entriesFor(ath.data, nj.id, D)).toHaveLength(2);
    expect(fake.tables.log_entries.size).toBe(2);
  });

  it('race actuals count as athlete-owned, planning does not', () => {
    let data = normalizeData(seedData(D));
    const a = data.athletes[0];
    const plan = createRacePlan(a, data);
    data = { ...data, racePlans: { [a.id]: plan } };
    const ev = plan.events[0];
    if (ev) {
      const ticked = { ...data, racePlans: { [a.id]: { ...plan, events: plan.events.map((e) => (e.id === ev.id ? { ...e, status: 'done' } : e)) } } };
      expect(changesAthleteLogs(data, ticked)).toBe(true);
    }
    expect(changesAthleteLogs(data, { ...data, racePlans: { [a.id]: { ...plan, notes: 'coach note' } } })).toBe(false);
  });
});
