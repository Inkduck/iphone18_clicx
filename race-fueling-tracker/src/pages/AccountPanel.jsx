import React, { useCallback, useEffect, useState } from 'react';
import { MIN_PASSWORD, friendlyAuthError } from '../lib/auth.js';
import { OWNER_VISIBILITY_NOTE, ROLE_ABOUT, ROLE_LABEL, roleBadge, roleLine } from '../lib/roles.js';

const STATE_TEXT = { off: '', idle: 'Ready', pending: 'Changes waiting to sync', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline — changes are queued', error: 'Sync issue' };

function Invites({ account, data }) {
  const [links, setLinks] = useState({});
  const [msg, setMsg] = useState(null);
  const make = async (a) => {
    setMsg(null);
    try {
      const token = await account.createInvite(a.id);
      setLinks((l) => ({ ...l, [a.id]: account.inviteLink(token) }));
    } catch (err) { setMsg(err.message); }
  };
  const copy = async (text) => { try { await navigator.clipboard.writeText(text); setMsg('Link copied.'); } catch { setMsg('Copy failed — select the link and copy it.'); } };
  return (
    <>
      <h4>Invite athletes</h4>
      <p className="muted small">Each link works once and expires in 7 days. Creating a new link replaces the old one.</p>
      {data.athletes.length === 0 && <p className="muted small">Add an athlete first (Athletes page), then come back to invite them.</p>}
      <ul className="plain">
        {data.athletes.map((a) => (
          <li key={a.id}>
            <strong>{a.name}</strong>{' '}
            <button className="btn btn-small" onClick={() => make(a)}>Create invite link</button>
            {links[a.id] && (
              <div className="code-row"><code>{links[a.id]}</code><button className="btn btn-small" onClick={() => copy(links[a.id])}>Copy</button></div>
            )}
          </li>
        ))}
      </ul>
      {msg && <p className="small" role="status">{msg}</p>}
    </>
  );
}

/** Staff view of who is in the squad. Admins can invite coaches, change roles and remove people; coaches can remove athletes. */
function Members({ account, data }) {
  const me = account.member;
  const isAdmin = me.role === 'admin';
  const viewer = me.role === 'viewer'; // platform owner: read only
  const [list, setList] = useState(null);
  const [link, setLink] = useState('');
  const [msg, setMsg] = useState(null);
  const load = useCallback(async () => {
    try { setList(await account.listMembers()); } catch (err) { setMsg(err.message); }
  }, [account]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn) => { setMsg(null); try { await fn(); await load(); } catch (err) { setMsg(err.message); } };
  const nameOf = (m) => {
    const ath = m.athleteId && data.athletes.find((a) => a.id === m.athleteId);
    return m.displayName || m.email || (ath ? ath.name : m.userId.slice(0, 8));
  };
  const copy = async (text) => { try { await navigator.clipboard.writeText(text); setMsg('Link copied.'); } catch { setMsg('Copy failed — select the link and copy it.'); } };
  return (
    <>
      <h4>Members</h4>
      {!list && <p className="muted small">Loading…</p>}
      <ul className="plain">
        {(list ?? []).map((m) => {
          const mine = m.userId === account.session.user.id;
          const canRemove = !viewer && !mine && (isAdmin || m.role === 'athlete');
          return (
            <li key={m.userId}>
              <strong>{nameOf(m)}</strong> <span className="muted small">{ROLE_LABEL[m.role]}{m.email && m.displayName ? ` · ${m.email}` : ''}{mine ? ' · you' : ''}</span>{' '}
              {isAdmin && m.role === 'coach' && <button className="btn btn-small" onClick={() => act(() => account.setMemberRole(m.userId, 'admin'))}>Make admin</button>}{' '}
              {isAdmin && m.role === 'admin' && !mine && <button className="btn btn-small" onClick={() => act(() => account.setMemberRole(m.userId, 'coach'))}>Make coach</button>}{' '}
              {canRemove && <button className="btn btn-small btn-danger" onClick={() => window.confirm(`Remove ${nameOf(m)} from the squad?`) && act(() => account.removeMember(m.userId))}>Remove</button>}
            </li>
          );
        })}
      </ul>
      {isAdmin && (
        <>
          <button className="btn" onClick={() => act(async () => setLink(account.inviteLink(await account.createCoachInvite())))}>Create coach invite link</button>
          {link && <div className="code-row"><code>{link}</code><button className="btn btn-small" onClick={() => copy(link)}>Copy</button></div>}
          <p className="muted small">A coach link works once and expires in 7 days. Coaches manage athletes and targets; only admins manage coaches and the squad.</p>
        </>
      )}
      {!isAdmin && !viewer && <p className="muted small">Only an admin can invite or remove coaches.</p>}
      {msg && <p className="field-error small" role="status">{msg}</p>}
    </>
  );
}

export default function AccountPanel({ account, squad, data, onClose }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [authMode, setAuthMode] = useState('signin'); // signin | signup | forgot | magic
  const [name, setName] = useState('');
  const [choice, setChoice] = useState(null);
  const [token, setToken] = useState(account.pendingInvite ?? '');
  useEffect(() => { if (account.pendingInvite) setToken(account.pendingInvite); }, [account.pendingInvite]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async (fn, okText) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (okText) setMsg({ ok: true, text: okText }); } catch (err) { setMsg({ ok: false, text: friendlyAuthError(err) }); } finally { setBusy(false); }
  };
  const switchMode = (m) => { setAuthMode(m); setMsg(null); };
  const submitPassword = () => run(async () => {
    const pw = password;
    setPassword(''); // never keep it longer than the request
    if (authMode === 'signup') {
      const r = await account.signUp(email, pw);
      setMsg(r.session
        ? { ok: true, text: 'Account created and signed in.' }
        : { ok: true, text: 'Account created. Check your email and open the confirmation link, then sign in here.' });
      if (!r.session) setAuthMode('signin');
    } else {
      await account.signInWithPassword(email, pw);
    }
  });
  const { session, member } = account;
  const badge = roleBadge(session, member);
  const athleteName = member?.athleteId ? data.athletes.find((a) => a.id === member.athleteId)?.name ?? '' : '';

  let body;
  if (!account.configured) {
    body = <p className="muted small">Accounts are not configured in this build.</p>;
  } else if (session && account.recovery) {
    body = (
      <form onSubmit={(e) => { e.preventDefault(); const pw = newPassword; setNewPassword(''); run(() => account.setNewPassword(pw), 'Password changed. You are signed in.'); }}>
        <p className="small"><strong>Choose a new password</strong></p>
        <label className="field"><span className="field-label">New password (at least {MIN_PASSWORD} characters)</span>
          <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" minLength={MIN_PASSWORD} required />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>Save new password</button>
      </form>
    );
  } else if (!session) {
    body = (
      <>
        {account.pendingInvite && <p className="ok small">You opened an invite link. Sign in or create an account, then accept it. The code is kept for you.</p>}
        {authMode === 'magic' ? (
          <form onSubmit={(e) => { e.preventDefault(); run(() => account.sendLink(email), 'Check your email and open the sign-in link on this device.'); }}>
            <p className="small">We email you a one-time sign-in link. No password.</p>
            <label className="field"><span className="field-label">Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy}>Email me a sign-in link</button>
            <p className="small"><button type="button" className="link" onClick={() => switchMode('signin')}>Use a password instead</button></p>
          </form>
        ) : authMode === 'forgot' ? (
          <form onSubmit={(e) => { e.preventDefault(); run(() => account.sendReset(email), 'If this email has an account, a reset link is on its way. Open it on this device.'); }}>
            <p className="small">Enter your email and we send a link to choose a new password.</p>
            <label className="field"><span className="field-label">Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy}>Send reset link</button>
            <p className="small"><button type="button" className="link" onClick={() => switchMode('signin')}>Back to sign in</button></p>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); submitPassword(); }}>
            <div className="seg" role="tablist" aria-label="Sign in or create account">
              <button type="button" role="tab" aria-selected={authMode === 'signin'} className={`seg-btn ${authMode === 'signin' ? 'seg-on' : ''}`} onClick={() => switchMode('signin')}>Sign in</button>
              <button type="button" role="tab" aria-selected={authMode === 'signup'} className={`seg-btn ${authMode === 'signup' ? 'seg-on' : ''}`} onClick={() => switchMode('signup')}>Create account</button>
            </div>
            <label className="field"><span className="field-label">Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
            <label className="field"><span className="field-label">Password{authMode === 'signup' ? ` (at least ${MIN_PASSWORD} characters)` : ''}</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} minLength={authMode === 'signup' ? MIN_PASSWORD : undefined} required />
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy}>{authMode === 'signup' ? 'Create account' : 'Sign in'}</button>
            <p className="small">
              <button type="button" className="link" onClick={() => switchMode('forgot')}>Forgot password?</button>
              {' · '}
              <button type="button" className="link" onClick={() => switchMode('magic')}>Email me a sign-in link instead</button>
            </p>
          </form>
        )}
      </>
    );
  } else if (!member) {
    const hasInvite = !!account.pendingInvite;
    const mode = choice ?? (hasInvite ? 'invite' : null);
    body = (
      <>
        <p className="small"><strong>What do you want to do?</strong></p>
        <div className="choice-list">
          <button type="button" className={`choice ${mode === 'create' ? 'choice-on' : ''}`} onClick={() => setChoice('create')}>
            <strong>I am a coach and want to set up a squad</strong>
            <span className="muted small">You become the squad's admin, then invite your coaches and athletes.</span>
          </button>
          <button type="button" className={`choice ${mode === 'invite' ? 'choice-on' : ''}`} onClick={() => setChoice('invite')}>
            <strong>Someone sent me an invite link or code</strong>
            <span className="muted small">You join their squad. Your role (athlete or coach) is set by the invite.</span>
          </button>
        </div>
        {mode === 'create' && (
          <form onSubmit={(e) => { e.preventDefault(); run(() => account.createSquad(squadName(), name), 'Squad created. You are its admin.'); }}>
            <label className="field"><span className="field-label">Squad name</span><input id="squad-name" maxLength={80} required /></label>
            <label className="field"><span className="field-label">Your name (optional)</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
            <button className="btn btn-primary" type="submit" disabled={busy}>Create squad and become admin</button>
          </form>
        )}
        {mode === 'invite' && (
          <form onSubmit={(e) => { e.preventDefault(); run(() => account.acceptInvite(token.trim(), name), 'Joined the squad.'); }}>
            {hasInvite && <p className="ok small">You opened an invite link, so the code is filled in.</p>}
            <label className="field"><span className="field-label">Invite code (the end of the link you were sent)</span>
              <input value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} required />
            </label>
            <label className="field"><span className="field-label">Your name (optional)</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
            <button className="btn btn-primary" type="submit" disabled={busy}>Join squad</button>
            <p className="muted small">You will see your role here right after joining.</p>
          </form>
        )}
        <p className="muted small"><strong>Roles:</strong> {ROLE_ABOUT.admin} {ROLE_ABOUT.coach} {ROLE_ABOUT.athlete}</p>
      </>
    );
  } else {
    const st = squad.status;
    body = (
      <>
        <p className="muted small">{ROLE_ABOUT[member.role]}</p>
        {member.role === 'viewer' ? (
          <>
            <p className="small">Viewing <strong>{member.squadName || 'a squad'}</strong>, read only. {STATE_TEXT[st.state]}{st.at && <span className="muted"> · last refreshed {st.at.toLocaleTimeString()}</span>}</p>
            {st.message && <p className="warn">{st.message}</p>}
            <div className="data-actions">
              <button className="btn" onClick={squad.syncNow}>Refresh</button>
              {account.ownMember && <button className="btn" onClick={() => { account.viewSquad(''); onClose(); }}>Back to my squad</button>}
            </div>
            <p className="muted small">Pick another squad with the squad menu at the top of the page.</p>
            <Members account={account} data={data} />
          </>
        ) : account.v2Active ? (
          <>
            <p className="small">Showing squad data. {STATE_TEXT[st.state]}{squad.pending > 0 && ` (${squad.pending} waiting)`}{st.at && <span className="muted"> · last synced {st.at.toLocaleTimeString()}</span>}</p>
            {st.message && <p className="warn">{st.message}</p>}
            <div className="data-actions">
              <button className="btn" onClick={squad.syncNow}>Sync now</button>
              <button className="btn" onClick={() => window.confirm('Go back to the old team-code data in this browser? Your squad data stays in your account.') && account.setV2Active(false)}>Back to team-code data</button>
            </div>
            {member.role !== 'athlete' && <Invites account={account} data={data} />}
            {member.role !== 'athlete' && <Members account={account} data={data} />}
            {member.role === 'athlete' && <p className="muted small">Your coach sets your targets; you can log food, hydration and your weight.</p>}
            <p className="muted small" data-testid="owner-note">{OWNER_VISIBILITY_NOTE}</p>
          </>
        ) : (
          <>
            <p className="small">Switch this browser to your squad data. The old team-code data is kept and not changed.</p>
            <button className="btn btn-primary" onClick={() => account.setV2Active(true)}>Use squad data</button>
          </>
        )}
        {account.platform && member.role !== 'viewer' && <p className="muted small">You are the platform owner: use the squad menu at the top of the page to look at any squad, read only.</p>}
        <div className="data-actions">
          <button className="btn btn-danger" onClick={() => window.confirm('Sign out? Squad data cached in this browser is removed; anything not yet synced is lost.') && account.signOut()}>Sign out</button>
        </div>
      </>
    );
  }

  // Accept-invite shortcut: when signed in with a pending invite and no squad, the form above is prefilled.
  function squadName() { return document.getElementById('squad-name')?.value ?? ''; }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Account" onClick={(e) => e.stopPropagation()}>
        <header className="card-head"><h2>Account</h2><button className="btn btn-ghost" onClick={onClose} aria-label="Close">✕</button></header>
        {account.authError && <p className="field-error">{account.authError}</p>}
        {session && (
          <div className="who">
            <div className="small">Signed in as <strong>{session.user.email}</strong></div>
            <div className="who-role">
              <span className={`role-badge role-${badge.kind}`}>{badge.text}</span>
              <strong>{roleLine(session, member, athleteName)}</strong>
            </div>
          </div>
        )}
        {body}
        {msg && <p className={msg.ok ? 'ok small' : 'field-error'} role="status">{msg.text}</p>}
      </div>
    </div>
  );
}
