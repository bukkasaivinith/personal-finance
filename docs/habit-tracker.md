# Habit Tracker setup

1. Apply `supabase/migrations/20261129180000_private_habit_tracker.sql` after the existing migrations. You can paste that file into the Supabase SQL Editor and run it once, or use your usual migration process.
2. In Supabase API settings, add `habit_tracker` to **Exposed schemas**, keeping the other existing schemas. This enables the API to find the new feature. The migration already grants the narrowly scoped permissions it needs; do not apply the documentation's generic `GRANT ALL` examples.
3. Push this commit and let the website redeploy. Open Habit Tracker, create a habit, record a daily update, and refresh to verify it persists.

Supabase's [custom schema guide](https://supabase.com/docs/guides/api/using-custom-schemas) describes the exposed-schema setting. No new API key or privileged browser key is needed.

## Storage and access

All habit-specific tables and functions live in `habit_tracker`, including schedule revisions, daily updates, attachments, and the admin count function. Linked Athlete Hub workouts remain in their existing schema and are read for the signed-in user only.

- Authenticated users can select only their own records through row-level security. Anonymous access and direct table writes are denied.
- Mutations run through owner-checked functions with a fixed search path and the existing active-account and single-device-session checks.
- Version checks reject stale updates instead of overwriting another tab. Related writes and permanent deletion are atomic.
- The admin count function returns only user IDs and habit counts, including archives. Admin accounts cannot read habit names, journals, updates, or attachments through this feature.
- Attachments are private database records, with no public file URLs. Each is limited to 2 MB, with eight per habit/day. HTML and SVG uploads are rejected. Downloads are served as files, not inserted into the page.
- Account deletion cascades through the habit schema. Archiving preserves history; permanent deletion requires an archived habit and a name confirmation in the UI.

## Completion rules

Dates use India Standard Time. Weeks run Monday through Sunday.

- Daily or fixed schedules count only their selected dates. Paused dates and archived intervals are rest days.
- Flexible weekly/monthly targets allow any days and stop appearing as due today once the target is reached. A completed day counts once. Past unchosen dates are rest days; any missing quota is recorded on the period's last eligible day. Targets are capped to available days in a shortened or paused period. Backdated updates remain possible within the habit's dates.
- Simple habits have Completed and Not completed choices. Previously saved partial check-ins still appear in history. Target and limit goals offer 25%, 50%, 75%, 95%, and a custom partial percentage. Target goals also count recorded amounts toward the target. Limit goals count as fully complete when the recorded amount meets the limit.
- Combined completion is total fractional credit divided by scheduled check-ins, including missing flexible quota at the deadline. Partial credit does not turn into a fully completed day.
- The flame shows a full completion streak in red, or a streak that includes a partial check-in in green. Rest days preserve streaks. Skipped and missed check-ins break them. Missing a flexible target by the end of its period also breaks the streak.
- Changes to targets, schedules, pauses, or workout links take effect today. Earlier dates retain the previous schedule. Original start/end dates are fixed after creation.
- CSV, Excel and printable PDF exports are in Settings. Attachments are downloaded separately from Daily Updates. Enable **Include archived history** there and choose an earlier date to read archived notes and download their attachments.

## Verification

Run `npm run typecheck`, `npm run lint`, `node --test tests/habits.test.mjs tests/routing-security.test.mjs tests/ipo-database.test.mjs`, and the Habit Tracker/Admin/navigation tests in `tests/finance-browser.test.mjs`.

Database tests exercise owner isolation, anonymous denial, suspended sessions, admin count-only access, stale versions, rejected direct writes, attachment constraints, and cascading deletion. Browser tests cover creation/edit persistence, rejected saves, partial percentages, autosave retry, navigation protection, calendar details, attachments, archive history, permanent deletion, exports and mobile layout.
