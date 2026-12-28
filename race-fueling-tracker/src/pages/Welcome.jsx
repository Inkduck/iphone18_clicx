import React, { useState } from 'react';
import { MIN_PASSWORD, friendlyAuthError } from '../lib/auth.js';

function Shell({ children }) {
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="welcome-brand"><span className="welcome-mark" aria-hidden>⚡</span><strong>Race Fueling Tracker</strong></div>
        {children}
      </div>
    </div>
  );
}

const POINTS = [
  { icon: '🍚', tone: 'carb', title: 'Daily carb target', text: 'Worked out from the days to your race and body weight.' },
  { icon: '💧', tone: 'fluid', title: 'Food and fluid log', text: "See today's progress at a glance." },
  { icon: '👥', tone: 'race', title: 'Coach and athletes', text: 'Coaches manage the squad. Athletes see only their own data.' },
];

/** Signed-out landing page: value statement, sign-in / create account, and a small link for this-device-only use. */
export function Welcome({ account, onLocal }) {
  const [mode, setMode] = useState('signin'); // signin | signup | forgot
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const switchMode = (m) => { setMode(m); setMsg(null); };
  const run = async (fn) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (err) { setMsg({ ok: false, text: friendlyAuthError(err) }); } finally { setBusy(false); }
  };
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      if (mode === 'forgot') {
        await account.sendReset(email);
        setMsg({ ok: true, text: 'If this email has an account, a reset link is on its way. Open it on this device.' });
        return;
      }
      const pw = password;
      setPassword(''); // never keep it longer than the request
      if (mode === 'signup') {
        const r = await account.signUp(email, pw);
        if (!r.session) { setMsg({ ok: true, text: 'Account created. Check your email and open the confirmation link, then sign in here.' }); setMode('signin'); }
      } else {
        await account.signInWithPassword(email, pw);
      }
    });
  };
  return (
    <Shell>
      <h1 className="welcome-title">Plan your fueling with confidence</h1>
      <p className="welcome-sub">Track carbs, fluid and race-day plans for you or your whole squad, all in one place.</p>
      <section className="card welcome-points">
        {POINTS.map((p) => (
          <div className="welcome-point" key={p.title}>
            <span className={`welcome-ico tone-${p.tone}`} aria-hidden>{p.icon}</span>
            <div><strong>{p.title}</strong><span className="muted small">{p.text}</span></div>
          </div>
        ))}
      </section>
      <section className="card">
        {account.pendingInvite && <p className="ok small">You opened an invite link. Sign in or create an account to accept it. The code is kept for you.</p>}
        {account.authError && <p className="field-error">{account.authError}</p>}
        <form onSubmit={submit}>
          {mode !== 'forgot' ? (
            <div className="seg" role="tablist" aria-label="Sign in or create account">
              <button type="button" role="tab" aria-selected={mode === 'signin'} className={`seg-btn ${mode === 'signin' ? 'seg-on' : ''}`} onClick={() => switchMode('signin')}>Sign in</button>
              <button type="button" role="tab" aria-selected={mode === 'signup'} className={`seg-btn ${mode === 'signup' ? 'seg-on' : ''}`} onClick={() => switchMode('signup')}>Create account</button>
            </div>
          ) : <p className="small">Enter your email and we send a link to choose a new password.</p>}
          <label className="field"><span className="field-label">Email</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          </label>
          {mode !== 'forgot' && (
            <label className="field"><span className="field-label">Password{mode === 'signup' ? ` (at least ${MIN_PASSWORD} characters)` : ''}</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} minLength={mode === 'signup' ? MIN_PASSWORD : undefined} required />
            </label>
          )}
          <button className="btn btn-primary welcome-cta" type="submit" disabled={busy}>{mode === 'signup' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : 'Sign in'}</button>
          <p className="small center">
            {mode === 'forgot'
              ? <button type="button" className="link" onClick={() => switchMode('signin')}>Back to sign in</button>
              : <button type="button" className="link" onClick={() => switchMode('forgot')}>Forgot password?</button>}
          </p>
        </form>
        {msg && <p className={msg.ok ? 'ok small' : 'field-error'} role="status">{msg.text}</p>}
      </section>
      <p className="center small"><button type="button" className="link link-quiet" onClick={onLocal}>Use on this device only, without an account</button></p>
      <p className="center muted small">Opens with sample data. Everything stays in this browser and is not synced to other devices. Your existing team code and backups still work there.</p>
    </Shell>
  );
}

