import React from 'react';
import App from './App.jsx';
import { useAccount } from './useAccount.js';

/** Owns sign-in state and remounts the app on the right data (team-code data vs. squad data) when the mode changes. */
export default function Root() {
  const account = useAccount();
  return <App key={account.v2Active ? 'v2' : 'legacy'} account={account} />;
}
