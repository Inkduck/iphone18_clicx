import { describe, it, expect, afterEach } from 'vitest';
import { createAuth, validatePassword, friendlyAuthError, parseAuthHash, MIN_PASSWORD } from '../src/lib/auth.js';
import { consumeHash } from '../src/useAccount.js';
import { createFakeV2 } from './fakeSupabaseV2.js';

const memStore = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const mk = (fake, storage = memStore()) => ({ storage, auth: createAuth({ url: 'https://x.supabase.co', key: 'anon-key', storage, fetchImpl: fake.fetchImpl }) });
const PW = 'correct horse battery';

describe('email + password', () => {
  it('signs up and is signed in at once when Confirm email is off', async () => {
    const fake = createFakeV2();
    const { auth, storage } = mk(fake);
    const r = await auth.signUp(' New@X.co ', PW, 'https://app.example/');
    expect(r.session.user.email).toBe('new@x.co');
    expect(auth.getSession()).not.toBeNull();
    expect(fake.signupRedirect).toBe('https://app.example/');
    // the password is never kept: not in the stored session
    expect(JSON.stringify([...storage.m])).not.toContain(PW);
  });

  it('with Confirm email on: asks to check mail, refuses sign-in until confirmed, then works', async () => {
    const fake = createFakeV2(); fake.setConfirmEmail(true);
    const { auth } = mk(fake);
    expect(await auth.signUp('a@x.co', PW)).toEqual({ needsConfirmation: true });
    expect(auth.getSession()).toBeNull();
    const err = await auth.signIn('a@x.co', PW).catch((e) => e);
    expect(friendlyAuthError(err)).toMatch(/confirm your email/i);
    // the person opens the confirmation link
    const r = auth.handleRedirect(fake.confirmHash('a@x.co'));
    expect(r.session.user.email).toBe('a@x.co');
    await auth.signOut();
    expect((await auth.signIn('a@x.co', PW)).user.email).toBe('a@x.co');
  });

  it('checks the password before sending anything', async () => {
    const fake = createFakeV2(); const { auth } = mk(fake);
    expect(() => validatePassword('short')).toThrow(/at least 8/);
    expect(MIN_PASSWORD).toBe(8);
    await expect(auth.signUp('a@x.co', 'seven77')).rejects.toMatchObject({ kind: 'rejected' });
    await expect(auth.signUp('not-an-email', PW)).rejects.toMatchObject({ kind: 'rejected' });
    expect(fake.authCalls).toEqual([]);
  });

  it('gives plain messages for wrong password, duplicate account and rate limit', async () => {
    const fake = createFakeV2(); const { auth } = mk(fake);
    await auth.signUp('a@x.co', PW);
    await auth.signOut();
    expect(friendlyAuthError(await auth.signIn('a@x.co', 'wrong password!').catch((e) => e))).toBe('Wrong email or password.');
    expect(friendlyAuthError(await auth.signIn('nobody@x.co', PW).catch((e) => e))).toBe('Wrong email or password.');
    expect(friendlyAuthError(await auth.signUp('a@x.co', PW).catch((e) => e))).toMatch(/already has an account/);
    expect(friendlyAuthError({ kind: 'ratelimit', message: 'email rate limit exceeded' })).toMatch(/Too many emails/);
    fake.setOffline(true);
    expect(friendlyAuthError(await auth.signIn('a@x.co', PW).catch((e) => e))).toMatch(/No connection/);
  });

  it('keeps the session, refresh and sign-out working for password sign-ins', async () => {
    const fake = createFakeV2(); fake.setTokenTtl(30);
    const { auth, storage } = mk(fake);
    await auth.signUp('a@x.co', PW);
    fake.setTokenTtl(3600);
    const t = await auth.accessToken(); // refreshes
    expect(t).toBeTruthy();
    await auth.signOut();
    expect(storage.getItem('race-fueling-tracker-auth')).toBeNull();
  });

  it('sends a reset email only when asked, and a reset link lets the person set a new password', async () => {
    const fake = createFakeV2(); const { auth } = mk(fake);
    await auth.signUp('a@x.co', PW);
    await auth.signOut();
    expect(fake.lastReset).toBeNull();
    await auth.sendPasswordReset('A@x.co', 'https://app.example/');
    expect(fake.lastReset).toEqual({ email: 'a@x.co', redirectTo: 'https://app.example/' });
    const hash = fake.resetHash('a@x.co');
    expect(parseAuthHash(hash).recovery).toBe(true);
    expect(parseAuthHash(fake.magicHash('a@x.co')).recovery).toBe(false);
    auth.handleRedirect(hash);
    await expect(auth.updatePassword('tiny')).rejects.toMatchObject({ kind: 'rejected' });
    await auth.updatePassword('a brand new password');
    await auth.signOut();
    expect(friendlyAuthError(await auth.signIn('a@x.co', PW).catch((e) => e))).toBe('Wrong email or password.');
    expect((await auth.signIn('a@x.co', 'a brand new password')).user.email).toBe('a@x.co');
  });

  it('the magic link still works as a second choice', async () => {
    const fake = createFakeV2(); const { auth } = mk(fake);
    await auth.sendMagicLink('m@x.co', 'https://app.example/');
    expect(fake.lastLink.email).toBe('m@x.co');
  });
});

describe('invite links and sign-in', () => {
  const saved = { window: globalThis.window, history: globalThis.history, localStorage: globalThis.localStorage };
  afterEach(() => { Object.assign(globalThis, saved); if (!saved.window) delete globalThis.window; if (!saved.history) delete globalThis.history; });

  it('keeps the invite code through sign-up and sign-in, and cleans the address bar', async () => {
    const fake = createFakeV2(); const { auth } = mk(fake);
    const store = memStore();
    const url = { hash: `#invite=${'ab12'.repeat(16)}`, pathname: '/', search: '' };
    globalThis.window = { location: url };
    globalThis.history = { replaceState: (_s, _t, to) => { url.hash = ''; url.cleaned = to; } };
    globalThis.localStorage = store;
    expect(consumeHash(auth)).toEqual({ authError: '', recovery: false });
    expect(store.getItem('race-fueling-tracker-pending-invite')).toBe('ab12'.repeat(16));
    expect(url.cleaned).toBe('/');
    // the person then creates an account with a password: the stored code is untouched
    await auth.signUp('c@x.co', PW);
    await auth.signOut();
    await auth.signIn('c@x.co', PW);
    expect(store.getItem('race-fueling-tracker-pending-invite')).toBe('ab12'.repeat(16));
  });

  it('a confirmation or reset link in the address bar signs the person in and flags a reset', async () => {
    const fake = createFakeV2(); fake.setConfirmEmail(true); const { auth } = mk(fake);
    await auth.signUp('d@x.co', PW);
    const url = { hash: fake.confirmHash('d@x.co').slice(0), pathname: '/', search: '' };
    globalThis.window = { location: url };
    globalThis.history = { replaceState: () => {} };
    globalThis.localStorage = memStore();
    expect(consumeHash(auth)).toEqual({ authError: '', recovery: false });
    expect(auth.getSession().user.email).toBe('d@x.co');
    url.hash = fake.resetHash('d@x.co');
    expect(consumeHash(auth).recovery).toBe(true);
    url.hash = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired';
    expect(consumeHash(auth).authError).toMatch(/expired/);
  });
});
