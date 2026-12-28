// In-memory stand-in for Supabase Auth + the schema-v2 tables, RPCs and their access rules
// (a hand-written approximation of supabase/schema-v2.sql; the real rules are tested by npm run test:rls).
import { createHash, randomUUID } from 'node:crypto';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PK = { athletes: ['id'], foods: ['id'], day_plans: ['athlete_id', 'day'], race_plans: ['athlete_id'], race_actuals: ['athlete_id'], log_entries: ['id'], hydration: ['athlete_id', 'day'], sweat_tests: ['id'], weights: ['athlete_id', 'day'] };
const COACH_W = ['athletes', 'foods', 'day_plans', 'race_plans', 'weights'];
const ATH_W = ['race_actuals', 'log_entries', 'hydration', 'sweat_tests', 'weights'];
const KEY = 'anon-key';

export function createFakeV2() {
  const users = new Map(); // email -> id
  const accounts = new Map(); // email -> { password, confirmed } for password sign-ups
  const opts = { confirmEmail: false };
  const refresh = new Map(); // refresh token -> user
  const squads = new Map(); const members = []; const invites = []; const tables = {};
  for (const t of Object.keys(PK)) tables[t] = new Map();
  let offline = false; let tokenTtl = 3600; let seq = 0; let clock = 0;
  const log = { rest: [] };
  const key = (t, r) => PK[t].map((c) => r[c]).join('|');
  const issue = (email) => {
    if (!users.has(email)) users.set(email, randomUUID());
    const id = users.get(email);
    const now = Math.floor(Date.now() / 1000);
    const access = `${b64({ alg: 'HS256' })}.${b64({ sub: id, email, exp: now + tokenTtl })}.sig`;
    const rt = `rt-${++seq}`;
    refresh.set(rt, email);
    return { access_token: access, refresh_token: rt, expires_in: tokenTtl, token_type: 'bearer' };
  };
  const uidOf = (token) => {
    try { const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); return c.exp * 1000 > Date.now() ? c.sub : null; } catch { return null; }
  };
  const res = (status, v) => ({ ok: status < 400, status, json: async () => v, text: async () => (v === undefined ? '' : JSON.stringify(v)) });
  const isCoach = (u, sq) => members.some((m) => m.user === u && m.squad === sq && (m.role === 'coach' || m.role === 'admin'));
  const isAdmin = (u, sq) => members.some((m) => m.user === u && m.squad === sq && m.role === 'admin');
  const roleOf = (u, sq) => members.find((m) => m.user === u && m.squad === sq)?.role ?? null;
  const admins = (sq) => members.filter((m) => m.squad === sq && m.role === 'admin');
  const isMember = (u, sq) => members.some((m) => m.user === u && m.squad === sq);
  const isMe = (u, aid) => members.some((m) => m.user === u && m.athlete === aid);
  const squadOf = (aid) => tables.athletes.get(aid)?.squad_id;
  const canRead = (u, aid) => isMe(u, aid) || isCoach(u, squadOf(aid));
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  const hasUnique = (r) => r.deleted === undefined || typeof r.deleted === 'boolean';

  const owners = new Set(); // user ids of platform admins (added by the test, like the SQL Editor statement)
  const isOwner = (u) => owners.has(u);
  const visible = (u, t, r) => isOwner(u) || (t === 'athletes' ? isCoach(u, r.squad_id) || isMe(u, r.id) : t === 'foods' ? isMember(u, r.squad_id) : canRead(u, r.athlete_id));

  async function fetchImpl(url, init = {}) {
    if (offline) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const h = init.headers ?? {};
    if (h.apikey !== KEY) return res(401, { message: 'Invalid API key' });
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (u.pathname.startsWith('/auth/v1/')) {
      const p = u.pathname.slice(9);
      fake.authCalls.push(`${init.method ?? 'GET'} ${p}`);
      if (p === 'otp') { fake.lastLink = { email: body.email, redirectTo: u.searchParams.get('redirect_to') }; return res(200, {}); }
      const authErr = (status, error_code, msg) => res(status, { code: status, error_code, msg });
      if (p === 'signup') {
        if (typeof body.password !== 'string' || body.password.length < 6) return authErr(422, 'weak_password', 'Password should be at least 6 characters.');
        if (accounts.has(body.email)) return opts.confirmEmail ? res(200, { id: users.get(body.email), email: body.email }) : authErr(422, 'user_already_exists', 'User already registered');
        accounts.set(body.email, { password: body.password, confirmed: !opts.confirmEmail });
        users.set(body.email, users.get(body.email) ?? randomUUID());
        fake.signupRedirect = u.searchParams.get('redirect_to');
        return opts.confirmEmail ? res(200, { id: users.get(body.email), email: body.email, confirmation_sent_at: 'now' }) : res(200, issue(body.email));
      }
      if (p === 'recover') { fake.lastReset = { email: body.email, redirectTo: u.searchParams.get('redirect_to') }; return res(200, {}); }
      if (p === 'user' && init.method === 'PUT') {
        const uid = uidOf((h.Authorization ?? '').slice(7));
        const email = [...users].find(([, id]) => id === uid)?.[0];
        if (!uid || !email) return authErr(401, 'bad_jwt', 'invalid JWT');
        if (body.password.length < 6) return authErr(422, 'weak_password', 'Password should be at least 6 characters.');
        accounts.set(email, { password: body.password, confirmed: true });
        return res(200, { id: uid, email });
      }
      if (p === 'token' && u.searchParams.get('grant_type') === 'password') {
        const a = accounts.get(body.email);
        if (!a || a.password !== body.password) return authErr(400, 'invalid_credentials', 'Invalid login credentials');
        if (!a.confirmed) return authErr(400, 'email_not_confirmed', 'Email not confirmed');
        return res(200, issue(body.email));
      }
      if (p === 'token') {
        const email = refresh.get(body.refresh_token);
        if (!email) return res(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
        refresh.delete(body.refresh_token);
        return res(200, issue(email));
      }
      if (p === 'logout') return res(204);
      return res(404, {});
    }
    const user = (h.Authorization ?? '').startsWith('Bearer ') ? uidOf(h.Authorization.slice(7)) : null;
    if (!user) return res(401, { message: 'JWT expired' });
    const path = u.pathname.replace('/rest/v1/', '');
    log.rest.push(`${init.method ?? 'GET'} ${path}`);

    if (path.startsWith('rpc/')) {
      const fn = path.slice(4);
      if (fn === 'rft_create_squad') {
        const id = randomUUID(); squads.set(id, { id, name: body.p_name });
        members.push({ squad: id, user, role: 'admin', athlete: null, display_name: body.p_display_name, created_at: ++clock });
        return res(200, id);
      }
      if (fn === 'rft_create_invite') {
        const sq = squadOf(body.p_athlete);
        if (!sq || !isCoach(user, sq)) return res(400, { message: 'not allowed' });
        if (members.some((m) => m.athlete === body.p_athlete)) return res(400, { message: 'this athlete already has a login' });
        const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
        invites.splice(0, invites.length, ...invites.filter((i) => !(i.athlete === body.p_athlete && !i.used)));
        invites.push({ squad: sq, athlete: body.p_athlete, role: 'athlete', hash: sha(token), used: false });
        return res(200, token);
      }
      if (fn === 'rft_create_coach_invite') {
        if (!isAdmin(user, body.p_squad)) return res(400, { message: 'not allowed' });
        const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
        invites.push({ squad: body.p_squad, athlete: null, role: 'coach', hash: sha(token), used: false });
        return res(200, token);
      }
      if (fn === 'rft_is_platform_admin') return res(200, isOwner(user));
      if (fn === 'rft_platform_squads') {
        if (!isOwner(user)) return res(400, { message: 'not allowed' });
        return res(200, [...squads.values()].map((s) => ({ out_squad_id: s.id, out_name: s.name, out_member_count: members.filter((m) => m.squad === s.id).length, out_athlete_count: [...tables.athletes.values()].filter((a) => a.squad_id === s.id && !a.deleted).length })));
      }
      if (fn === 'rft_list_members') {
        if (!isCoach(user, body.p_squad) && !isOwner(user)) return res(400, { message: 'not allowed' });
        return res(200, members.filter((m) => m.squad === body.p_squad).map((m) => ({ out_user_id: m.user, out_role: m.role, out_athlete_id: m.athlete, out_display_name: m.display_name, out_email: [...users].find(([, id]) => id === m.user)?.[0] ?? null })));
      }
      if (fn === 'rft_set_member_role') {
        const cur = roleOf(body.p_user, body.p_squad);
        if (!isAdmin(user, body.p_squad)) return res(400, { message: 'not allowed' });
        if (!['admin', 'coach'].includes(body.p_role)) return res(400, { message: 'role must be admin or coach' });
        if (!cur || cur === 'athlete') return res(400, { message: 'only a coach or admin can change role' });
        if (cur === 'admin' && body.p_role === 'coach' && admins(body.p_squad).length < 2) return res(400, { message: 'a squad must keep at least one admin' });
        members.find((m) => m.user === body.p_user && m.squad === body.p_squad).role = body.p_role;
        return res(200, null);
      }
      if (fn === 'rft_remove_member') {
        const me = roleOf(user, body.p_squad); const target = roleOf(body.p_user, body.p_squad);
        const ok = me && target && (me === 'admin' || (me === 'coach' && (target === 'athlete' || body.p_user === user)) || (me === 'athlete' && body.p_user === user));
        if (!ok) return res(400, { message: 'not allowed' });
        if (target === 'admin' && admins(body.p_squad).length < 2) return res(400, { message: 'a squad must keep at least one admin' });
        members.splice(members.findIndex((m) => m.user === body.p_user && m.squad === body.p_squad), 1);
        return res(200, null);
      }
      if (fn === 'rft_accept_invite') {
        const inv = invites.find((i) => i.hash === sha(String(body.p_token).trim()) && !i.used);
        if (!inv || (inv.role === 'athlete' && members.some((m) => m.athlete === inv.athlete)) || members.some((m) => m.squad === inv.squad && m.user === user)) return res(400, { message: 'invalid or expired invite' });
        members.push({ squad: inv.squad, user, role: inv.role, athlete: inv.athlete, display_name: body.p_display_name, created_at: ++clock });
        inv.used = true;
        return res(200, [{ out_squad_id: inv.squad, out_athlete_id: inv.athlete }]);
      }
      return res(404, {});
    }
    if (path === 'rft_members') {
      const mine = members.filter((m) => m.user === user || isCoach(user, m.squad));
      const only = u.searchParams.get('user_id')?.replace('eq.', '');
      return res(200, mine.filter((m) => !only || m.user === only).map((m) => ({ squad_id: m.squad, role: m.role, athlete_id: m.athlete, display_name: m.display_name })));
    }
    if (path === 'rft_squads') {
      const ids = (u.searchParams.get('id') ?? '').replace(/^in\.\(|\)$/g, '').split(',');
      return res(200, [...squads.values()].filter((s) => ids.includes(s.id) && isMember(user, s.id)));
    }
    const t = path.replace('rft_', '');
    if (!tables[t]) return res(404, { message: 'no such table' });
    if ((init.method ?? 'GET') === 'GET') {
      const sq = u.searchParams.get('squad_id')?.replace('eq.', '');
      const ath = (u.searchParams.get('athlete_id') ?? '').replace(/^in\.\(|\)$/g, '').split(',').filter(Boolean);
      const rows = [...tables[t].values()].filter((r) => visible(user, t, r) && (!sq || r.squad_id === sq) && (!ath.length || ath.includes(r.athlete_id)));
      const off = Number(u.searchParams.get('offset') ?? 0); const lim = Number(u.searchParams.get('limit') ?? 1000);
      return res(200, structuredClone(rows.slice(off, off + lim)));
    }
    // upsert: all-or-nothing
    const rows = body;
    for (const r of rows) {
      if (!hasUnique(r)) return res(400, { message: 'bad row' });
      for (const c of ['id', 'athlete_id', 'squad_id']) if (c in r && !UUID.test(r[c])) return res(400, { code: '22P02', message: `invalid input syntax for type uuid: "${r[c]}"` });
      if ('day' in r && !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) return res(400, { code: '22007', message: 'invalid date' });
      if (t === 'weights' && r.kg !== null && !(r.kg >= 25 && r.kg <= 250)) return res(400, { code: '23514', message: 'weights check violated' });
      const sq = t === 'athletes' || t === 'foods' ? r.squad_id : squadOf(r.athlete_id);
      const role = isCoach(user, sq) ? 'coach' : isMember(user, sq) ? 'athlete' : null;
      const allowed = (role === 'coach' && COACH_W.includes(t)) || (role === 'athlete' && ATH_W.includes(t) && isMe(user, r.athlete_id)) || (t === 'weights' && role && canRead(user, r.athlete_id));
      if (!allowed) return res(403, { code: '42501', message: `new row violates row-level security policy for table "rft_${t}"` });
      if (t !== 'athletes' && t !== 'foods' && !tables.athletes.has(r.athlete_id)) return res(409, { code: '23503', message: 'foreign key' });
    }
    for (const r of rows) tables[t].set(key(t, r), { ...tables[t].get(key(t, r)), ...structuredClone(r), updated_at: new Date().toISOString() });
    return res(201);
  }

  const fake = {
    fetchImpl, tables, members, log, lastLink: null, lastReset: null, signupRedirect: null, authCalls: [], accounts,
    setConfirmEmail: (v) => { opts.confirmEmail = v; },
    /** The link in the confirmation / reset email, as the browser lands on it. */
    confirmHash(email) { accounts.get(email).confirmed = true; return fake.magicHash(email).replace('type=magiclink', 'type=signup'); },
    resetHash(email) { return fake.magicHash(email).replace('type=magiclink', 'type=recovery'); },
    setOffline: (v) => { offline = v; },
    /** Make this user a platform admin (in real life: one SQL statement run by the owner). */
    makeOwner(email) { owners.add(users.get(email.toLowerCase())); },
    setTokenTtl: (s) => { tokenTtl = s; },
    /** What the browser sees after clicking the emailed link. */
    magicHash(email) {
      const t = issue(email.toLowerCase());
      return `#access_token=${t.access_token}&expires_in=${t.expires_in}&refresh_token=${t.refresh_token}&token_type=bearer&type=magiclink`;
    },
  };
  return fake;
}
