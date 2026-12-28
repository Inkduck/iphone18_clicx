import React from 'react';
import { fmt } from './ui.jsx';

/** Circular gauge. `pct` is 0–100 or null (empty track). Colour comes from the `tone` class. */
export function Ring({ pct, value, unit, label, sub, tone = 'carb', size = 92, stroke = 9 }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = pct == null ? 0 : pct;
  return (
    <div className="ring" style={{ '--ring': `${size}px` }}>
      <div className="ring-gauge">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
          <circle className="ring-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} fill="none" />
          <circle className={`ring-fill ring-${tone}`} cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} fill="none"
            strokeLinecap="round" strokeDasharray={`${(c * p) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
        </svg>
        <div className="ring-value" role="img" aria-label={`${label ?? ''} ${value}${unit ? ` ${unit}` : ''}`}>
          <span>{value}</span>{unit && <small>{unit}</small>}
        </div>
      </div>
      {label && <div className="ring-label">{label}</div>}
      {sub && <div className="ring-sub">{sub}</div>}
    </div>
  );
}

/** Simple carb / protein / fat share of energy. */
export function MacroSplit({ split, kcal }) {
  if (!split) return <p className="muted small">Nothing logged today yet.</p>;
  return (
    <div className="macro">
      <div className="macro-bar" role="img" aria-label={`Carbs ${split.carbs}%, protein ${split.protein}%, fat ${split.fat}%`}>
        <i className="m-carb" style={{ width: `${split.carbs}%` }} />
        <i className="m-protein" style={{ width: `${split.protein}%` }} />
        <i className="m-fat" style={{ width: `${split.fat}%` }} />
      </div>
      <div className="macro-legend small">
        <span><b className="dot m-carb" /> Carbs {split.carbs}%</span>
        <span><b className="dot m-protein" /> Protein {split.protein}%</span>
        <span><b className="dot m-fat" /> Fat {split.fat}%</span>
      </div>
      <p className="muted small">{fmt(kcal)} kcal logged · share of energy from the foods logged.</p>
    </div>
  );
}
