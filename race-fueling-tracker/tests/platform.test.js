import { describe, it, expect } from 'vitest';
import { createAuth } from '../src/lib/auth.js';
import { createSquadApi } from '../src/lib/squadApi.js';
import { syncOnce, applyResult, pendingCount, emptyBase } from '../src/lib/v2sync.js';
import { writableTables } from '../src/lib/v2model.js';
import { normalizeData, emptyData } from '../src/lib/storage.js';
import * as ops from '../src/lib/ops.js';
import { macroTargets } from '../src/lib/calc.js';
import { roleLine, roleBadge, OWNER_VISIBILITY_NOTE } from '../src/lib/roles.js';
import { createFakeV2 } from './fakeSupabaseV2.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const URL_ = 'https://x.supabase.co';
const TODAY = '2026-10-13';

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
  d.pending = () => pendingCount(d.state, d.data);
  return d;
}

/** Two squads. Squad A has an athlete (Ann, protein target set) who has logged food; squad B has Bob. */
async function world() {
  const fake = createFakeV2();
  const coachA = client(fake, 'coach-a@x.co');
  await coachA.api.createSquad('Squad A', 'Coach A');
  const dA = device(coachA, (await coachA.api.memberships())[0]);
  dA.data = ops.addAthlete(dA.data, { name: 'Ann', weightKg: 60 }, '2026-10-01');
  const ann = dA.data.athletes[0];
  dA.data = ops.updateAthlete(dA.data, ann.id, { ...ann, proteinGPerKg: 1.7 }, TODAY);
  dA.data = ops.saveFood(dA.data, { name: 'Rice', servingSize: 100, servingUnit: 'g', carbs: 28, protein: 2, fat: 0, kcal: 130 });
  await dA.sync();
  const athA = client(fake, 'ann@x.co');
  await athA.api.acceptInvite(await coachA.api.createInvite(ann.id), 'Ann');
  const dAnn = device(athA, (await athA.api.memberships())[0]);
  await dAnn.sync();
  dAnn.data = ops.addEntry(dAnn.data, ops.makeEntry(dAnn.data.foods[0], { athleteId: ann.id, date: TODAY, meal: 'lunch', amount: 150 }));
  await dAnn.sync();

  const coachB = client(fake, 'coach-b@x.co');
  await coachB.api.createSquad('Squad B', 'Coach B');
  const dB = device(coachB, (await coachB.api.memberships())[0]);
  dB.data = ops.addAthlete(dB.data, { name: 'Bob', weightKg: 80 }, '2026-10-01');
  await dB.sync();
  return { fake, coachA, coachB, ann, dA, dAnn, dB };
}

