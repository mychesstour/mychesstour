# Database migrations

How schema changes reach staging and production (#631). The Supabase CLI applies every migration a database hasn't run yet: staging automatically when any release is published, production automatically when a full release is published (#821). Databases are migrated forward, not rebuilt. The exceptions were #696, which flattened the history and reset both databases, and the later flattens, which reset staging only ([Resetting a database](#resetting-a-database)).

## Layout

| Path                                    | What                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/migrations/0001`–`0203` | The schema, built one table at a time ([database-schema-revised.md](database-schema-revised.md#migrating-to-this-schema)). `0001_privileges.sql` comes first, then each table in dependency order as `<NNNN>_<table>_<step>.sql`. The steps are `table` (with its constraints, indexes and the enums it first uses), `functions` with their grants, `triggers`, `rls` (RLS and policies), `storage` and `views`. A step with nothing in it has no file. |
| `supabase/migrations/0204`… | Every change since the last flatten, one file each, applied in filename order.                                                                                                                                                                                                                                                                                                                                                                     |
| `supabase/staging/`                     | Staging-only scripts, run by hand: `seed.sql` (test data), `drop_all.sql` (local teardown), and the QA access scripts ([staging-db-access.md](staging-db-access.md)). Never run on production.                                                                                                                                                                                                                                                     |
| `supabase/tests/`                       | SQL regression suites, run by CI on every PR ([Tests](#tests)). Each prints `ALL SCENARIOS PASSED`.                                                                                                                                                                                                                                                                                                                                                |

`supabase/migrations` is where the CLI looks by default, so it runs from the repo root with no extra setup.

**Migrations are append-only.** The CLI records each one it applies in `supabase_migrations.schema_migrations` (the dashboard's **Database → Migrations** page) and never runs it again. Editing or renaming an applied migration changes nothing on the database, and makes a fresh build differ from it. Every change is a new file.

## Writing a migration

Name it with the next free four-digit number after the highest one in the folder, starting at `0204`, such as `0204_short_description.sql`.

- **Never a timestamp,** which is what `npx supabase migration new` writes. The CLI applies files in text order, so a later `0205_…` would run before `20261227…` on a fresh database, though it was written after it (#966). For the same reason, keep all four digits: `205_…` would run after `0206_…`.
- **If another PR merges the same number first,** renumber yours. Two files can't share a version.

- **Write it against the current schema:** `ALTER TABLE … ADD COLUMN`, not an edit to the `CREATE TABLE` in the table's `<NNNN>_<table>_table.sql`. To change a function, copy its whole current definition into the new file as `CREATE OR REPLACE FUNCTION` and change it there, with its `REVOKE`/`GRANT` lines. When only an attribute changes, `ALTER FUNCTION … SECURITY DEFINER` is enough.
- **No `BEGIN`, `COMMIT` or `ROLLBACK`.** The CLI runs each file in its own transaction. A file that ends it early is no longer all-or-nothing. (So no `CREATE INDEX CONCURRENTLY` either.)
- **No psql meta-commands** (`\i`, `\set`, …). The CLI isn't psql.
- **Guards fail loudly.** A check that must pass first is a `DO` block that `RAISE EXCEPTION`s, which fails the file.
- **Hot tables:** start with `SET LOCAL lock_timeout = '10s';` so a migration that can't get its lock fails instead of stalling the live app.
- **Regenerate the app's database types** when the migration changes the public schema (#677). The Supabase clients are typed from `src/services/supabase/database.types.ts`, generated by the CLI and never edited by hand. With a database built from `supabase/migrations` (`npx supabase db start`), run `npm run db:types` and commit the result with the migration. The `db-test` job regenerates the file from the migrations and fails if the committed one differs. Its `database-types` artifact is the file it expected, so you can also download that instead of building locally. `src/services/supabase/database.ts` wraps the generated `Database` for the clients: it makes every function argument accept `null`, because a SQL function takes NULL for any argument, which the generator can't express.
- **Update [database-schema-revised.md](database-schema-revised.md)** for every table, column or constraint the migration adds, changes or drops.

### Ordering against the deploy

Staging and production both migrate first and deploy only if the migration succeeded ([Staging](#the-workflow), [Production](#production)). The previous version keeps serving while the migration runs, though, and a rollback redeploys an older release on the newer schema. So **a migration must leave the database working for the app version currently deployed**:

- Adding a column, table, function or policy: one migration.
- Removing or renaming something the deployed app uses: add the new thing in one PR, then drop the old one in a later PR once the app no longer uses it.

## Schema rules

The #861 review settled these for every table, new ones included:

- **Two-way status CHECKs.** A column set in exactly one state is checked both ways, `(status = 'rejected') = (rejection_reason IS NOT NULL)`, not `rejection_reason IS NOT NULL ⇒ status = 'rejected'`. The exception is a `*_by` or user column with `ON DELETE SET NULL`, which stays one-way: deleting the account would break the CHECK. When a state is reached without the usual step, the CHECK says so (an automatic payout is approved with no review, so `reviewed_at` is required only for an early one).
- **Fixed sets are enums,** not `text` with a CHECK: statuses, reasons, tiers. Remove a value nothing writes; `ALTER TYPE … ADD VALUE` brings it back.
- **Internal ids are sized to the table.** An id that never leaves the server is an identity `smallint`, `integer` or `bigint`. An id in a URL or an API, or sent to CHIP, stays `uuid`.
- **No surrogate id** when nothing references the row and a natural key exists: make that the primary key.
- **`created_at` never changes.** An event that repeats gets its own column (`last_sent_at` on invitations).
- **Index a foreign key only where it's needed:** queries filter on it, or its parent is deleted in normal use. Skip `*_by` columns on small tables.
- **Admin RLS is `SELECT` only.** Admin writes go through routes and functions that check and audit them.
- **Formats:** country codes are ISO 3166-1 alpha-2 (`char(2)`, `^[A-Z]{2}$`), currency is ISO 4217 (`char(3)`, `^[A-Z]{3}$`), and phone numbers are E.164 (`^\+[1-9][0-9]{6,14}$`, any country).
- **Fixed-shape jsonb becomes columns.** jsonb is for open-ended lists and maps (entry fees, prizes, restrictions, links).
- **A boolean that only means "this timestamp is set" goes**; keep the timestamp.
- **A check deferred to commit is `SECURITY DEFINER`.** A deferred constraint trigger runs as the role that commits, not as the function that wrote the row. For signup that is Supabase Auth's own role, which can't read our tables. `function_privileges.sql` P7 fails on one that isn't.
- **Every function pins `search_path`,** and a helper a client can call checks only the caller.
- **A function checks the user it acts for.** A server-only function that takes the acting user's id calls `assert_global_permission` or `assert_org_permission` with the permission its route checks (#1002). Only a system caller (cron, webhook) passes no actor.
- **No `WHEN OTHERS` re-raise.** A function or trigger lets an error reach the caller with its own SQLSTATE (23505, 40001, 40P01 …). Callers match on a code prefix at the start of the message (`UNDER_18: …`), so a handler that wraps every error as P0001 only hides the cause.
- **Shared rules live in one function.** An age check compares with `current_date` (UTC, as `isUnderAdultAge` does), and its test takes today from `current_date` too (the Malaysian date is a day ahead from 00:00 to 08:00 there), the day a person turns 18 is `eighteenth_birthday(dob)` (a 29 February birth turns 18 on 1 March, as in `isUnderAdultAge`), the end of the winners window is `results_final_on(end_date)`, and an address is checked with `assert_email_shaped`. A date about a tournament is the venue's date.

## The workflow

**Staging database migrations** (`.github/workflows/staging-migrations.yml`) runs `supabase db push --include-all` against staging, applying every migration it hasn't run yet:

- **When a release is published**, pre-releases included: the **Deploy on release** workflow calls it with `staging`'s head, then deploys the staging Worker if it succeeded ([releases.md](releases.md#deploying-staging-on-release)). A merge into `staging` migrates nothing.
- **From the Actions tab** (Run workflow, with **Use workflow from** set to `staging`), to migrate without a release. This is only offered once the workflow file is on `master`.

PRs don't trigger it. A PR runs the workflow file from its own branch, so it could be edited to print the database URL. The URL is therefore a secret of the `staging` GitHub environment, which only jobs on the `staging` branch and `v*` tags (release events) can use.

`--include-all` lets through a migration whose number is lower than the newest one applied, which happens when two PRs merge in the opposite order from how they were written.

Each migration commits or rolls back on its own. If the second of three fails, the first stays applied, the third is never tried, and the job goes red. Fix it with a new commit: the failed migration was never recorded, so you may still edit it.

## Setup (admin, once)

1. In the Supabase dashboard for **staging**: **Connect** → **Session pooler**. Copy the connection string, put the `postgres` password in it (URL-encode special characters: `@` → `%40`, `#` → `%23`, …) and append `?sslmode=require`. Use the session pooler: the direct host is IPv6-only without the IPv4 add-on, and GitHub's runners only have IPv4. If the project restricts database access by IP, GitHub's runners can't connect.
2. GitHub → repository Settings → **Environments** → **New environment** named `staging`.
   - Under **Deployment branches and tags**, choose **Selected branches and tags** and add `staging`.
   - Under **Environment secrets**, add `STAGING_DATABASE_URL` with the string from step 1.

   Don't add it as a repository secret: every workflow run on any branch could read that.

3. For **production**, repeat step 1 in the production project and add the string as the secret `PRODUCTION_DATABASE_URL` of the `production` environment, which admits `master` and tag `v*` ([releases.md](releases.md#setting-it-up-once)).

The workflows use that database URL and no Supabase access token, which would reach every project on the account. The CLI version is pinned in the workflows; bump it deliberately.

## Tests

The **Run database tests** job in `.github/workflows/tests.yml` runs on every PR into `staging` or `master` and every push to them (#633). On the runner it:

1. builds a database from `supabase/migrations` with `supabase db start` (Supabase's Postgres image, with the auth and storage schemas, configured by `supabase/config.toml`);
2. applies `supabase/staging/apply_qa_readonly_role.sql` (committed: the file itself ends in `ROLLBACK`) and `supabase/staging/seed.sql`, as staging has them;
3. runs every suite in `supabase/tests` with `supabase/tests/run.sh`, which fails the job if any suite errors or doesn't print `ALL SCENARIOS PASSED`.

A broken migration therefore fails the PR here before it reaches `db push`. The job uses no secrets and never connects to staging or production.

A new suite in `supabase/tests` is picked up automatically. Most suites run in a transaction that rolls back. The `*_race.sql` suites commit fixtures so a second session (dblink) can see them, and delete them at the end.

**A suite has to pass on any date and at any hour.** Work dates out from today (`current_date`, or the venue's date for a tournament): a fixed birthday for a minor runs out when they turn 18. Leave a few days' margin around a period in months, because months differ in length.

To run them locally (needs Docker and `psql`):

```sh
npx supabase@2.122.1 db start
export DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
sed 's/^ROLLBACK;$/COMMIT;/' supabase/staging/apply_qa_readonly_role.sql | psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -f -
bash supabase/tests/run.sh                                  # all suites
bash supabase/tests/run.sh supabase/tests/settle_refund.sql # or some
npx supabase@2.122.1 db stop --no-backup
```

`run.sh` also takes `RACE_CONNINFO`, the connection string the race suites' second session (dblink) uses from inside the database server. dblink only accepts a connection whose password was actually checked, and Supabase's image trusts `127.0.0.1`, so the default goes through the container's name, `supabase_db_my-chess-tour`. Against a local Postgres, set it to `host=localhost dbname=<db> user=postgres password=...`.

## Production

The `migrate-production` job of **Deploy on release** (`.github/workflows/release-deploy.yml`) runs `supabase db push --include-all` against production with the migrations in the release's tag, whenever a full release is published or a pre-release is promoted to one. The production Worker deploy waits for it and is skipped if it fails ([releases.md](releases.md#promoting-to-production)). Pre-releases and rollbacks never migrate production.

To check what a release will apply, before promoting it:

```sh
export DB_URL='<production session pooler string>'
npx supabase@2.122.1 migration list --db-url "$DB_URL"
npx supabase@2.122.1 db push --db-url "$DB_URL" --include-all --dry-run
```

To migrate by hand (Actions is down, or the job must be bypassed), run the same `db push` without `--dry-run`, from a checkout of the release's tag.

### First push (once)

Until its first push, production's database holds only the coming-soon site's `waitlist` table and `waitlist_user_type` enum, created outside the CLI, with no migration history. No migration creates them: the waitlist exists only in production, so the migrations stopped creating it when the schema fixes of #861 were folded into `001`–`007`. `db push` leaves both in place, apart from the client grants in step 2.

1. Push by hand from the repo root, as above (`--dry-run` first, then without). It applies every migration from `0001`.
2. In the production SQL editor, give the client roles back their INSERT on the waitlist. `0001_privileges.sql` revokes every client write privilege on every table in `public`, and that includes the INSERT master's coming-soon form relies on (it inserts with the publishable key, #949). RLS and the "Anyone can join the waitlist" INSERT policy are untouched, so this restores the table as #949 left it: clients can add a sign-up and nothing else.

   ```sql
   GRANT INSERT ON public.waitlist TO anon, authenticated;
   ```

   Run it straight after the push: the form fails from the push until then.

The first full release afterwards then finds nothing to apply, or only what's newer.

## Resetting a database

Only when the migration history itself is rewritten, as in #696, #851, after the #861 schema fixes (#951–#968), after the second schema review (#988–#992) and after the third (#1000–#1005), each of which folded every timestamped migration into `001`–`007`, #1072, which replaced `001`–`007` with per-table files `010`–`495`, #966, which was folded into those, and the flatten for the smoke test (#673), which folded `501`–`534` into them and renumbered everything from `0001`. A database that recorded the old files has to be rebuilt:

- **If a file it recorded is gone,** `db push` refuses to run.
- **If the recorded files were only edited,** as in #966, `db push` succeeds, applies nothing and leaves the database without the change. Nothing warns you, so reset before deploying.

Staging:

1. Empty the `avatars`, `oku-documents` and `organization-documents` buckets from the dashboard (Storage). SQL can only remove their metadata.
2. Run `supabase/staging/drop_all.sql` in the SQL editor. Every check at the end must return 0. It also drops the CLI's migration history.
3. Run the **Staging database migrations** workflow from the Actions tab, or `db push` by hand as in [Production](#production).
4. Run `supabase/staging/seed.sql`, then `apply_qa_readonly_role.sql` with `COMMIT` ([staging-db-access.md](staging-db-access.md)) so `qa_readonly` can read the new tables. It's idempotent, and the testers' logins survive the reset: roles live outside `public`.

All of them landed before production's first push, so only staging was reset. Production is reset the same way, before promoting the release that rewrites the history, but without the seed, and only after exporting anything that must survive: `drop_all.sql` deletes every table and every auth account (the waitlist included). It lives in `supabase/staging/` because it's never part of a normal deploy.
