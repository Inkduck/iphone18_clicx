import React from 'react';
import MacroTargets from '../components/MacroTargets.jsx';
import { Card, Stat, TargetSummary, Progress, Badge, fmt } from '../components/ui.jsx';
import { dayTarget, entriesFor, sumEntries, progress, phaseLabel } from '../lib/calc.js';
import { daysBetween, formatDate, isValidISODate } from '../lib/dates.js';
import { raceTypeLabel } from '../lib/fueling.js';
import { dayOverview, insight, ringPct } from '../lib/dashboard.js';
import { Ring, MacroSplit } from '../components/Ring.jsx';

export function daysUntilLabel(raceDate, today) {
  if (!isValidISODate(raceDate)) return 'No race date';
  const d = daysBetween(today, raceDate);
  if (d === 0) return 'Race day!';
  if (d === 1) return 'Tomorrow';
  if (d > 0) return `${d} days`;
  return `${-d} days ago`;
}

export function athleteToday(data, athlete, date) {
  const t = dayTarget(data, athlete, date);
  const consumed = sumEntries(entriesFor(data, athlete.id, date)).carbs;
  return { t, ...progress(t.targetG, consumed) };
}

export default function Dashboard({ data, athlete, today, go, selectAthlete, setDiaryDate }) {
  const ov = dayOverview(data, athlete, today);
  const tip = insight(ov, today);
  const races = [...data.athletes]
    .filter((a) => isValidISODate(a.raceDate))
    .sort((a, b) => a.raceDate.localeCompare(b.raceDate));
  const upcoming = races.filter((a) => daysBetween(today, a.raceDate) >= 0);

  return (
    <div className="page">
      <div className="stat-grid stat-grid-top">
        <Card className="mini"><Stat label="Active athletes" value={data.athletes.length} /></Card>
        <Card className="mini"><Stat label="Upcoming races" value={upcoming.length} /></Card>
        <Card className="mini"><Stat label="Next race" value={upcoming[0] ? daysUntilLabel(upcoming[0].raceDate, today) : '—'}
          sub={upcoming[0]?.name} /></Card>
      </div>

      <Card className="hero" title={athlete.name} actions={
        <button className="btn btn-small" onClick={() => { setDiaryDate(today); go('diary'); }}>Log food</button>
      }>
        <p className="muted small hero-sub">{raceTypeLabel(athlete.raceType)} · {formatDate(athlete.raceDate)} · {phaseLabel(ov.t.phase)}{ov.t.phase !== ov.t.autoPhase && ' (set manually)'}</p>
        <div className="rings">
          <Ring pct={ringPct(ov.carbs.pct)} tone="carb" value={ov.carbs.pct == null ? '—' : `${ov.carbs.pct}%`} label="Carbs"
            sub={ov.carbs.target == null ? 'no target' : `${fmt(ov.carbs.consumed)} / ${fmt(ov.carbs.target)} g`} />
          <Ring pct={ringPct(ov.fluid.pct)} tone="fluid" value={ov.fluid.pct == null ? fmt(ov.fluid.ml) : `${ov.fluid.pct}%`} label="Fluid"
            sub={ov.fluid.target == null ? (ov.fluid.ml > 0 ? 'ml logged · no target' : 'no target set') : `${fmt(ov.fluid.ml)} / ${fmt(ov.fluid.target)} ml`} />
          <Ring pct={ov.race?.pct ?? null} tone="race" value={ov.race ? (ov.race.days >= 0 ? ov.race.days : '✓') : '—'} unit={ov.race && ov.race.days >= 0 ? 'days' : ''}
            label="Race" sub={ov.race ? (ov.race.days > 0 ? 'to race day' : ov.race.days === 0 ? 'race day' : 'done') : 'no race date'} />
        </div>
      </Card>

      <Card className="insight">
        <div className="insight-title"><span aria-hidden>{tip.emoji}</span> {tip.title}</div>
        <p>{tip.text}</p>
        {!ov.t.weightValid && <p className="small muted">Body weight is missing or invalid, so there is no carb target yet.</p>}
      </Card>

      <Card title="Today's food">
        <div className="stat-row">
          <div><strong className="c-carb">{fmt(ov.totals.carbs)}</strong><span>Carbs g</span></div>
          <div><strong className="c-protein">{fmt(ov.totals.protein)}</strong><span>Protein g</span></div>
          <div><strong className="c-fat">{fmt(ov.totals.fat)}</strong><span>Fat g</span></div>
        </div>
        <MacroSplit split={ov.split} kcal={ov.totals.kcal} />
        <MacroTargets data={data} athlete={athlete} date={today} />
        <p className="muted small">Carbs are the focus. Protein and fat are logged totals; targets show only when your coach sets them.</p>
      </Card>

      <Card title="Upcoming races">
        {races.length === 0 ? <p className="muted">No race dates set.</p> : (
          <ul className="race-list">
            {races.map((a) => {
              const d = daysBetween(today, a.raceDate);
              return (
                <li key={a.id} className={d < 0 ? 'past' : ''}>
                  <button className="link-row" onClick={() => { selectAthlete(a.id); go('race'); }}>
                    <span className="race-days">{d >= 0 ? d : '✓'}<small>{d >= 0 ? 'days' : 'done'}</small></span>
                    <span className="race-info">
                      <strong>{a.name}</strong>
                      <span className="muted small">{raceTypeLabel(a.raceType)} · {formatDate(a.raceDate)} {a.raceStartTime && `· ${a.raceStartTime}`}</span>
                    </span>
                    <span className="muted small">{phaseLabel(dayTarget(data, a, today).phase)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <h2 className="section-title">Athlete comparison — today</h2>
      <div className="cmp-grid">
        {data.athletes.map((a) => {
          const r = athleteToday(data, a, today);
          const pr = ringPct(r.pct);
          return (
            <button key={a.id} className={`card cmp-card ${a.id === athlete.id ? 'card-selected' : ''}`} onClick={() => selectAthlete(a.id)} aria-pressed={a.id === athlete.id}>
              <Ring size={56} stroke={8} pct={pr} tone="carb" value={r.pct == null ? '—' : `${r.pct}%`} />
              <span className="cmp-body">
                <strong>{a.name}</strong>
                <span className="muted small">{r.t.weightValid ? `${fmt(r.consumed)} / ${fmt(r.target)} g carbs` : 'no weight set'} · {phaseLabel(r.t.phase)}</span>
                <span className="muted small">{a.sport || '—'} · {formatDate(a.raceDate, { day: 'numeric', month: 'short' })}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
