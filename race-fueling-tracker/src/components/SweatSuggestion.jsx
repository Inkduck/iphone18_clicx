import React, { useState } from 'react';
import { fmt } from './ui.jsx';
import { calcSweatTest, fluidRange, primarySweatTest, applyToHydration, applyToRacePlan, clearRacePlanSweat, sweatTestsFor } from '../lib/sweat.js';
import { formatDate } from '../lib/dates.js';

const l2 = (v) => fmt(v, 2);

function useChosenTest(data, athlete) {
  const [pickedId, setPickedId] = useState(null);
  const list = sweatTestsFor(data, athlete.id);
  const test = list.find((t) => t.id === pickedId) ?? primarySweatTest(data, athlete.id);
  return { test, list, setPickedId };
}

function Picker({ list, test, setPickedId, go }) {
  return (
    <div className="row-actions">
      {list.length > 1 && (
        <select className="input-auto" aria-label="Sweat test to use" value={test.id} onChange={(e) => setPickedId(e.target.value)}>
          {list.map((t) => <option key={t.id} value={t.id}>{formatDate(t.date)} · {t.conditions.join(' / ') || t.sport}{t.primary ? ' (primary)' : ''}</option>)}
        </select>
      )}
      <button className="btn btn-small" onClick={() => go('sweat')}>Sweat tests</button>
    </div>
  );
}

/** Hydration page: offers a result as a free-text strategy note. Never sets a fluid or sodium number. */
export function HydrationSweat({ data, update, athlete, go }) {
  const { test, list, setPickedId } = useChosenTest(data, athlete);
  if (!test) {
    return <p className="muted small">No sweat test yet. <button className="link" onClick={() => go('sweat')}>Do a sweat test</button> to get a personal starting point.</p>;
  }
  const range = fluidRange(test);
  const note = data.hydrationTargets[athlete.id]?.note ?? '';
  const applied = note.startsWith(`Sweat test ${test.date}:`);
  return (
    <div className="sweat-apply">
      <h3>From sweat test · {formatDate(test.date)}{test.conditions.length > 0 && ` · ${test.conditions.join(' / ')}`}</h3>
      <div className="small">Sweat rate <b>{l2(range.ratePerHour)} L/h</b>. A starting range to practise during similar sessions is <b>{l2(range.low)}–{l2(range.high)} L/h</b>, never above your sweat rate. Sodium needs vary; no sodium target is suggested here.</div>
      <div className="row-actions">
        <button className="btn btn-small btn-primary" disabled={applied} onClick={() => update((d) => applyToHydration(d, athlete.id, test))}>{applied ? 'Added to strategy note' : 'Add to strategy note'}</button>
        <Picker list={list} test={test} setPickedId={setPickedId} go={go} />
      </div>
    </div>
  );
}

/** Race Day page: the user picks a fluid rate inside the suggested range; it is stored on the race plan. */
export function RaceDaySweat({ data, update, athlete, plan, hours, plannedFluidMl, go }) {
  const { test, list, setPickedId } = useChosenTest(data, athlete);
  const range = test ? fluidRange(test, hours) : null;
  const applied = plan.sweatFluid;
  const [pick, setPick] = useState(null);
  if (!test || !range) {
    return <p className="muted small">No sweat test yet. <button className="link" onClick={() => go('sweat')}>Do a sweat test</button> to get a personal fluid range for race day.</p>;
  }
  const value = pick ?? applied?.lPerHour ?? Math.round(((range.low + range.high) / 2) * 20) / 20;
  const v = Math.min(Math.max(Number(value), 0), range.high);
  const c = calcSweatTest(test);
  const estLossPct = hours > 0 ? Math.max(0, ((range.ratePerHour - v) * hours) / Number(test.weightBeforeKg)) * 100 : null;
  return (
    <div className="sweat-apply">
      <h3>From sweat test · {formatDate(test.date)}{test.conditions.length > 0 && ` · ${test.conditions.join(' / ')}`}</h3>
      <div className="small">Sweat rate <b>{l2(c.ratePerHour)} L/h</b>. For {fmt(hours, 2)} h, about <b>{l2(range.low)}–{l2(range.high)} L/h</b> keeps losses near 2% without drinking more than you sweat.</div>
      <label className="field">
        <span className="field-label">Fluid per hour: {l2(v)} L/h (max {l2(range.high)})</span>
        <input type="range" min="0" max={Math.max(range.high, 0.05)} step="0.05" value={v} onChange={(e) => setPick(Number(e.target.value))} aria-valuetext={`${l2(v)} litres per hour`} />
      </label>
      <div className="small muted">
        Plan total ≈ {l2(v * hours)} L{estLossPct != null && ` · estimated loss ≈ ${fmt(estLossPct, 1)}% of body mass at this sweat rate`}.
        {plannedFluidMl > 0 && ` Timeline currently schedules ${fmt(plannedFluidMl / 1000, 2)} L.`}
      </div>
      {applied && <div className="small ok">Applied: {l2(applied.lPerHour)} L/h from the {formatDate(applied.testDate)} test.</div>}
      <div className="row-actions">
        <button className="btn btn-small btn-primary" onClick={() => update((d) => applyToRacePlan(d, athlete.id, test, v))}>{applied ? 'Update plan' : 'Apply to race plan'}</button>
        {applied && <button className="btn btn-small" onClick={() => update((d) => clearRacePlanSweat(d, athlete.id))}>Remove</button>}
        <Picker list={list} test={test} setPickedId={setPickedId} go={go} />
      </div>
      <p className="muted small">Missed a station? Don't drink double at the next one. Practise any drinking plan in training first.</p>
    </div>
  );
}