describe('platform owner (read only)', () => {
  it('is only the owner: others are told no, and the list is closed to them', async () => {
    const { fake, coachA } = await world();
    expect(await coachA.api.isPlatformAdmin()).toBe(false);
    await expect(coachA.api.platformSquads()).rejects.toMatchObject({ kind: 'rejected' });
    const owner = client(fake, 'owner@x.co');
    expect(await owner.api.isPlatformAdmin()).toBe(false);
    fake.makeOwner('owner@x.co');
    expect(await owner.api.isPlatformAdmin()).toBe(true);
  });

  it('lists every squad with member and athlete counts', async () => {
    const { fake } = await world();
    const owner = client(fake, 'owner@x.co');
    fake.makeOwner('owner@x.co');
    const list = await owner.api.platformSquads();
    expect(list.map((s) => [s.name, s.members, s.athletes]).sort()).toEqual([['Squad A', 2, 1], ['Squad B', 1, 1]]);
  });

  it('shows a squad\'s athletes, targets, foods and logs, and only that squad', async () => {
    const { fake, ann } = await world();
    const owner = client(fake, 'owner@x.co');
    fake.makeOwner('owner@x.co');
    const [a, b] = (await owner.api.platformSquads()).sort((x, y) => x.name.localeCompare(y.name));
    const view = device(owner, { squadId: a.squadId, role: 'viewer', athleteId: null });
    await view.sync();
    expect(view.data.athletes.map((x) => x.name)).toEqual(['Ann']);
    expect(macroTargets(view.data.athletes[0], TODAY).map((m) => [m.key, m.targetG])).toEqual([['protein', 102]]);
    expect(view.data.foods.map((f) => f.name)).toContain('Rice');
    expect(view.data.diary.filter((e) => e.athleteId === ann.id)).toHaveLength(1);
    const other = device(owner, { squadId: b.squadId, role: 'viewer', athleteId: null });
    await other.sync();
    expect(other.data.athletes.map((x) => x.name)).toEqual(['Bob']);
    expect(other.data.diary).toHaveLength(0);
  });

  it('writes nothing: a viewer never sends rows, and the server would refuse them anyway', async () => {
    const { fake, ann } = await world();
    const owner = client(fake, 'owner@x.co');
    fake.makeOwner('owner@x.co');
    const [a] = (await owner.api.platformSquads()).sort((x, y) => x.name.localeCompare(y.name));
    expect(writableTables('viewer')).toEqual([]);
    const view = device(owner, { squadId: a.squadId, role: 'viewer', athleteId: null });
    await view.sync();
    const before = JSON.stringify([...fake.tables.athletes.values()]) + JSON.stringify([...fake.tables.log_entries.values()]);
    // local edits (e.g. a stray click) are not queued and are replaced by the server copy on the next refresh
    view.data = ops.updateAthlete(view.data, ann.id, { ...view.data.athletes[0], proteinGPerKg: 4, name: 'Hacked' }, TODAY);
    view.data = ops.addEntry(view.data, ops.makeEntry(view.data.foods[0], { athleteId: ann.id, date: TODAY, meal: 'dinner', amount: 100 }));
    expect(view.pending()).toBe(0);
    const r = await view.sync();
    expect(r.pushed).toBe(0);
    expect(view.data.athletes[0]).toMatchObject({ name: 'Ann', proteinGPerKg: 1.7 });
    expect(JSON.stringify([...fake.tables.athletes.values()]) + JSON.stringify([...fake.tables.log_entries.values()])).toBe(before);
    // and a direct write from the owner is refused by the server
    await expect(owner.api.upsert('athletes', [{ id: ann.id, squad_id: a.squadId, data: { name: 'Hacked' }, deleted: false }])).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(owner.api.upsert('log_entries', [{ id: '00000000-0000-4000-8000-000000000001', athlete_id: ann.id, day: TODAY, data: {}, deleted: false }])).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('can list a squad\'s members with emails, but cannot manage them', async () => {
    const { fake } = await world();
    const owner = client(fake, 'owner@x.co');
    fake.makeOwner('owner@x.co');
    const [a] = (await owner.api.platformSquads()).sort((x, y) => x.name.localeCompare(y.name));
    const members = await owner.api.listMembers(a.squadId);
    expect(members.map((m) => m.email).sort()).toEqual(['ann@x.co', 'coach-a@x.co']);
    await expect(owner.api.createCoachInvite(a.squadId)).rejects.toThrow();
    await expect(owner.api.removeMember(a.squadId, members[0].userId)).rejects.toThrow();
    await expect(owner.api.setMemberRole(a.squadId, members[0].userId, 'admin')).rejects.toThrow();
  });

  it('leaves everyone else as they were: a coach still sees only their own squad', async () => {
    const { fake, coachB } = await world();
    fake.makeOwner('owner@x.co');
    const dB = device(coachB, (await coachB.api.memberships())[0]);
    await dB.sync();
    expect(dB.data.athletes.map((x) => x.name)).toEqual(['Bob']);
  });

  it('is explained in the app: role text and the note athletes see', () => {
    const session = { user: { email: 'o@x.co' } };
    const member = { role: 'viewer', squadName: 'Squad A' };
    expect(roleLine(session, member)).toBe('Role: Platform owner, viewing Squad A (read only)');
    expect(roleBadge(session, member)).toEqual({ text: 'Owner', kind: 'viewer' });
    expect(OWNER_VISIBILITY_NOTE).toMatch(/platform owner can view/i);
    expect(OWNER_VISIBILITY_NOTE).toMatch(/read only/i);
  });
});
