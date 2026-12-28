import { describe, it, expect } from 'vitest';
import { createAuth } from '../src/lib/auth.js';
import { createSquadApi } from '../src/lib/squadApi.js';
import { syncOnce, applyResult, pendingCount, emptyBase } from '../src/lib/v2sync.js';
import { normalizeData, emptyData } from '../src/lib/storage.js';
import * as ops from '../src/lib/ops.js';
import { entriesFor } from '../src/lib/calc.js';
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

describe('repro: admin adds food for an athlete', () => {
  it('both entries survive a sync round', async () => {
    const fake = createFakeV2();
    const admin = client(fake, 'admin@x.co');
    await admin.api.createSquad('NTC', 'Admin');
    const dev = device(admin, (await admin.api.memberships())[0]);
    dev.data = ops.addAthlete(dev.data, { name: 'NJ', weightKg: 60 }, '2026-10-01');
    dev.data = ops.saveFood(dev.data, { name: 'Chicken rice', servingSize: 350, servingUnit: 'g', carbs: 65, protein: 25, fat: 18, kcal: 520 });
    await dev.sync();
    const a = dev.data.athletes[0];
    const food = dev.data.foods[0];
    dev.data = ops.addEntry(dev.data, ops.makeEntry(food, { athleteId: a.id, date: D, meal: 'breakfast', amount: 350 }));
    expect(entriesFor(dev.data, a.id, D)).toHaveLength(1);
    await dev.sync();
    await dev.sync();
    console.log('entries after sync:', entriesFor(dev.data, a.id, D).length, 'in db:', fake.tables.log_entries.size);
    expect(entriesFor(dev.data, a.id, D)).toHaveLength(1);
  });
});
