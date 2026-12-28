import { describe, it, expect } from 'vitest';
import { uid, isUUID } from '../src/lib/ids.js';
import { createAuth, parseAuthHash, decodeJwt } from '../src/lib/auth.js';
import { createSquadApi } from '../src/lib/squadApi.js';
import { syncOnce, applyResult, pendingCount, emptyBase } from '../src/lib/v2sync.js';
import { splitData, assembleData } from '../src/lib/v2model.js';
import { normalizeData, emptyData } from '../src/lib/storage.js';
import { seedData } from '../src/lib/seed.js';
import * as ops from '../src/lib/ops.js';
import { addSweatTest } from '../src/lib/sweat.js';
import { createFakeV2 } from './fakeSupabaseV2.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const URL_ = 'https://x.supabase.co';

function client(fake, email) {
  const storage = memStore();
  const auth = createAuth({ url: URL_, key: 'anon-key', storage, fetchImpl: fake.fetchImpl });
  if (email) auth.handleRedirect(fake.magicHash(email));
  const api = createSquadApi({ url: URL_, key: 'anon-key', auth, fetchImpl: fake.fetchImpl });
  return { auth, api, storage };
}

/** A simulated browser: local data + sync state, like the app keeps. */
function device(c, member, data = emptyData()) {
  const d = { data, state: { userId: 'u', squadId: member.squadId, role: member.role, athleteId: member.athleteId, base: emptyBase() } };
  d.sync = async () => {
    const r = await syncOnce({ api: c.api, state: d.state, data: d.data });
    d.state = r.state;
    d.data = normalizeData(applyResult(d.data, r, d.data.preferences));
    return r;
  };
  d.pending = () => pendingCount(d.state, d.data);
  return d;
}

describe('ids', () => {
  it('always makes real UUIDs, also without crypto.randomUUID', () => {
    expect(isUUID(uid())).toBe(true);
    const c = globalThis.crypto;
    const saved = c.randomUUID;
    Object.defineProperty(c, 'randomUUID', { value: undefined, configurable: true });
    try {
      const ids = new Set(Array.from({ length: 200 }, uid));
      expect(ids.size).toBe(200);
      for (const id of ids) expect(isUUID(id)).toBe(true);
    } finally { Object.defineProperty(c, 'randomUUID', { value: saved, configurable: true }); }
    expect(isUUID('id-abc-123')).toBe(false);
  });
});

describe('auth', () => {
  it('parses the magic-link fragment and reports errors', () => {
    const fake = createFakeV2();
    const r = parseAuthHash(fake.magicHash('A@b.co'));
    expect(r.session.user.email).toBe('a@b.co');
    expect(isUUID(r.session.user.id)).toBe(true);
    expect(parseAuthHash('#team=RFT-123')).toBeNull();
    expect(parseAuthHash('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired').error).toMatch(/expired/);
  });
  it('sends a magic link with the redirect and rejects bad emails', async () => {
    const fake = createFakeV2(); const { auth } = client(fake);
    await auth.sendMagicLink(' Coach@Example.com ', 'https://app.example/race/');
    expect(fake.lastLink).toEqual({ email: 'coach@example.com', redirectTo: 'https://app.example/race/' });
    await expect(auth.sendMagicLink('nope', '')).rejects.toMatchObject({ kind: 'rejected' });
    fake.setOffline(true);
    await expect(auth.sendMagicLink('a@b.co', '')).rejects.toMatchObject({ kind: 'offline' });
  });
  it('persists the session, refreshes an expiring token once, and signs out', async () => {
    const fake = createFakeV2();
    fake.setTokenTtl(30); // inside the refresh margin
    const { auth, storage } = client(fake, 'a@b.co');
    expect(storage.getItem('race-fueling-tracker-auth')).toContain('refreshToken');
    fake.setTokenTtl(3600);
    const [t1, t2] = await Promise.all([auth.accessToken(), auth.accessToken()]);
    expect(t1).toBe(t2);
    expect(decodeJwt(t1).exp * 1000).toBeGreaterThan(Date.now() + 600_000);
    await auth.signOut();
    expect(auth.getSession()).toBeNull();
    expect(storage.getItem('race-fueling-tracker-auth')).toBeNull();
  });
  it('keeps the session when refresh fails offline, drops it when the refresh token is refused', async () => {
    const fake = createFakeV2(); fake.setTokenTtl(30);
    const { auth } = client(fake, 'a@b.co');
    fake.setOffline(true);
    await expect(auth.accessToken()).rejects.toMatchObject({ kind: 'offline' });
    expect(auth.getSession()).not.toBeNull();
    fake.setOffline(false);
    auth.getSession().refreshToken = 'revoked';
    await expect(auth.accessToken()).rejects.toMatchObject({ kind: 'auth' });
    expect(auth.getSession()).toBeNull();
  });
});

