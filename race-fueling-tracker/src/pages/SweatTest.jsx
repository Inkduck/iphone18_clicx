import React, { useMemo, useState } from 'react';
import { Card, Field, Stat, Badge, Empty, fmt } from '../components/ui.jsx';
import {
  SPORTS, CONDITIONS, SALT_SIGNS, LOSS_FLAG_PCT, calcSweatTest, fluidRange, saltEstimate,
  sweatTestsFor, summarizeByCondition, addSweatTest, updateSweatTest, deleteSweatTest, setPrimarySweatTest,
} from '../lib/sweat.js';
import { formatDate } from '../lib/dates.js';

const blank = (athlete, today) => ({
  date: today, sport: 'Run', conditions: [], tempC: '', humidityPct: '',
  weightBeforeKg: athlete.weightKg === '' ? '' : String(athlete.weightKg), weightAfterKg: '',
  fluidMl: '', urineMl: '', durationMin: '60', saltSigns: [], notes: '',
});
const fromTest = (t) => ({ ...t, tempC: String(t.tempC), humidityPct: String(t.humidityPct), weightBeforeKg: String(t.weightBeforeKg),
  weightAfterKg: String(t.weightAfterKg), fluidMl: String(t.fluidMl || ''), urineMl: String(t.urineMl || ''), durationMin: String(t.durationMin) });
const toggle = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const l2 = (v) => fmt(v, 2);

function Result({ f }) {
  const c = calcSweatTest(f);
  const range = fluidRange(f);
  if (!c.valid) {
    return <p className="warn">Enter weights between 25 and 250 kg and a duration above 0 min to see the result.</p>;
  }
  const over = c.pctLost > LOSS_FLAG_PCT;
  return (
    <div aria-live="polite">
      <div className="sweat-rate"><span className="sweat-rate-num">{l2(c.ratePerHour)}</span><span className="muted"> L/h sweat rate</span></div>
      <div className="stat-grid stat-grid-top">
        <Stat label="Sweat lost" value={l2(c.sweatL)} unit="L" />
        <Stat label="Weight change" value={`${c.gained ? '+' : '−'}${fmt(Math.abs(c.lossKg), 1)}`} unit="kg" />
        <Stat label="Body mass lost" value={`${c.pctLost < 0 ? '+' : '−'}${fmt(Math.abs(c.pctLost), 1)}`} unit="%" tone={over ? 'warn' : undefined} />
      </div>
      <p className={over ? 'warn' : 'muted small'}>
        {c.gained ? 'Weight went up: you drank more than you sweated. Drinking more than your sweat rate means gaining weight.'
          : over ? `More than ${LOSS_FLAG_PCT}% of body mass lost in this session, so you likely drank less than you sweated.`
          : `Under ${LOSS_FLAG_PCT}% of body mass lost in this session.`}
      </p>
      {c.inconsistent && <p className="warn">Urine volume is larger than weight loss plus fluid drunk, so the sweat total was set to 0. Check the numbers.</p>}
      {range && (
        <div className="fluid-guide">
          <strong>Suggested fluid range for a {fmt(range.hours * 60)}-min effort like this</strong>
          <div className="range-bar" aria-hidden><div className="range-fill" style={{ left: `${range.high > 0 ? (range.low / range.high) * 100 : 0}%`, right: 0 }} /></div>
          <div className="range-labels small muted"><span>0</span><span>{l2(range.high)} L/h = sweat rate</span></div>
          <p className="small">About <b>{l2(range.low)}–{l2(range.high)} L/h</b>. The top is your sweat rate and is never exceeded. The bottom keeps losses near {LOSS_FLAG_PCT}% of body mass. It is a starting point to practise in training, not a target for everyone.</p>
        </div>
      )}
    </div>
  );
}

