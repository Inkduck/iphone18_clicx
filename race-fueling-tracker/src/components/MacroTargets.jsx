import React from 'react';
import { fmt } from './ui.jsx';
import { entriesFor, macroTargets, sumEntries } from '../lib/calc.js';

/**
 * Protein / fat targets the coach has set, with what was eaten that day. Renders nothing when no
 * target is set. Informational only: no warnings and no "make up the difference" messages.
 */
export default function MacroTargets({ data, athlete, date }) {
  const targets = macroTargets(athlete, date, data.dayPlans?.[athlete.id]?.[date]);
  if (targets.length === 0) return null;
  const totals = sumEntries(entriesFor(data, athlete.id, date));
  return (
    <div className="macro-targets" aria-label="Protein and fat targets set by your coach">
      <div className="muted small">Protein &amp; fat targets · set by coach</div>
      {targets.map((m) => {
        const eaten = totals[m.key] ?? 0;
        const pct = m.targetG > 0 ? Math.round((eaten / m.targetG) * 100) : null;
        return (
          <div className="macro-row" key={m.key}>
            <div className="macro-head">
              <strong>{m.label}</strong>{m.source === 'day' && <span className="muted small"> · set for this day</span>}
              <span className="small">
                {fmt(eaten)} g{m.targetG != null ? <> of {fmt(m.targetG)} g · {pct}%</> : <span className="muted"> · add body weight to see the gram target ({fmt(m.gPerKg, 1)} g/kg)</span>}
              </span>
            </div>
            {m.targetG != null && (
              <div className="progress progress-sm" role="progressbar" aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={`${m.label} progress`}>
                <div className="progress-fill tone-mid" style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
