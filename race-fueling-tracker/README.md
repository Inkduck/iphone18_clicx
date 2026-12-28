# Race Fueling Tracker

A local-only, mobile-first web app for a small group of endurance athletes (triathlon, trail 20K, half marathon). Use it to manage profiles, set personalised carbohydrate targets and carb-loading plans, keep a daily food diary, and plan and track race-day fueling.

- React 18 + Vite, plain JavaScript and CSS. No runtime dependencies beyond React.
- All data lives in your browser's `localStorage` (versioned schema). There is no server, no cloud service, and no API keys.
- Works offline once `npm install` has run.

## Run

```bash
cd race-fueling-tracker
npm install
npm run dev
```

Open http://localhost:5173/

Other scripts: `npm test` (unit tests for calculations and data integrity), `npm run build`.

## Features

- **Dashboard**: athlete count, upcoming races with countdowns, and for the selected athlete today's target, consumed, remaining, % achieved and prep phase. Also a comparison table for the whole team.
- **Athletes**: add, edit and delete profiles. Five illustrative *Sample* athletes are seeded. Weight changes are recorded with a date, so earlier days keep their original targets.
- **Carb Loading**: target (g/day) = weight (kg) × g/kg/day. Includes guidance ranges (3–5, 5–7, 8–12) and a phase selector (Normal, D-7…D-4, D-3, D-2, D-1, Race day, Recovery). The D-7 → D+2 calendar shows target, actual and remaining for each day. Suggestions scale with expected race duration, so short races don't get an aggressive carb load. Every value can be overridden.
- **Food Diary**: meal groups, add/edit/delete with live totals (carbs, protein, fat, kcal, fluid, sodium), date navigation, and copying meals from another day. Also an optional hydration log measured against your own targets.
- **Race Day**: planned carbs = g/h × duration. Generates an editable timeline with clock times, and each item can be marked Planned, Consumed, Skipped or Replaced. Shows actual g/h, cumulative and hour-by-hour plan vs actual.
  - Triathlon: Swim, T1, Bike, T2 and Run segments. No fueling is scheduled in the swim or transitions, and bike and run have separate products and intervals.
  - Trail and half marathon: schedule by time interval or by aid/water stations (km). Trail plans also take elevation gain and aid-station notes.
- **Food Database**: ten generic foods with estimated values. Add, edit, delete and search, with optional proportional scaling when the serving size changes, and "Add to meal log".
- **Data**: export and import JSON (validated before anything is replaced), export food logs as CSV, and reset to demo data.

## Notes

Nutrition values and suggestions are general estimates and guidance, not medical advice. Use rates the athlete has practised in training.

## Vercel (optional)

The repo-root `vercel.json` builds this app at the site root (https://ntc-race-fueling-tracker.vercel.app/), moves the existing queue-ticket page to `/queue/`, and redirects the old `/race` and `/race/*` links to `/`. Your data still stays in each visitor's own browser; nothing is synced between people.

## Team sync with Supabase (optional)

Without setup, the app works locally exactly as before. With setup, a team shares one copy of the data across all browsers and phones.

1. In the Supabase project, open **SQL Editor**, paste `supabase/schema.sql`, and click **Run**.
2. `src/lib/supabaseConfig.js` already points at the same Supabase project as the queue-ticket page. All names here start with `rft_`, so nothing clashes with the queue app's tables and functions. To use a different project, edit that file or set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then rebuild.
3. In the app, open **Data → Create team from this browser's data**. Share the team code or join link with the athletes. Each of them opens **Data → Join team** once.

How it works:
- **Local-first:** every edit is saved in the browser first, then pushed to Supabase about 1.5 s later. The app checks for teammates' changes every 20 s and whenever the tab regains focus. It keeps working offline and syncs once you're back online.
- **Merging:** changes are merged per record, so two people logging food at the same time keep both entries. If two devices edit the very same record, the last save wins.
- **Per device:** the selected athlete and the current page are not synced.
- **Security:** the anon key cannot read or write the table directly; it can only call `rft_get` and `rft_save`, and both require the team code. Only a SHA-256 hash of the code is stored. Anyone who has the code can view and edit the team's data, so share it only with your team.
