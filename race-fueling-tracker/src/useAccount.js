import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createAuth } from './lib/auth.js';
import { createSquadApi } from './lib/squadApi.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, syncConfigured } from './lib/supabaseConfig.js';
import { loadV2State, saveV2State, V2_STATE_KEY } from './lib/v2sync.js';
import { STORAGE_KEY_V2 } from './lib/storage.js';

const MEMBER_KEY = 'race-fueling-tracker-member';
const MODE_KEY = 'race-fueling-tracker-mode';
const INVITE_KEY = 'race-fueling-tracker-pending-invite';
const ls = () => globalThis.localStorage;
const getJSON = (k) => { try { return JSON.parse(ls()?.getItem(k) ?? 'null'); } catch { return null; } };

/** Read #access_token… (magic link) and #invite=… from the URL once, then clean the address bar. */
export function consumeHash(auth) {
  const hash = window.location.hash;
  let authError = '';
  let recovery = false;
  if (/access_token=|error=|error_code=/.test(hash)) {
    const r = auth.handleRedirect(hash);
    if (r?.error) authError = r.error;
    if (r?.recovery) recovery = true; // came from a password-reset email: ask for a new password
  }
  const inv = hash.match(/[#&]invite=([A-Za-z0-9]{16,128})/);
  if (inv) { try { ls()?.setItem(INVITE_KEY, inv[1]); } catch { /* ignore */ } }
  if (/access_token=|error=|error_code=|invite=/.test(hash)) history.replaceState(null, '', window.location.pathname + window.location.search);
  return { authError, recovery };
}

/** Sign-in, squad membership and the legacy/accounts mode switch. */
export function useAccount() {
  const configured = syncConfigured();
  const auth = useMemo(() => (configured ? createAuth({ url: SUPABASE_URL, key: SUPABASE_ANON_KEY }) : null), [configured]);
  const api = useMemo(() => (auth ? createSquadApi({ url: SUPABASE_URL, key: SUPABASE_ANON_KEY, auth }) : null), [auth]);
  const [session, setSession] = useState(() => auth?.getSession() ?? null);
  const [authError, setAuthError] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [member, setMember] = useState(() => { const m = getJSON(MEMBER_KEY); return m?.userId === auth?.getSession()?.user.id ? m : null; });
  const [v2Active, setV2ActiveState] = useState(() => ls()?.getItem(MODE_KEY) === 'v2' && !!member);
  const [pendingInvite, setPendingInvite] = useState(null);
  const started = useRef(false);

  useEffect(() => {
    if (!auth || started.current) return undefined;
    started.current = true;
    const h = consumeHash(auth);
    setAuthError(h.authError);
    setRecovery(h.recovery);
    setSession(auth.getSession());
    setPendingInvite(ls()?.getItem(INVITE_KEY));
    return auth.onChange(setSession);
  }, [auth]);

  const setV2Active = useCallback((on) => {
    try { ls()?.setItem(MODE_KEY, on ? 'v2' : 'legacy'); } catch { /* ignore */ }
    setV2ActiveState(on);
  }, []);

  const adopt = useCallback((m, userId) => {
    const next = m ? { userId, ...m } : null;
    setMember(next);
    try { if (next) ls()?.setItem(MEMBER_KEY, JSON.stringify(next)); else ls()?.removeItem(MEMBER_KEY); } catch { /* ignore */ }
    return next;
  }, []);

  const refreshMembership = useCallback(async () => {
    if (!api || !session) return null;
    const list = await api.memberships();
    return adopt(list[0] ?? null, session.user.id); // one squad per account for now
  }, [api, session, adopt]);

  useEffect(() => { if (session && api) refreshMembership().catch(() => {}); }, [session?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const wipeLocal = () => {
    for (const k of [MEMBER_KEY, MODE_KEY, V2_STATE_KEY, STORAGE_KEY_V2]) { try { ls()?.removeItem(k); } catch { /* ignore */ } }
  };

  return {
    configured, session, member, v2Active, setV2Active, authError, pendingInvite, api, auth, recovery,
    // Passwords only pass through these calls; nothing here keeps them.
    signInWithPassword: (email, password) => auth.signIn(email, password),
    signUp: (email, password) => auth.signUp(email, password, `${window.location.origin}${window.location.pathname}`),
    sendReset: (email) => auth.sendPasswordReset(email, `${window.location.origin}${window.location.pathname}`),
    async setNewPassword(password) { await auth.updatePassword(password); setRecovery(false); },
    sendLink: (email) => auth.sendMagicLink(email, `${window.location.origin}${window.location.pathname}`),
    async signOut() { setV2ActiveState(false); wipeLocal(); setMember(null); await auth.signOut(); },
    async createSquad(name, displayName) { await api.createSquad(name, displayName); return refreshMembership(); },
    async acceptInvite(token, displayName) {
      await api.acceptInvite(token, displayName);
      try { ls()?.removeItem(INVITE_KEY); } catch { /* ignore */ }
      setPendingInvite(null);
      return refreshMembership();
    },
    clearInvite() { try { ls()?.removeItem(INVITE_KEY); } catch { /* ignore */ } setPendingInvite(null); },
    createInvite: (athleteId) => api.createInvite(athleteId),
    createCoachInvite: () => api.createCoachInvite(member.squadId),
    listMembers: () => api.listMembers(member.squadId),
    setMemberRole: (userId, role) => api.setMemberRole(member.squadId, userId, role),
    async removeMember(userId) {
      await api.removeMember(member.squadId, userId);
      if (userId === session.user.id) { setV2ActiveState(false); wipeLocal(); adopt(null, session.user.id); } // you left: back to the sign-in state
    },
    inviteLink: (token) => `${window.location.origin}${window.location.pathname}#invite=${token}`,
  };
}
