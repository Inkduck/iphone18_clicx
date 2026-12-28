import { useCallback, useEffect, useRef, useState } from 'react';
import { applyResult, emptyBase, loadV2State, pendingCount, saveV2State, syncOnce } from './lib/v2sync.js';
import { normalizeData } from './lib/storage.js';

const PUSH_DELAY_MS = 1500;
const POLL_MS = 20000;

/** Background sync for account (schema v2) mode: pushes queued edits soon after they happen and polls. */
export function useSquadSync(account, data, setData) {
  const enabled = !!(account?.v2Active && account.api && account.member && account.session);
  // Looking at another squad as the platform owner is kept in memory only: it never touches the user's own cached squad data.
  const persist = !account?.viewing;
  const [state, setStateRaw] = useState(() => {
    if (!persist) return null;
    const s = loadV2State();
    return s && s.userId === account?.member?.userId ? s : null;
  });
  const [status, setStatus] = useState({ state: enabled ? 'idle' : 'off', message: '', at: null });
  const stateRef = useRef(state);
  const dataRef = useRef(data);
  const busy = useRef(false);
  const again = useRef(false);
  dataRef.current = data;

  const setState = useCallback((s) => { stateRef.current = s; if (persist) saveV2State(s); setStateRaw(s); }, [persist]);

  // Start from the membership; a different squad/role/user resets the synced copy.
  useEffect(() => {
    if (!enabled) return;
    const m = account.member;
    const cur = stateRef.current;
    if (!cur || cur.squadId !== m.squadId || cur.role !== m.role || cur.userId !== m.userId) {
      setState({ userId: m.userId, squadId: m.squadId, role: m.role, athleteId: m.athleteId, base: emptyBase() });
    }
  }, [enabled, account?.member, setState]);

  const syncNow = useCallback(async () => {
    const st = stateRef.current;
    if (!enabled || !st) return;
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    setStatus((s) => ({ ...s, state: 'syncing' }));
    try {
      const r = await syncOnce({ api: account.api, state: st, data: dataRef.current });
      if (stateRef.current?.squadId !== st.squadId) return;
      setState(r.state);
      setData((cur) => normalizeData(applyResult(cur, r, cur.preferences)));
      const problem = r.errors[0] || (r.invalid.length ? `Not synced (cannot be stored): ${r.invalid.slice(0, 3).join(', ')}` : '');
      setStatus({ state: problem ? 'error' : 'synced', message: problem, at: new Date() });
    } catch (err) {
      const offline = err.kind === 'offline';
      setStatus((s) => ({ state: offline ? 'offline' : 'error', message: err.message, at: s.at }));
    } finally {
      busy.current = false;
      if (again.current) { again.current = false; setTimeout(syncNow, 0); }
    }
  }, [enabled, account?.api, setData, setState]);

  // Push queued edits shortly after they happen.
  useEffect(() => {
    if (!enabled || !state || pendingCount(state, data) === 0) return undefined;
    setStatus((s) => (s.state === 'synced' ? { ...s, state: 'pending' } : s));
    const t = setTimeout(syncNow, PUSH_DELAY_MS);
    return () => clearTimeout(t);
  }, [enabled, data, state, syncNow]);

  useEffect(() => {
    if (!enabled || !state?.squadId) return undefined;
    syncNow();
    const tick = () => { if (document.visibilityState === 'visible') syncNow(); };
    const id = setInterval(tick, POLL_MS);
    window.addEventListener('online', syncNow);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', syncNow);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [enabled, state?.squadId, syncNow]);

  return { enabled, status, syncNow, role: state?.role ?? account?.member?.role ?? null, pending: state ? pendingCount(state, data) : 0 };
}