function Form({ athlete, today, initial, onSave, onCancel }) {
  const [f, setF] = useState(initial ?? blank(athlete, today));
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const valid = calcSweatTest(f).valid;
  const salt = saltEstimate(f.saltSigns);
  const submit = (e) => { e.preventDefault(); if (valid) onSave({ ...f, athleteId: athlete.id }); };
  return (
    <form onSubmit={submit} className="page">
      <Card title="1 · Session">
        <div className="form-grid">
          <Field label="Date"><input type="date" value={f.date} onChange={set('date')} required /></Field>
          <Field label="Sport"><select value={f.sport} onChange={set('sport')}>{SPORTS.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="Temp (°C)"><input type="number" inputMode="decimal" value={f.tempC} onChange={set('tempC')} /></Field>
          <Field label="Humidity (%)"><input type="number" inputMode="numeric" min="0" max="100" value={f.humidityPct} onChange={set('humidityPct')} /></Field>
          <div className="span-2">
            <span className="field-label">Conditions</span>
            <div className="chips" role="group" aria-label="Conditions">
              {CONDITIONS.map((c) => (
                <button type="button" key={c} aria-pressed={f.conditions.includes(c)} className={`chip ${f.conditions.includes(c) ? 'chip-on' : ''}`}
                  onClick={() => setF((s) => ({ ...s, conditions: toggle(s.conditions, c) }))}>{c}</button>
              ))}
            </div>
          </div>
        </div>
      </Card>
      <Card title="2 · Measurements">
        <p className="muted small">Bathroom scale only. Weigh nude (or in the same dry kit) before and after about 60 minutes at race effort.</p>
        <div className="form-grid">
          <Field label="Weight before (kg)"><input type="number" inputMode="decimal" step="0.1" value={f.weightBeforeKg} onChange={set('weightBeforeKg')} /></Field>
          <Field label="Weight after (kg)"><input type="number" inputMode="decimal" step="0.1" value={f.weightAfterKg} onChange={set('weightAfterKg')} /></Field>
          <Field label="Fluid drunk (ml)"><input type="number" inputMode="numeric" min="0" step="50" value={f.fluidMl} onChange={set('fluidMl')} /></Field>
          <Field label="Urine (ml, if any)"><input type="number" inputMode="numeric" min="0" step="50" value={f.urineMl} onChange={set('urineMl')} /></Field>
          <Field label="Duration (min)"><input type="number" inputMode="numeric" min="1" step="5" value={f.durationMin} onChange={set('durationMin')} /></Field>
          <Field label="Notes"><input value={f.notes} onChange={set('notes')} /></Field>
        </div>
        <p className="muted small">Tip: weigh your bottle before and after for the most accurate fluid number.</p>
      </Card>
      <Card title="3 · Result"><Result f={f} /></Card>
      <Card title="Salty sweater? (rough estimate only)">
        {SALT_SIGNS.map((s) => (
          <label key={s.key} className="inline sweat-sign">
            <input type="checkbox" checked={f.saltSigns.includes(s.key)} onChange={() => setF((x) => ({ ...x, saltSigns: toggle(x.saltSigns, s.key) }))} /> {s.label}
          </label>
        ))}
        <p className="info">{salt.note}</p>
      </Card>
      <div className="row-actions">
        <button className="btn btn-primary" type="submit" disabled={!valid}>{initial ? 'Save changes' : 'Save test'}</button>
        <button className="btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
      <p className="muted small">Field estimate, not a lab test. Practise any drinking plan in training first. Not medical advice.</p>
    </form>
  );
}

function TestCard({ t, athleteName, onEdit, onDelete, onPrimary }) {
  const c = calcSweatTest(t);
  const over = c.pctLost > LOSS_FLAG_PCT;
  return (
    <li className={`entry sweat-card ${t.primary ? 'sweat-primary' : ''}`}>
      <div className="entry-main">
        <div><strong>{formatDate(t.date)} · {t.sport}</strong>{athleteName && <span className="muted small"> · {athleteName}</span>} {t.primary && <Badge tone="accent">Primary</Badge>}</div>
        <div className="chips">
          {t.conditions.map((x) => <span key={x} className="badge">{x}</span>)}
          {t.tempC !== '' && <span className="badge">{fmt(t.tempC)}°C{t.humidityPct !== '' && ` · ${fmt(t.humidityPct)}%`}</span>}
          <span className="badge">{fmt(t.durationMin)} min</span>
        </div>
        <div className="small muted">Drank {fmt(t.fluidMl)} ml{t.urineMl > 0 && ` · urine ${fmt(t.urineMl)} ml`}{t.notes && ` · ${t.notes}`}</div>
      </div>
      <div className="entry-carbs sweat-nums">
        <span>{l2(c.ratePerHour)}<small>L/h</small></span>
        <span className={over ? 'sweat-over' : ''}>{c.pctLost < 0 ? '+' : '−'}{fmt(Math.abs(c.pctLost), 1)}<small>% mass</small></span>
      </div>
      <div className="entry-actions">
        {!t.primary && <button className="btn btn-small" onClick={onPrimary}>Set as primary</button>}
        <button className="btn btn-small" onClick={onEdit}>Edit</button>
        <button className="btn btn-small btn-danger" onClick={onDelete} aria-label="Delete test">✕</button>
      </div>
    </li>
  );
}

export default function SweatTest({ data, update, athlete, today }) {
  const [mode, setMode] = useState('list'); // 'list' | 'new' | { edit: id }
  const [allAthletes, setAllAthletes] = useState(false);
  const [cond, setCond] = useState('All');
  const names = useMemo(() => Object.fromEntries(data.athletes.map((a) => [a.id, a.name])), [data.athletes]);
  const mine = sweatTestsFor(data, athlete.id);
  const scope = allAthletes ? [...(data.sweatTests ?? [])].sort((a, b) => b.date.localeCompare(a.date)) : mine;
  const shown = cond === 'All' ? scope : scope.filter((t) => t.conditions.includes(cond) || (cond === 'Untagged' && !t.conditions.length));
  const bars = summarizeByCondition(scope);
  const maxRate = Math.max(0.01, ...bars.map((b) => b.avgRate));
  const editing = mode?.edit ? (data.sweatTests ?? []).find((t) => t.id === mode.edit) : null;

  if (mode === 'new' || editing) {
    return (
      <div className="page">
        <h1 className="page-title">{editing ? 'Edit sweat test' : 'New sweat test'} · {athlete.name}</h1>
        <Form athlete={athlete} today={today} initial={editing ? fromTest(editing) : null} onCancel={() => setMode('list')}
          onSave={(f) => { update((d) => (editing ? updateSweatTest(d, editing.id, f) : addSweatTest(d, f))); setMode('list'); }} />
      </div>
    );
  }

  const condOptions = ['All', ...CONDITIONS, 'Untagged'];
  return (
    <div className="page">
      <Card title={`Sweat test — ${athlete.name}`} actions={<button className="btn btn-primary" onClick={() => setMode('new')}>+ New test</button>}>
        <p className="muted small">Measure your sweat rate with a bathroom scale. Results can be applied to Hydration and Race Day, only when you choose to.</p>
        <div className="row-actions">
          <label className="inline small"><input type="checkbox" checked={allAthletes} onChange={(e) => setAllAthletes(e.target.checked)} /> All athletes</label>
          <label className="inline small">Conditions <select className="input-auto" value={cond} onChange={(e) => setCond(e.target.value)} aria-label="Filter by conditions">{condOptions.map((c) => <option key={c}>{c}</option>)}</select></label>
        </div>
      </Card>

      {bars.length > 0 && (
        <Card title="Sweat rate by conditions">
          {bars.map((b) => (
            <div className="cond-row" key={b.condition}>
              <span>{b.condition}</span>
              <div className="progress"><div className="progress-fill tone-mid" style={{ width: `${(b.avgRate / maxRate) * 100}%` }} /></div>
              <strong>{l2(b.avgRate)} L/h</strong>
              <span className="muted small">{b.count}×</span>
            </div>
          ))}
          <p className="muted small">Average of the tests shown{allAthletes ? ' (all athletes)' : ''}. A test tagged with several conditions counts in each.</p>
        </Card>
      )}

      <Card title={`Saved tests (${shown.length})`}>
        {shown.length === 0 && <Empty>{scope.length === 0 ? 'No sweat tests yet. Add one to see your sweat rate.' : 'No tests match this filter.'}</Empty>}
        <ul className="entries">
          {shown.map((t) => (
            <TestCard key={t.id} t={t} athleteName={allAthletes ? names[t.athleteId] : null}
              onEdit={() => setMode({ edit: t.id })}
              onPrimary={() => update((d) => setPrimarySweatTest(d, t.id))}
              onDelete={() => window.confirm('Delete this sweat test?') && update((d) => deleteSweatTest(d, t.id))} />
          ))}
        </ul>
        <p className="muted small">The primary test is the one offered in Hydration and Race Day.</p>
      </Card>
    </div>
  );
}