describe('row mapping', () => {
  it('round-trips app data through rows', () => {
    let d = normalizeData(seedData('2026-10-13'));
    const a = d.athletes[0];
    d = ops.setHydrationTarget(d, a.id, { fluidMl: 500, sodiumMg: 300, note: 'x' });
    d = ops.addHydration(d, { athleteId: a.id, date: '2026-10-13', time: '08:00', waterMl: 300, sportsDrinkMl: 0, notes: '' });
    d = normalizeData(d);
    const { rows, invalid } = splitData(d, { squadId: uid(), rows: {} });
    expect(invalid).toEqual([]);
    const back = normalizeData({ ...assembleData(rows), preferences: d.preferences });
    expect(back.athletes).toEqual(d.athletes);
    expect(back.foods).toEqual(d.foods);
    expect(back.racePlans).toEqual(d.racePlans);
    expect(back.hydration).toEqual(d.hydration);
    expect(back.hydrationTargets).toEqual(d.hydrationTargets);
  });
  it('lists records that cannot be stored instead of sending them', () => {
    const d = normalizeData(seedData('2026-10-13'));
    d.foods[0].id = 'id-legacy-1';
    const { rows, invalid } = splitData(d, { squadId: uid(), rows: {} });
    expect(invalid[0]).toMatch(/food/);
    expect(Object.keys(rows.foods)).toHaveLength(d.foods.length - 1);
  });
});

