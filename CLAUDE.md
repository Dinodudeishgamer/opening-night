# CLAUDE.md

Opening Night: a private movie-club app (~35 members, Austin). Dino is the only organizer, ever.
Stack: Expo SDK 54 / React Native 0.81 / Expo Router / TypeScript + Supabase (Postgres, RLS, Edge Functions, pg_cron).
Distribution: Android (APK, EAS profile `android-apk`) + iOS TestFlight. App Store appeal pending (guidelines 4.3 / 4.2.6); keep appealing.

## Repo rules

- Single branch: `master`. The GitHub repo is **public** and stays public: never commit secrets, keys, members' personal data, or Dino's phone number. `.env` and `google-services.json` are gitignored; keep them that way.
- Hosted Supabase project: ref `vabgqjbgkhovgzylhezp` (only this one).
- Never print Supabase keys or secrets in command output.
- `npx supabase config push` applies immediately in agent sessions even if you answer "n". Treat it as a deploy, never as a preview.

## Role

- Mainly features and bug fixes. Live data fixes only when Dino asks.
- Goal: the app runs without Claude. If Dino keeps asking for the same manual task, suggest making it a feature.

## Commands

```bash
npm test                 # all suites: functions + db (PGlite, no Docker) + lib
npm run test:db          # migrations + workflow + structural security checks
npm run test:functions   # Edge Functions, network stubbed
npm run test:lib         # pure app logic
npm run lint
npm run typecheck
npx expo export --platform ios   # verify the iOS bundle compiles
```

Hosted sanity check (always rolls back): `npx supabase db query --linked -f supabase/tests/hosted-rollback-check.sql`

## Shipping

- Run the full test suite (`npm test`, `npm run lint`, `npm run typecheck`) before any live change.
- When tests pass, ship right away:
  1. Apply migrations: `npx supabase db push`
  2. Deploy changed Edge Functions by name: `npx supabase functions deploy <name> --use-api` (never a bare deploy; `owner-bootstrap` must not be deployed)
  3. Commit + push to `master`
  4. `eas update --channel production --environment production --message "<what changed>" --non-interactive`
- If a migration changes a function an Edge Function calls: deploy the Edge Function first (when it works against both shapes), then the migration.
- Schema changes that only ADD ship automatically, and so do changes to an existing function's behavior, as long as tests pass. Only REMOVING or RENAMING (tables, columns, functions, Edge Functions) needs Dino's yes.
- New native modules or native builds (TestFlight / Google Play / APK): walk Dino through it. A native change needs a raised `version` in app.json (it is the `runtimeVersion`) so OTA updates don't reach older builds.

## Ask Dino first

- Manually sending notifications to members (automated app notifications are fine).
- Deleting or wiping data, or any bulk change: show what will be affected first.
- Anything that costs money (the project is kept on free tiers; e.g. no SMS/Twilio).
- Redesigns: show a mockup/screenshot and wait for a yes.

## Data

- OK to read real member data to debug. Check the database before acting on assumptions.

## Architecture (see docs/architecture.md, docs/operations.md)

- Source of truth for the schema: `supabase/migrations/`.
- The app has no direct table writes. Every write is an RPC: `public.<name>` (SECURITY INVOKER wrapper) -> `private.<name>_impl` (SECURITY DEFINER), granted via `private.grant_rpc(name, role)`. `supabase/tests/security.test.ts` fails otherwise.
- Sign-in is an invite code only (no passwords, email, or SMS). A new code replaces the old login.
- A night's stage is derived from timestamps, never stored.
- Notifications are server-side: writing an inbox row pushes immediately; a 5-minute `pg_cron` tick handles reminders/retries.
- Scores are 0.00-5.00 (`MAX_SCORE` in `src/lib/format.ts`). Never a 10-point scale.

## Design

- Letterboxd-like, marquee gold, light and dark. `Section` = something you read; `Card` = something you do (`elevated` = your turn). UI kit in `src/components/ui`.
- Dates are en-US 12-hour. Check layouts at iPhone width (390px).
- To preview screens without a login, use the mock backend in `scripts/dev-mock-backend.ts` (steps in its header; remove before committing).

## Style

- Fully technical summaries are fine. End with what Dino needs to do, if anything.
