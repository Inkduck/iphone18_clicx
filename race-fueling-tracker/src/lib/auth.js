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
  return session ? { session, recovery: p.get('type') === 'recovery' } : { error: 'Sign-in link was incomplete. Request a new one.' };
}

export const MIN_PASSWORD = 8; // Supabase's own minimum is 6; we ask for a bit more

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new SyncError('rejected', `Password must be at least ${MIN_PASSWORD} characters.`);
  }
}

/** Plain-words version of what Supabase Auth answered. */
export function friendlyAuthError(err) {
  const m = String(err?.message ?? '');
  const c = err?.code ?? '';
  if (c === 'invalid_credentials' || /invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (c === 'email_not_confirmed' || /email not confirmed/i.test(m)) return 'Please confirm your email first: open the link we sent you, then sign in.';
  if (c === 'user_already_exists' || /already registered/i.test(m)) return 'This email already has an account. Use Sign in, or Forgot password.';
  if (err?.kind === 'ratelimit' || c === 'over_email_send_rate_limit' || /rate limit/i.test(m)) return 'Too many emails were sent. Wait a few minutes, or sign in with your password (no email needed).';
  if (err?.kind === 'offline') return 'No connection. Check your internet and try again.';
  return m || 'Something went wrong. Try again.';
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
      const kind = res.status === 429 || json?.error_code === 'over_email_send_rate_limit' ? 'ratelimit' : res.status >= 500 ? 'server' : 'auth';
      const err = new SyncError(kind, msg);
      err.code = json?.error_code ?? json?.error ?? ''; // GoTrue's machine-readable reason
      throw err;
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

    /** Create an account. Resolves { session } when Supabase signs the person in at once (Confirm email off),
     *  or { needsConfirmation: true } when a confirmation email was sent (Confirm email on). */
    async signUp(email, password, redirectTo) {
      const e = String(email ?? '').trim().toLowerCase();
      if (!isPlausibleEmail(e)) throw new SyncError('rejected', 'Enter a valid email address.');
      validatePassword(password);
      const q = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      const j = await request(`/signup${q}`, { body: { email: e, password } });
      const s = j?.access_token ? sessionFrom(j, now()) : null;
      if (s) { store(s); return { session: s }; }
      return { needsConfirmation: true };
    },

    async signIn(email, password) {
      const e = String(email ?? '').trim().toLowerCase();
      if (!isPlausibleEmail(e)) throw new SyncError('rejected', 'Enter a valid email address.');
      if (!password) throw new SyncError('rejected', 'Enter your password.');
      const j = await request('/token?grant_type=password', { body: { email: e, password } });
      const s = sessionFrom(j, now());
      if (!s) throw new SyncError('auth', 'Could not sign in. Try again.');
      store(s);
      return s;
    },

    /** Email a password-reset link. Only called when the person asks for it. */
    async sendPasswordReset(email, redirectTo) {
      const e = String(email ?? '').trim().toLowerCase();
      if (!isPlausibleEmail(e)) throw new SyncError('rejected', 'Enter a valid email address.');
      const q = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
      await request(`/recover${q}`, { body: { email: e } });
    },

    /** Set a new password for the signed-in person (after a reset link, or from Account). */
    async updatePassword(password) {
      validatePassword(password);
      const token = await this.accessToken();
      await request('/user', { method: 'PUT', body: { password }, token });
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
