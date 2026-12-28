// Supabase Auth (GoTrue) over plain fetch: email magic link, session storage, refresh, sign-out.
// No SDK. The session lives in localStorage; the access token is a short-lived JWT.
import { SyncError } from './sync.js';

export const AUTH_KEY = 'race-fueling-tracker-auth';
const REFRESH_MARGIN_S = 60;

export function decodeJwt(token) {
  try {
    const part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(part.padEnd(Math.ceil(part.length / 4) * 4, '=')).split('')
        .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
    );
    return JSON.parse(json);
  } catch { return null; }
}

/** Build our session object from GoTrue token fields. Returns null if the token is unusable. */
export function sessionFrom({ access_token, refresh_token, expires_at, expires_in }, nowS = Date.now() / 1000) {
  const claims = decodeJwt(access_token);
  if (!claims?.sub || !refresh_token) return null;
  const exp = Number(expires_at) || (Number(expires_in) ? Math.floor(nowS + Number(expires_in)) : claims.exp);
  if (!exp) return null;
  return { accessToken: access_token, refreshToken: refresh_token, expiresAt: exp, user: { id: claims.sub, email: claims.email ?? '' } };
}

/**
 * Read the session out of the URL fragment a magic link returns to
 * (#access_token=…&refresh_token=…&expires_in=…&type=magiclink). Returns
 * { session } | { error } | null when the fragment has nothing to do with auth.
 */
export function parseAuthHash(hash, nowS = Date.now() / 1000) {
  const p = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  if (p.get('error') || p.get('error_code')) {
    return { error: p.get('error_description') || p.get('error') || 'Sign-in link is invalid or has expired.' };
  }
  if (!p.get('access_token')) return null;
  const session = sessionFrom({
    access_token: p.get('access_token'), refresh_token: p.get('refresh_token'),
    expires_at: p.get('expires_at'), expires_in: p.get('expires_in'),
  }, nowS);
  return session ? { session } : { error: 'Sign-in link was incomplete. Request a new one.' };
}

export const isPlausibleEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e ?? '').trim());

export function createAuth({ url, key, storage = globalThis.localStorage, fetchImpl = (...a) => globalThis.fetch(...a), now = () => Date.now() / 1000 }) {
  if (!url || !key) throw new SyncError('config', 'Supabase is not configured.');
  const base = `${url.replace(/\/+$/, '')}/auth/v1`;
  const listeners = new Set();
  let refreshing = null;

  const read = () => {
    try {
      const v = JSON.parse(storage?.getItem(AUTH_KEY) ?? 'null');
      if (v?.accessToken && v?.refreshToken && v?.user?.id) return v;
    } catch { /* ignore */ }
    return null;
  };
  let session = read();
  const store = (s) => {
    session = s;
    try { if (s) storage?.setItem(AUTH_KEY, JSON.stringify(s)); else storage?.removeItem(AUTH_KEY); } catch { /* ignore */ }
    listeners.forEach((fn) => fn(s));
  };

  const request = async (path, { method = 'POST', body, token } = {}) => {
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { apikey: key, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new SyncError('offline', 'Cannot reach Supabase (offline?).'); }
    let json = null;
    try { json = await res.json(); } catch { /* empty body */ }
    if (!res.ok) {
      const msg = json?.msg || json?.message || json?.error_description || `${res.status}`;
      const kind = res.status === 429 ? 'ratelimit' : res.status >= 500 ? 'server' : 'auth';
      throw new SyncError(kind, msg);
    }
    return json;
  };

  return {
    getSession: () => session,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Email a one-time sign-in link. `redirectTo` must be in Supabase's allowed redirect URLs. */
    async sendMagicLink(email, redirectTo) {
      const e = String(email ?? '').trim().toLowerCase();
      if (!isPlausibleEmail(e)) throw new SyncError('rejected', 'Enter a valid email address.');
      const q = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      await request(`/otp${q}`, { body: { email: e, create_user: true } });
    },

    /** Take a session from the URL fragment after the magic link redirect. */
    handleRedirect(hash) {
      const r = parseAuthHash(hash, now());
      if (r?.session) store(r.session);
      return r;
    },

    async refresh() {
      if (!session) throw new SyncError('auth', 'Not signed in.');
      refreshing ??= (async () => {
        try {
          const j = await request('/token?grant_type=refresh_token', { body: { refresh_token: session.refreshToken } });
          const s = sessionFrom(j, now());
          if (!s) throw new SyncError('auth', 'Could not refresh the session.');
          store(s);
          return s;
        } catch (err) {
          if (err.kind === 'auth') store(null); // refresh token rejected: session is over
          throw err;
        } finally { refreshing = null; }
      })();
      return refreshing;
    },

    /** A usable access token, refreshing first when it is about to expire. */
    async accessToken() {
      if (!session) throw new SyncError('auth', 'Not signed in.');
      if (session.expiresAt - now() > REFRESH_MARGIN_S) return session.accessToken;
      return (await this.refresh()).accessToken;
    },

    async signOut() {
      const token = session?.accessToken;
      store(null);
      if (token) { try { await request('/logout', { token }); } catch { /* local sign-out is what matters */ } }
    },
  };
}
