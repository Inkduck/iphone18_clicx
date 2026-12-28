import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { loadData, saveData, emptyData, STORAGE_KEY, STORAGE_KEY_V2 } from './lib/storage.js';
import { todayISO } from './lib/dates.js';
import Dashboard from './pages/Dashboard.jsx';
import Athletes from './pages/Athletes.jsx';
import CarbLoading from './pages/CarbLoading.jsx';
import FoodDiary from './pages/FoodDiary.jsx';
import RaceDay from './pages/RaceDay.jsx';
import SweatTest from './pages/SweatTest.jsx';
import FoodDatabase from './pages/FoodDatabase.jsx';
import DataPanel from './pages/DataPanel.jsx';
import { useTeamSync } from './useTeamSync.js';
import { useSquadSync } from './useSquadSync.js';
import AccountPanel from './pages/AccountPanel.jsx';
import { roleBadge } from './lib/roles.js';
import { STAFF_LOG_NOTE, changesAthleteLogs, isStaffRole } from './lib/logrules.js';

const SYNC_LABEL = { off: '', idle: 'Team sync', pending: 'Saving…', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline', error: 'Sync issue' };

const NAV = [
  { key: 'dashboard', label: 'Dashboard', icon: '◧' },
  { key: 'athletes', label: 'Athletes', icon: '◉' },
  { key: 'carbs', label: 'Carb Loading', short: 'Carbs', icon: '▲' },
  { key: 'diary', label: 'Food Diary', short: 'Diary', icon: '☰' },
  { key: 'race', label: 'Race Day', icon: '⚑' },
  { key: 'sweat', label: 'Sweat Test', short: 'Sweat', icon: '◍' },
  { key: 'foods', label: 'Food Database', short: 'Foods', icon: '▦' },
];

/** Disables every form control inside (a disabled fieldset). Used when the platform owner views a squad. */
function ReadOnly({ on, children }) {
  return on ? <fieldset className="ro-fieldset" disabled>{children}</fieldset> : children;
}

export default function App({ account = null }) {
  const v2 = !!account?.v2Active;
  const viewing = !!account?.viewing; // platform owner looking at a squad: read only, kept in memory, never saved here
  const [data, setData] = useState(() => (viewing ? emptyData() : v2 ? loadData(localStorage, STORAGE_KEY_V2, emptyData) : loadData()));
  const [showAccount, setShowAccount] = useState(() => !!account?.pendingInvite);
  const [saveError, setSaveError] = useState('');
  const [showData, setShowData] = useState(false);
  const [diaryDate, setDiaryDate] = useState(todayISO);
  const [joinCode, setJoinCode] = useState('');
  useEffect(() => { if (account?.pendingInvite || account?.authError) setShowAccount(true); }, [account?.pendingInvite, account?.authError]);
  const [theme, setTheme] = useState(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#0b1220' : '#f3f6fa');
    try { localStorage.setItem('race-fueling-tracker-theme', theme); } catch { /* per-device convenience only */ }
  }, [theme]);
  const today = todayISO();
  const sync = useTeamSync(data, setData, !v2);
  const squad = useSquadSync(account, data, setData);

  // Shared join link: #team=CODE opens the Data panel with the code filled in.
  useEffect(() => {
    const m = window.location.hash.match(/team=([A-Za-z0-9-]+)/);
    if (!m) return;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    if (sync.meta?.code !== m[1].toUpperCase()) {
      setJoinCode(m[1]);
      setShowData(true);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (viewing) return;
    try {
      if (v2) saveData(data, localStorage, STORAGE_KEY_V2); else saveData(data);
      setSaveError('');
    } catch (err) {
      setSaveError(`Could not save to browser storage: ${err.message}`);
    }
  }, [data, v2, viewing]);

  // A coach or admin cannot write the athlete's logs (the database refuses). Refuse here too, and say so,
  // rather than show an entry that the next sync would silently remove.
  const staff = v2 && isStaffRole(squad.role);
  const [blocked, setBlocked] = useState(false);
  const update = useCallback((fn) => {
    if (viewing) return;
    setData((d) => {
      const next = fn(d);
      if (staff && changesAthleteLogs(d, next)) { queueMicrotask(() => setBlocked(true)); return d; }
      return next;
    });
  }, [viewing, staff]);
  useEffect(() => { if (!staff) setBlocked(false); }, [staff]);
  const page = NAV.some((n) => n.key === data.preferences.page) ? data.preferences.page : 'dashboard';
  const go = useCallback((p) => {
    setData((d) => ({ ...d, preferences: { ...d.preferences, page: p } }));
    window.scrollTo({ top: 0 });
  }, []);
  const selectAthlete = useCallback((id) => setData((d) => ({ ...d, preferences: { ...d.preferences, selectedAthleteId: id } })), []);

  const athlete = useMemo(
    () => data.athletes.find((a) => a.id === data.preferences.selectedAthleteId) ?? data.athletes[0] ?? null,
    [data.athletes, data.preferences.selectedAthleteId],
  );

  const props = { data, update, athlete, today, go, selectAthlete, diaryDate, setDiaryDate, role: v2 ? squad.role : null, readOnly: viewing, logLocked: staff };
  const needsAthlete = page !== 'athletes' && page !== 'foods' && !athlete;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">⚡</span>
          <span className="brand-name">Race Fueling Tracker</span>
        </div>
        <div className="topbar-controls">
          {data.athletes.length > 0 && (
            <select aria-label="Selected athlete" className="athlete-select" value={athlete?.id ?? ''} onChange={(e) => selectAthlete(e.target.value)}>
              {data.athletes.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
          {account?.platform && account.squads.length > 0 && (
            <select aria-label="Squad to view" className="athlete-select squad-select" value={account.viewing?.squadId ?? ''} onChange={(e) => account.viewSquad(e.target.value)}>
              {account.ownMember && <option value="">My squad: {account.ownMember.squadName || 'own'}</option>}
              {account.squads.filter((s) => s.squadId !== account.ownMember?.squadId).map((s) => (
                <option key={s.squadId} value={s.squadId}>{s.name} · {s.members} member{s.members === 1 ? '' : 's'}, {s.athletes} athlete{s.athletes === 1 ? '' : 's'}</option>
              ))}
            </select>
          )}
          {v2 && (
            <button className={`sync-pill sync-${squad.status.state}`} onClick={() => setShowAccount(true)} title={squad.status.message || 'Squad sync status'}>
              <span className="sync-dot" aria-hidden />{squad.pending > 0 && squad.status.state !== 'syncing' ? `${squad.pending} queued` : SYNC_LABEL[squad.status.state] || 'Squad'}
            </button>
          )}
          {sync.meta && (
            <button className={`sync-pill sync-${sync.status.state}`} onClick={() => setShowData(true)} title={sync.status.message || 'Team sync status'}>
              <span className="sync-dot" aria-hidden />{SYNC_LABEL[sync.status.state]}
            </button>
          )}
          <button className="btn btn-ghost theme-toggle" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
            {theme === 'dark' ? '☀' : '☾'}
          </button>
          {account?.configured && <button className="btn btn-ghost" onClick={() => setShowAccount(true)} title="Sign in, squad and invites">{account.session ? 'Account' : 'Sign in'}{roleBadge(account.session, account.member) && <span className={`role-badge role-${roleBadge(account.session, account.member).kind}`}>{roleBadge(account.session, account.member).text}</span>}</button>}
          {!viewing && <button className="btn btn-ghost" onClick={() => setShowData(true)} title="Team sync, backup, import & reset">Data</button>}
        </div>
        <nav className="nav">
          {NAV.map((n) => (
            <button key={n.key} className={`nav-item ${page === n.key ? 'active' : ''}`} onClick={() => go(n.key)}>
              <span className="nav-icon" aria-hidden>{n.icon}</span>
              <span className="nav-label nav-long">{n.label}</span>
              <span className="nav-label nav-short">{n.short ?? n.label}</span>
            </button>
          ))}
        </nav>
      </header>

      <main className="main">
        {viewing && (
          <div className="banner banner-view" role="status">
            Viewing {account.viewing.squadName || 'a squad'} (read only). Nothing here can be changed.
            {account.ownMember && <> <button className="link" onClick={() => account.viewSquad('')}>Back to my squad</button></>}
          </div>
        )}
        {staff && (blocked || page === 'diary' || page === 'sweat') && (
          <div className="banner banner-view" role="status">
            {STAFF_LOG_NOTE}
            {blocked && <> <button className="link" onClick={() => setBlocked(false)}>Dismiss</button></>}
          </div>
        )}
        {saveError && <div className="banner banner-error">{saveError}</div>}
        {needsAthlete ? (
          <div className="card">
            <h2>No athletes yet</h2>
            <p>Add an athlete profile to start planning.</p>
            <button className="btn btn-primary" onClick={() => go('athletes')}>Go to Athletes</button>
          </div>
        ) : (
          <>
            {page === 'dashboard' && <Dashboard {...props} />}
            {page === 'athletes' && <ReadOnly on={viewing}><Athletes {...props} /></ReadOnly>}
            {page === 'carbs' && <ReadOnly on={viewing}><CarbLoading {...props} /></ReadOnly>}
            {page === 'diary' && <FoodDiary {...props} />}
            {page === 'race' && <ReadOnly on={viewing}><RaceDay {...props} /></ReadOnly>}
            {page === 'sweat' && <ReadOnly on={viewing || staff}><SweatTest {...props} /></ReadOnly>}
            {page === 'foods' && <ReadOnly on={viewing}><FoodDatabase {...props} /></ReadOnly>}
          </>
        )}
        <footer className="local-note">
          {sync.meta
            ? <>Data is saved in this browser and synced with your team through Supabase. Anyone with the team code can view and edit it. </>
            : <>Data is stored locally in this browser only and is not synchronised to other devices. Set up <button className="link" onClick={() => setShowData(true)}>team sync</button> or use Data → Export to back up. </>}
          Nutrition values and suggestions are estimates and general guidance, not medical advice.
        </footer>
      </main>

      {showAccount && account && <AccountPanel account={account} squad={squad} data={data} onClose={() => setShowAccount(false)} />}
      {showData && <DataPanel data={data} setData={setData} sync={sync} accountMode={v2} initialJoinCode={joinCode} onClose={() => { setShowData(false); setJoinCode(''); }} />}
    </div>
  );
}
