import { describe, it, expect } from 'vitest';
import { macroSplit, ringPct, countdown, fluidToday, insight, dayOverview } from '../src/lib/dashboard.js';

describe('macroSplit', () => {
  it('splits energy 4/4/9 and sums to 100', () => {
    const s = macroSplit({ carbs: 100, protein: 25, fat: 20 }); // 400 / 100 / 180
    expect(s).toEqual({ carbs: 59, protein: 15, fat: 26 });
    expect(s.carbs + s.protein + s.fat).toBe(100);
  });
  it('returns null when nothing is logged', () => {
    expect(macroSplit({ carbs: 0, protein: 0, fat: 0 })).toBeNull();
    expect(macroSplit(null)).toBeNull();
  });
});

describe('ringPct', () => {
  it('clamps and keeps null', () => {
    expect(ringPct(150)).toBe(100);
    expect(ringPct(-5)).toBe(0);
    expect(ringPct(null)).toBeNull();
  });
});

describe('countdown', () => {
  it('fills over the last 14 days', () => {
    expect(countdown('2026-01-15', '2026-01-01').pct).toBe(0);
    expect(countdown('2026-01-15', '2026-01-08')).toEqual({ days: 7, pct: 50 });
    expect(countdown('2026-01-15', '2026-01-15')).toEqual({ days: 0, pct: 100 });
    expect(countdown('2026-02-15', '2026-01-15').pct).toBe(0);
  });
  it('is null without a valid date', () => {
    expect(countdown('', '2026-01-01')).toBeNull();
  });
});

describe('fluidToday', () => {
  const data = {
    hydration: [
      { athleteId: 'a', date: '2026-01-01', waterMl: 500, sportsDrinkMl: 250 },
      { athleteId: 'a', date: '2026-01-02', waterMl: 999 },
      { athleteId: 'b', date: '2026-01-01', waterMl: 999 },
    ],
    hydrationTargets: { a: { fluidMl: 1500 } },
  };
  it('sums only that athlete and day, against their own target', () => {
    const f = fluidToday(data, 'a', '2026-01-01');
    expect(f.ml).toBe(750);
    expect(f.pct).toBe(50);
  });
  it('has no percentage without a target', () => {
    expect(fluidToday(data, 'b', '2026-01-01').pct).toBeNull();
  });
});

describe('insight', () => {
  const base = { t: { phase: 'normal' }, race: { days: 3, pct: 80 }, entryCount: 2 };
  it('asks for weight when there is no target', () => {
    expect(insight({ ...base, carbs: { target: null } }).title).toMatch(/body weight/);
  });
  it('reports grams to go without pushing a catch-up', () => {
    const r = insight({ ...base, carbs: { target: 400, consumed: 100, remaining: 300, pct: 25 } });
    expect(r.title).toBe('300 g of carbs to go');
    expect(r.text).toMatch(/no need to catch up/);
    expect(r.text).toMatch(/3 days to the race/);
  });
  it('says on target within 90–110%', () => {
    expect(insight({ ...base, carbs: { target: 400, consumed: 380, remaining: 20, pct: 95 } }).title).toBe('On target');
  });
  it('notes when above target', () => {
    expect(insight({ ...base, carbs: { target: 400, consumed: 480, remaining: -80, pct: 120 } }).title).toBe('Above the carb target');
  });
  it('handles an empty diary', () => {
    expect(insight({ ...base, entryCount: 0, carbs: { target: 400, consumed: 0, remaining: 400, pct: 0 } }).title).toBe('Nothing logged yet');
  });
});

describe('dayOverview', () => {
  it('combines target, totals and fluid', () => {
    const athlete = { id: 'a', weightKg: 60, raceDate: '2026-01-10', dailyCarbGPerKg: 5 };
    const data = {
      athletes: [athlete], dayPlans: {}, hydrationTargets: {}, hydration: [],
      diary: [{ athleteId: 'a', date: '2026-01-01', carbs: 100, protein: 20, fat: 10, kcal: 520 }],
    };
    const o = dayOverview(data, athlete, '2026-01-01');
    expect(o.totals.carbs).toBe(100);
    expect(o.carbs.target).toBe(300);
    expect(o.carbs.pct).toBe(33);
    expect(o.split).not.toBeNull();
    expect(o.race.days).toBe(9);
  });
});