/** Password reset: shown after the user opens the link from a reset email. */
export function ResetPassword({ account }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    const next = pw; setPw(''); setBusy(true); setMsg(null);
    try { await account.setNewPassword(next); } catch (err) { setMsg(friendlyAuthError(err)); } finally { setBusy(false); }
  };
  return (
    <Shell>
      <h1 className="welcome-title">Choose a new password</h1>
      <section className="card">
        <form onSubmit={submit}>
          <label className="field"><span className="field-label">New password (at least {MIN_PASSWORD} characters)</span>
            <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" minLength={MIN_PASSWORD} required />
          </label>
          <button className="btn btn-primary welcome-cta" type="submit" disabled={busy}>Save new password</button>
        </form>
        {msg && <p className="field-error" role="status">{msg}</p>}
      </section>
    </Shell>
  );
}

/** Signed in but not in a squad yet: coach sets one up, or someone joins with an invite. */
export function NoSquad({ account, onLocal }) {
  const hasInvite = !!account.pendingInvite;
  const [choice, setChoice] = useState(hasInvite ? 'invite' : null);
  const [squadName, setSquadName] = useState('');
  const [name, setName] = useState('');
  const [token, setToken] = useState(account.pendingInvite ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async (fn) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (err) { setMsg(friendlyAuthError(err)); setBusy(false); }
  };
  return (
    <Shell>
      <p className="welcome-who"><span className="role-badge role-none">Not in a squad yet</span> <span className="muted small">{account.session.user.email}</span></p>
      <h1 className="welcome-title">Welcome</h1>
      <p className="welcome-sub">Choose how you want to start.</p>
      <div className="choice-list">
        <button type="button" className={`choice ${choice === 'create' ? 'choice-on' : ''}`} onClick={() => setChoice('create')}>
          <strong>I am a coach</strong>
          <span className="muted small">Set up a squad, then invite your athletes and other coaches. You become the squad's admin.</span>
        </button>
        <button type="button" className={`choice ${choice === 'invite' ? 'choice-on' : ''}`} onClick={() => setChoice('invite')}>
          <strong>I have an invite</strong>
          <span className="muted small">Paste the link or code your coach sent. Your role is set by the invite.</span>
        </button>
      </div>
      {choice === 'create' && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); run(() => account.createSquad(squadName, name)); }}>
          <label className="field"><span className="field-label">Squad name</span><input value={squadName} onChange={(e) => setSquadName(e.target.value)} maxLength={80} required /></label>
          <label className="field"><span className="field-label">Your name (optional)</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
          <button className="btn btn-primary welcome-cta" type="submit" disabled={busy}>Create squad</button>
        </form>
      )}
      {choice === 'invite' && (
        <form className="card" onSubmit={(e) => { e.preventDefault(); run(() => account.acceptInvite(token.trim(), name)); }}>
          {hasInvite && <p className="ok small">You opened an invite link, so the code is filled in.</p>}
          <label className="field"><span className="field-label">Invite code (the end of the link you were sent)</span>
            <input value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} required />
          </label>
          <label className="field"><span className="field-label">Your name (optional)</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
          <button className="btn btn-primary welcome-cta" type="submit" disabled={busy}>Join squad</button>
        </form>
      )}
      {msg && <p className="field-error" role="status">{msg}</p>}
      <p className="center small">
        <button type="button" className="link link-quiet" onClick={onLocal}>Continue on this device only</button>
        {' · '}
        <button type="button" className="link link-quiet" onClick={() => account.signOut()}>Sign out</button>
      </p>
    </Shell>
  );
}
