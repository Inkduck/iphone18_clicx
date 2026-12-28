import React, { useCallback, useState } from 'react';
import App from './App.jsx';
import { useAccount } from './useAccount.js';
import { Welcome, NoSquad, ResetPassword } from './pages/Welcome.jsx';

const LOCAL_KEY = 'race-fueling-tracker-local-mode';
const readLocal = () => { try { return localStorage.getItem(LOCAL_KEY) === '1'; } catch { return false; } };

/**
 * Owns sign-in state and remounts the app on the right data (team-code data vs. squad data) when the mode changes.
 * Signed out: a clean welcome page. "This device only" opens the original local app (sample data, team code, backups).
 */
export default function Root() {
  const account = useAccount();
  const [local, setLocalState] = useState(readLocal);
  const setLocal = useCallback((on) => {
    try { if (on) localStorage.setItem(LOCAL_KEY, '1'); else localStorage.removeItem(LOCAL_KEY); } catch { /* per-device convenience only */ }
    setLocalState(on);
  }, []);

  if (account.configured) {
    if (account.session && account.recovery) return <ResetPassword account={account} />;
    if (!account.session && !local) return <Welcome account={account} onLocal={() => setLocal(true)} />;
    if (account.session && !account.member && !local) return <NoSquad account={{ ...account, signOut: async () => { setLocal(false); await account.signOut(); } }} onLocal={() => setLocal(true)} />;
  }
  // Signing out always returns to the welcome page, even from this-device-only mode.
  const wrapped = { ...account, signOut: async () => { setLocal(false); await account.signOut(); } };
  return <App key={account.viewing ? `view:${account.viewing.squadId}` : account.v2Active ? 'v2' : 'legacy'} account={wrapped} />;
}
