// Plain-words role text for the Account screen and the top-bar badge.
export const ROLE_LABEL = { admin: 'Admin', coach: 'Coach', athlete: 'Athlete' };

export const ROLE_ABOUT = {
  admin: 'Admin: runs the squad. Everything a coach can do, plus invite and remove coaches, change roles, rename or delete the squad.',
  coach: 'Coach: manages athletes, their targets and the food library, and invites athletes.',
  athlete: 'Athlete: logs your own food, hydration and weight. Your targets come from your coach.',
};

/** "Role: Admin of Team A", "Role: Athlete (Ann) in Team A", "Role: not in a squad yet". Null when signed out. */
export function roleLine(session, member, athleteName = '') {
  if (!session) return null;
  if (!member) return 'Role: not in a squad yet';
  const squad = member.squadName || 'your squad';
  if (member.role === 'athlete') {
    const who = member.displayName || athleteName;
    return `Role: Athlete${who ? ` (${who})` : ''} in ${squad}`;
  }
  return `Role: ${ROLE_LABEL[member.role] ?? member.role} of ${squad}`;
}

/** Short badge for the top bar: { text, kind } or null when signed out. */
export function roleBadge(session, member) {
  if (!session) return null;
  if (!member) return { text: 'No squad', kind: 'none' };
  return { text: ROLE_LABEL[member.role] ?? member.role, kind: member.role };
}