describe('squad flow end to end (fake Supabase)', () => {
  async function setupSquad() {
    const fake = createFakeV2();
    const coach = client(fake, 'coach@x.co');
    const squadId = await coach.api.createSquad('Team A', 'Coach');
    const [m] = await coach.api.memberships();
    expect(await coach.api.memberships()).toHaveLength(1);
    expect(m).toMatchObject({ squadId, role: 'admin', squadName: 'Team A' }); // the creator is the squad's admin
    const cd = device(coach, m);
    cd.data = ops.saveFood(cd.data, { id: uid(), name: 'Rice', category: 'Other', servingSize: 100, servingUnit: 'g', carbs: 28, protein: 2, fat: 0, kcal: 130, sodiumMg: '', fluidMl: '', isEstimate: false });
    cd.data = ops.addAthlete(cd.data, { name: 'Ann', weightKg: 60 }, '2026-10-01');
    cd.data = ops.addAthlete(cd.data, { name: 'Bo', weightKg: 70 }, '2026-10-01');
    await cd.sync();
    return { fake, coach, cd, squadId };
  }
  async function joinAthlete(fake, coach, cd, name, email) {
    const a = cd.data.athletes.find((x) => x.name === name);
    const token = await coach.api.createInvite(a.id);
    const ath = client(fake, email);
    const joined = await ath.api.acceptInvite(token, name);
    expect(joined.athleteId).toBe(a.id);
    const [m] = await ath.api.memberships();
    return { a, token, ath, ad: device(ath, m) };
  }

  it('coach data reaches the database with real UUIDs, and an invite is single-use', async () => {
    const { fake, coach, cd } = await setupSquad();
    expect(fake.tables.athletes.size).toBe(2);
    expect(fake.tables.race_plans.size).toBe(2);
    expect(fake.tables.weights.size).toBe(2);
    const { a, token } = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co');
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(client(fake, 'eve@x.co').api.acceptInvite(token)).rejects.toMatchObject({ kind: 'rejected' });
  });

  it('athlete sees only their own data, can log and change weight; targets stay read-only', async () => {
    const { fake, coach, cd } = await setupSquad();
    const { a, ad } = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co');
    await ad.sync();
    expect(ad.data.athletes.map((x) => x.name)).toEqual(['Ann']);
    expect(ad.data.foods.length).toBe(cd.data.foods.length);
    expect(ad.data.athletes[0].weightKg).toBe(60);

    // athlete logs food + a new weight, and tries to change their own target
    const food = ad.data.foods[0] ?? null;
    if (food) ad.data = ops.addEntry(ad.data, ops.makeEntry(food, { athleteId: a.id, date: '2026-10-13', meal: 'lunch', amount: food.servingSize }));
    ad.data = ops.updateAthlete(ad.data, a.id, { ...ad.data.athletes[0], weightKg: 61 }, '2026-10-13');
    ad.data = { ...ad.data, athletes: ad.data.athletes.map((x) => ({ ...x, dailyCarbGPerKg: 99 })) };
    const r = await ad.sync();
    expect(r.errors).toEqual([]);
    expect(ad.data.athletes[0].dailyCarbGPerKg).toBe(5); // reverted: coach targets are read-only
    expect(ad.data.athletes[0].weightKg).toBe(61);
    expect(fake.log.rest.filter((l) => l.startsWith('POST rft_athletes'))).toHaveLength(1); // only the coach's first push

    await cd.sync();
    const ann = cd.data.athletes.find((x) => x.name === 'Ann');
    expect(ann.weightKg).toBe(61);
    expect(ann.dailyCarbGPerKg).toBe(5);
    expect(cd.data.diary.length).toBe(food ? 1 : 0);
  });

  it('the coach cannot change what the athlete owns, and an athlete cannot see another athlete', async () => {
    const { fake, coach, cd } = await setupSquad();
    const ann = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co');
    const bo = await joinAthlete(fake, coach, cd, 'Bo', 'bo@x.co');
    await ann.ad.sync(); await bo.ad.sync();
    const food = ann.ad.data.foods[0];
    ann.ad.data = ops.addEntry(ann.ad.data, ops.makeEntry(food, { athleteId: ann.a.id, date: '2026-10-13', meal: 'lunch', amount: food.servingSize }));
    await ann.ad.sync();
    await bo.ad.sync();
    expect(bo.ad.data.diary).toEqual([]);
    expect(bo.ad.data.athletes.map((x) => x.name)).toEqual(['Bo']);
    // coach deletes Ann's diary locally: that is not sent (read-only), it comes back
    await cd.sync();
    expect(cd.data.diary).toHaveLength(1);
    cd.data = { ...cd.data, diary: [] };
    const r = await cd.sync();
    expect(r.errors).toEqual([]);
    expect(cd.data.diary).toHaveLength(1);
    expect(fake.tables.log_entries.size).toBe(1);
  });

  it('syncs sweat tests: the athlete writes them, the coach reads them', async () => {
    const { fake, coach, cd } = await setupSquad();
    const { a, ad } = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co');
    await ad.sync();
    ad.data = addSweatTest(ad.data, { athleteId: a.id, date: '2026-10-10', sport: 'Run', weightBeforeKg: 60, weightAfterKg: 59, fluidMl: 300, urineMl: 0, durationMin: 60 });
    expect(ad.data.sweatTests).toHaveLength(1);
    const r = await ad.sync();
    expect(r.errors).toEqual([]);
    expect(fake.tables.sweat_tests.size).toBe(1);
    expect(isUUID([...fake.tables.sweat_tests.keys()][0])).toBe(true);
    await cd.sync();
    expect(cd.data.sweatTests).toHaveLength(1);
    expect(cd.data.sweatTests[0]).toEqual(ad.data.sweatTests[0]);
    cd.data = { ...cd.data, sweatTests: [] }; // read-only for the coach: comes back
    await cd.sync();
    expect(cd.data.sweatTests).toHaveLength(1);
  });

  it('an admin invites a second coach who can work on the same squad; coaches cannot manage coaches', async () => {
    const { fake, coach, cd, squadId } = await setupSquad();
    const token = await coach.api.createCoachInvite(squadId);
    const c2 = client(fake, 'coach2@x.co');
    const joined = await c2.api.acceptInvite(token, 'Coach Two');
    expect(joined).toEqual({ squadId, athleteId: null });
    const [m2] = await c2.api.memberships();
    expect(m2).toMatchObject({ role: 'coach', athleteId: null, squadName: 'Team A' });
    await expect(client(fake, 'eve@x.co').api.acceptInvite(token)).rejects.toMatchObject({ kind: 'rejected' }); // single use

    const d2 = device(c2, m2);
    await d2.sync();
    expect(d2.data.athletes.map((a) => a.name).sort()).toEqual(['Ann', 'Bo']);
    // the second coach edits a target; the admin gets it
    d2.data = ops.updateAthlete(d2.data, d2.data.athletes[0].id, { ...d2.data.athletes[0], notes: 'from coach two' });
    expect((await d2.sync()).errors).toEqual([]);
    await cd.sync();
    expect(cd.data.athletes.some((a) => a.notes === 'from coach two')).toBe(true);

    const members = await c2.api.listMembers(squadId);
    expect(members.map((x) => x.role).sort()).toEqual(['admin', 'coach']);
    expect(members.find((x) => x.role === 'admin').email).toBe('coach@x.co');
    await expect(c2.api.createCoachInvite(squadId)).rejects.toMatchObject({ kind: 'rejected' });
    const adminId = members.find((x) => x.role === 'admin').userId;
    await expect(c2.api.setMemberRole(squadId, adminId, 'coach')).rejects.toMatchObject({ kind: 'rejected' });
    await expect(c2.api.removeMember(squadId, adminId)).rejects.toMatchObject({ kind: 'rejected' });
  });

  it('admins promote, demote and remove; the last admin stays; athletes are never promoted', async () => {
    const { fake, coach, cd, squadId } = await setupSquad();
    const c2 = client(fake, 'coach2@x.co');
    await c2.api.acceptInvite(await coach.api.createCoachInvite(squadId));
    const ids = Object.fromEntries((await coach.api.listMembers(squadId)).map((x) => [x.email, x.userId]));
    await expect(coach.api.setMemberRole(squadId, ids['coach@x.co'], 'coach')).rejects.toThrow(/at least one admin/);
    await expect(coach.api.removeMember(squadId, ids['coach@x.co'])).rejects.toThrow(/at least one admin/);
    await coach.api.setMemberRole(squadId, ids['coach2@x.co'], 'admin');
    expect((await c2.api.memberships())[0].role).toBe('admin');
    await coach.api.setMemberRole(squadId, ids['coach@x.co'], 'coach'); // two admins: one may step down
    await expect(coach.api.createCoachInvite(squadId)).rejects.toMatchObject({ kind: 'rejected' });

    const { ath } = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co'); // a plain coach can still invite athletes
    const annId = ath.auth.getSession().user.id;
    await expect(c2.api.setMemberRole(squadId, annId, 'coach')).rejects.toThrow(/only a coach or admin/);
    await expect(ath.api.setMemberRole(squadId, annId, 'admin')).rejects.toMatchObject({ kind: 'rejected' });
    await expect(ath.api.listMembers(squadId)).rejects.toMatchObject({ kind: 'rejected' });
    await c2.api.removeMember(squadId, ids['coach@x.co']); // admin removes a coach
    expect(await coach.api.memberships()).toEqual([]);
  });

  it('keeps edits queued while offline and sends them when back online', async () => {
    const { fake, coach, cd } = await setupSquad();
    const { a, ad } = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co');
    await ad.sync();
    fake.setOffline(true);
    const food = ad.data.foods[0];
    ad.data = ops.addEntry(ad.data, ops.makeEntry(food, { athleteId: a.id, date: '2026-10-13', meal: 'lunch', amount: food.servingSize }));
    await expect(ad.sync()).rejects.toMatchObject({ kind: 'offline' });
    expect(ad.pending()).toBe(1);
    // reload: the cache round-trips through JSON like localStorage
    ad.data = normalizeData(JSON.parse(JSON.stringify(ad.data)));
    ad.state = JSON.parse(JSON.stringify(ad.state));
    expect(ad.pending()).toBe(1);
    fake.setOffline(false);
    await ad.sync();
    expect(ad.pending()).toBe(0);
    expect(fake.tables.log_entries.size).toBe(1);
    ad.data = ops.deleteEntry(ad.data, ad.data.diary[0].id);
    await ad.sync();
    expect([...fake.tables.log_entries.values()][0].deleted).toBe(true);
    expect(ad.data.diary).toEqual([]);
  });

  it("does not lose an edit made while a sync is in flight", async () => {
    const { fake, coach, cd } = await setupSquad();
    const { a, ad, ath } = await joinAthlete(fake, coach, cd, 'Ann', 'ann@x.co');
    await ad.sync();
    const food = ad.data.foods[0];
    const snapshot = ad.data;
    const p = syncOnce({ api: ath.api, state: ad.state, data: snapshot });
    // edit while the request is running
    ad.data = ops.addEntry(ad.data, ops.makeEntry(food, { athleteId: a.id, date: '2026-10-14', meal: 'dinner', amount: food.servingSize }));
    const r = await p;
    ad.state = r.state;
    ad.data = normalizeData(applyResult(ad.data, r, ad.data.preferences));
    expect(ad.data.diary).toHaveLength(1);
    expect(ad.pending()).toBe(1);
  });

  it('one refused row does not block the others', async () => {
    const { fake, cd, coach } = await setupSquad();
    const bad = { ...cd.data.foods[0], id: uid(), name: 'Weird' };
    cd.data = { ...cd.data, foods: [...cd.data.foods, bad, { ...bad, id: uid(), name: 'Fine' }] };
    const real = fake.fetchImpl;
    let n = 0;
    // refuse any batch containing "Weird" as the real server would refuse a bad row
    const patched = { ...fake, fetchImpl: async (u, i) => (i?.body?.includes('"Weird"') && u.includes('rft_foods') && ++n ? { ok: false, status: 400, json: async () => ({ message: 'rejected' }), text: async () => '' } : real(u, i)) };
    const api = createSquadApi({ url: URL_, key: 'anon-key', auth: coach.auth, fetchImpl: patched.fetchImpl });
    const r = await syncOnce({ api, state: cd.state, data: cd.data });
    expect(r.errors.length).toBe(1);
    expect(r.pending).toBe(1);
    expect([...fake.tables.foods.values()].some((f) => f.data.name === 'Fine')).toBe(true);
  });
});

