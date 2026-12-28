// PostgREST client for the schema-v2 tables and RPCs, authenticated as the signed-in user.
// Only the public (anon / publishable) key is used; every request carries the user's JWT
// and Row Level Security decides what comes back or is accepted.
import { SyncError } from './sync.js';

export const TABLE_PK = {
  athletes: ['id'], foods: ['id'], day_plans: ['athlete_id', 'day'], race_plans: ['athlete_id'],
  race_actuals: ['athlete_id'], log_entries: ['id'], sweat_tests: ['id'], hydration: ['athlete_id', 'day'], weights: ['athlete_id', 'day'],
};
const PAGE = 1000;
const BATCH = 200;

export function createSquadApi({ url, key, auth, fetchImpl = (...a) => globalThis.fetch(...a) }) {
  if (!url || !key) throw new SyncError('config', 'Supabase is not configured.');
  const base = `${url.replace(/\/+$/, '')}/rest/v1`;

  async function request(path, { method = 'GET', body, headers = {} } = {}, retried = false) {
    const token = await auth.accessToken();
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new SyncError('offline', 'Cannot reach Supabase (offline?).'); }
    if (res.status === 401 && !retried) { await auth.refresh(); return request(path, { method, body, headers }, true); }
    if (!res.ok) {
      let j = null;
      try { j = await res.json(); } catch { /* ignore */ }
      const msg = j?.message ?? `${res.status}`;
      const kind = res.status === 401 ? 'auth'
        : res.status === 403 || j?.code === '42501' ? 'forbidden'
        : res.status >= 500 ? 'server'
        : 'rejected'; // 400 / 404 / 409 / 422 and the like: the request itself is wrong
      throw new SyncError(kind, msg);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  const rpc = (fn, args) => request(`/rpc/${fn}`, { method: 'POST', body: args });

  return {
    /** The signed-in user's squad memberships, with squad names. */
    // A coach can also read their athletes' membership rows, so ask for the signed-in user's own.
    async memberships() {
      const me = auth.getSession()?.user.id;
      if (!me) throw new SyncError('auth', 'Not signed in.');
      const rows = await request(`/rft_members?select=squad_id,role,athlete_id,display_name&user_id=eq.${me}&order=created_at`);
      if (!rows?.length) return [];
      const ids = rows.map((r) => r.squad_id).join(',');
      const squads = await request(`/rft_squads?select=id,name&id=in.(${ids})`);
      const names = new Map((squads ?? []).map((s) => [s.id, s.name]));
      return rows.map((r) => ({ squadId: r.squad_id, role: r.role, athleteId: r.athlete_id ?? null, displayName: r.display_name ?? '', squadName: names.get(r.squad_id) ?? '' }));
    },
    /** Is the signed-in user the platform owner? (Only ever answers about the caller.) */
    async isPlatformAdmin() { return (await rpc('rft_is_platform_admin', {})) === true; },
    /** Platform owner: every squad with member and athlete counts. */
    async platformSquads() {
      const rows = await rpc('rft_platform_squads', {});
      return (rows ?? []).map((r) => ({ squadId: r.out_squad_id, name: r.out_name, members: Number(r.out_member_count), athletes: Number(r.out_athlete_count) }));
    },
    createSquad: (name, displayName) => rpc('rft_create_squad', { p_name: name, p_display_name: displayName || null }),
    createCoachInvite: (squadId) => rpc('rft_create_coach_invite', { p_squad: squadId }),
    async listMembers(squadId) {
      const rows = await rpc('rft_list_members', { p_squad: squadId });
      return (rows ?? []).map((r) => ({ userId: r.out_user_id, role: r.out_role, athleteId: r.out_athlete_id ?? null, displayName: r.out_display_name ?? '', email: r.out_email ?? '' }));
    },
    setMemberRole: (squadId, userId, role) => rpc('rft_set_member_role', { p_squad: squadId, p_user: userId, p_role: role }),
    removeMember: (squadId, userId) => rpc('rft_remove_member', { p_squad: squadId, p_user: userId }),
    createInvite: (athleteId) => rpc('rft_create_invite', { p_athlete: athleteId }),
    async acceptInvite(token, displayName) {
      const r = await rpc('rft_accept_invite', { p_token: token, p_display_name: displayName || null });
      const row = Array.isArray(r) ? r[0] : r;
      return { squadId: row?.out_squad_id, athleteId: row?.out_athlete_id };
    },

    /** All visible rows of a table (paged). */
    // athleteIds narrows a per-athlete table (the platform owner can read every squad, so they must ask for one).
    async select(table, { squadId, athleteIds } = {}) {
      const out = [];
      const order = TABLE_PK[table].join(',');
      for (let offset = 0; ; offset += PAGE) {
        const q = `select=*${squadId ? `&squad_id=eq.${squadId}` : ''}${athleteIds ? `&athlete_id=in.(${athleteIds.join(',')})` : ''}&order=${order}&limit=${PAGE}&offset=${offset}`;
        const rows = await request(`/rft_${table}?${q}`);
        out.push(...(rows ?? []));
        if (!rows || rows.length < PAGE) return out;
      }
    },
    /** Insert-or-update rows by primary key. */
    async upsert(table, rows) {
      for (let i = 0; i < rows.length; i += BATCH) {
        await request(`/rft_${table}?on_conflict=${TABLE_PK[table].join(',')}`, {
          method: 'POST', body: rows.slice(i, i + BATCH),
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        });
      }
    },
  };
}
