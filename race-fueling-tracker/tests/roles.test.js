import { describe, it, expect } from 'vitest';
import { roleLine, roleBadge, ROLE_ABOUT } from '../src/lib/roles.js';

const session = { user: { id: 'u', email: 'a@b.co' } };
describe('role text', () => {
  it('says plainly who you are in the squad', () => {
    expect(roleLine(null, null)).toBeNull();
    expect(roleLine(session, null)).toBe('Role: not in a squad yet');
    expect(roleLine(session, { role: 'admin', squadName: 'Team A' })).toBe('Role: Admin of Team A');
    expect(roleLine(session, { role: 'coach', squadName: 'Team A' })).toBe('Role: Coach of Team A');
    expect(roleLine(session, { role: 'athlete', squadName: 'Team A', displayName: 'Ann' })).toBe('Role: Athlete (Ann) in Team A');
    expect(roleLine(session, { role: 'athlete', squadName: 'Team A', displayName: '' }, 'Bo')).toBe('Role: Athlete (Bo) in Team A');
    expect(roleLine(session, { role: 'admin', squadName: '' })).toBe('Role: Admin of your squad');
  });
  it('gives a top-bar badge only when signed in', () => {
    expect(roleBadge(null, null)).toBeNull();
    expect(roleBadge(session, null)).toEqual({ text: 'No squad', kind: 'none' });
    expect(roleBadge(session, { role: 'coach' })).toEqual({ text: 'Coach', kind: 'coach' });
  });
  it('explains every role in one line', () => {
    for (const r of ['admin', 'coach', 'athlete']) expect(ROLE_ABOUT[r].length).toBeGreaterThan(20);
  });
});
