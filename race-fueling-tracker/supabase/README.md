# Supabase

| File | What it is |
|---|---|
| `schema.sql` | **Live today.** Team-code sync (one shared JSON blob per team code). |
| `schema-v2.sql` | **Next version.** Accounts, coach/athlete roles and per-athlete privacy enforced by Row Level Security. Independent of `schema.sql`; safe to run alongside it. Re-runnable. |
| `schema-v3.sql` | **Admin role.** Run after v2. Adds `admin` (squad creator; manages coaches, members and the squad), coach invite links and member management. Existing squad creators become admins. Re-runnable. |
| `tests/` | Access-control tests for `schema-v2.sql`. |

## Who can do what (schema v2)

| Data | Coach | Athlete (own data only) |
|---|---|---|
| Athlete profile, race date | read / write | read |
| Targets: day plans, race plans | read / write | read |
| Food library | read / write | read |
| Food log, hydration, sweat tests, race actuals | read | read / write |
| Weight | read / write | read / write |
| Another athlete's anything | n/a | **no access** |
| Anonymous (not signed in) | no access | no access |

Joining: a coach creates a one-time invite for an athlete (`rft_create_invite`),
the athlete signs in and redeems it (`rft_accept_invite`). Only a hash of the
token is stored. Memberships can only be created through those two RPCs.

## Running the access tests

```
npm run test:rls
```

Starts a throwaway local PostgreSQL (needs the server binaries: `initdb`, `pg_ctl`,
`psql`), loads a small stand-in for Supabase Auth, applies `schema-v2.sql` twice,
then runs ~110 assertions as coach, athletes, another squad's coach and an
anonymous caller. No Supabase account or network is needed.

The tests run against plain PostgreSQL, not Supabase itself. After running the
schema in your project, repeat the two-account check described in the PR before
trusting it with real data.
