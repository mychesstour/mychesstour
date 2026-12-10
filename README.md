# MY Chess Tour

A platform for chess tournaments in Malaysia. Organizers list their events, players find them, register and pay online (FPX or DuitNow QR, through CHIP), and the platform pays organizers out and, when it manages a sponsored prize pool, pays the winners.

- **Production:** https://www.mychesstour.com (full releases; the waitlist page until launch)
- **Staging:** https://staging.mychesstour.com (`staging`)

## Stack

| Layer           | What                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------- |
| App             | Next.js 16 (App Router, TypeScript), Tailwind CSS v4, React 19, Zustand                  |
| Database & auth | Supabase: Postgres (RLS, `SECURITY DEFINER` functions), Auth (email + password), Storage |
| Payments        | CHIP Collect (money in, refunds) and CHIP Send (payouts, prizes)                         |
| Email           | Cloudflare Email Service, with HTML templates in `src/services/email/templates/{en,ms}/` |
| Rate limits     | Upstash Redis                                                                            |
| Monitoring      | Sentry (inert until a DSN is set)                                                        |
| Analytics       | PostHog, cookieless (inert until a project key is set)                                   |
| Hosting         | Cloudflare Workers, built with vinext; scheduled jobs are GitHub Actions                 |

> **Next.js 16 differs from older versions** (`src/proxy.ts` replaces `middleware.ts`, among other changes). Read the relevant guide in `node_modules/next/dist/docs/` before writing framework code. See [AGENTS.md](AGENTS.md).

## Getting started

**Prerequisites:** Node 24 and npm. Docker and `psql` only if you want to run the SQL test suites locally.

```sh
npm ci
cp .env.example .env.local   # then fill it in (below)
npm run dev        # http://localhost:3000
```

### Environment

`.env*` files are git-ignored except [`.env.example`](.env.example): copy it to `.env.local` and get the values from a maintainer. Local development uses the **staging** Supabase project and CHIP's sandbox, so treat staging data as shared. The deployed values live on the Workers and in GitHub; [Deployed values](#deployed-values) says where.

| Variable                                                                                                        | Used for                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SITE_URL`                                                                                          | Every link that leaves the request (emails, CHIP redirects). `http://localhost:3000` locally. See [docs/wiki/site-url.md](docs/wiki/site-url.md)        |
| `NEXT_PUBLIC_ENVIRONMENT`                                                                                       | `production` / `staging` / `development`; prefixes every Redis key, so the server won't start without it. The footer and bug reports show it            |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLIC_KEY`                                                   | Supabase project and its publishable key                                                                                                                |
| `SUPABASE_SECRET_KEY`                                                                                           | Service-role key, server only. Bypasses RLS                                                                                                             |
| `CHIP_API_KEY`, `CHIP_BRAND_ID`, `CHIP_WEBHOOK_PUBLIC_KEY`                                                      | CHIP Collect and its webhook signature                                                                                                                  |
| `CHIP_SEND_API_URL`, `CHIP_SEND_API_KEY`, `CHIP_SEND_API_SECRET`, `CHIP_SEND_WEBHOOK_PUBLIC_KEY`                | CHIP Send (payouts and prizes) and its webhook signature                                                                                                |
| `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `CLOUDFLARE_EMAIL_API_TOKEN`, `EMAIL_FROM_ADDRESS`                               | Sending email                                                                                                                                           |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`                                                            | Signup codes, login lockout, API rate limits. Each site uses its own ACL user's token, see [docs/wiki/redis.md](docs/wiki/redis.md)                     |
| `CRON_SECRET`                                                                                                   | Bearer token the scheduled jobs send to `/api/v1/cron/*`                                                                                                |
| `GITHUB_TOKEN`                                                                                                  | Filing in-app bug reports as GitHub issues, and reading the releases for the changelog                                                                  |
| `GITHUB_WEBHOOK_SECRET`                                                                                         | Signature of the GitHub release webhook that refreshes the cached changelog. See [docs/wiki/releases.md](docs/wiki/releases.md#how-the-site-reads-them) |
| `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | Optional. Leave the DSN unset locally and nothing is sent. See [docs/wiki/error-monitoring.md](docs/wiki/error-monitoring.md)                           |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`                                                           | Optional. Leave the key unset locally and nothing is sent. See [docs/wiki/analytics.md](docs/wiki/analytics.md)                                         |

`APP_VERSION` and `APP_COMMIT` aren't set anywhere: the build works them out from git.

### Deployed values

Staging and production are two Cloudflare Workers, `staging` and `production`, configured by `cloudflare.config.ts` and deployed from GitHub Actions ([releases.md](docs/wiki/releases.md#deploying-the-cloudflare-workers)). Each value lives in one of three places:

| Values                                                                                                                                                                                                    | Where                                                                                                                                                                                        | Set with                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Every `NEXT_PUBLIC_*` value                                                                                                                                                                               | Variables of the GitHub environment of the same name (`staging`, `production`, `preview`). The build inlines them, so they're public                                                         | GitHub → Settings → Environments                                                                         |
| Server secrets: `SUPABASE_SECRET_KEY`, the CHIP keys and webhook public keys, `CLOUDFLARE_EMAIL_API_TOKEN`, `UPSTASH_REDIS_REST_URL` and `_TOKEN`, `CRON_SECRET`, `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET` | Secrets on each Worker, and on the staging Worker's **Previews Base** for PR previews. Each must be declared with `bindings.secret()` in `cloudflare.config.ts`, or it never reaches the app | Cloudflare dashboard → the Worker → Settings → Variables and secrets, or `npx cf workers secrets update` |
| `CHIP_SEND_API_URL`, `AUDIT_LOG_PRUNE`, `PRE_LAUNCH`, `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `EMAIL_FROM_ADDRESS`                                                                                                 | In `cloudflare.config.ts` itself, per target where they differ                                                                                                                               | A pull request                                                                                           |

- **Paste values without quotes**, and PEM keys as raw multi-line text.
- **Don't change a Worker's variables or bindings in the dashboard.** Every deploy replaces them with the config's. Secrets are kept across deploys.
- **Build-only values** are repository settings: the secrets `CLOUDFLARE_API_TOKEN` and `SENTRY_AUTH_TOKEN`, and the variables `SENTRY_ORG`, `SENTRY_PROJECT`, `WORKERS_DEV_SUBDOMAIN` and `WORKERS_DEPLOY_TARGETS`.
- **Locally, the Worker build** (`npm run dev:vinext`, `vite preview`) reads its server values from `.dev.vars`, with the same keys as `.env.local`.

### Local quirks

- **CHIP webhooks can't reach localhost.** A local checkout still completes: the success and failure pages read the purchase from CHIP and settle it through the same database function the webhook uses.
- **Per-IP rate limits are skipped.** The client IP is read only from `x-nf-client-connection-ip`, a Netlify header that neither `next dev` nor Cloudflare sends, so per-IP limits are skipped locally and, until #934, on the Workers too. Per-user limits still apply.
- **Outbound links use `NEXT_PUBLIC_SITE_URL`**: `localhost` locally, and the preview's own URL on a Worker Preview. CHIP's webhooks are registered for staging only, so test full payment round trips on staging itself.

## Scripts

| Command                        | What                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                  | Dev server                                                                                                       |
| `npm run build`                | Next.js production build (also resolves the release version from git tags)                                       |
| `npm run dev:vinext`           | The Worker build's dev server, on port 3001, reading `.dev.vars`                                                 |
| `npm run build:vinext`         | Build for Cloudflare Workers (staging mode), as CI does. Uploads source maps when `SENTRY_AUTH_TOKEN` is set     |
| `npm run deploy:vinext`        | Build and deploy the staging Worker from your machine ([releases.md](docs/wiki/releases.md#redeploying-by-hand)) |
| `npm run db:types`             | Regenerate `src/services/supabase/database.types.ts` from a local Supabase stack                                 |
| `npm run lint`                 | ESLint (CI runs it with `--max-warnings 0`)                                                                      |
| `npm run test`                 | Vitest, once                                                                                                     |
| `npm run test:watch`           | Vitest in watch mode                                                                                             |
| `npm run test:coverage`        | Vitest with coverage (what CI runs)                                                                              |
| `npx knip`                     | Unused files, exports and dependencies                                                                           |
| `npx prettier --write <files>` | Format. The repo isn't fully Prettier-clean, so format the files you touch rather than whole folders             |

## Project layout

```
src/
  app/               Pages and API routes (App Router)
    [locale]/        Every page, served at /en/... and /ms/... (docs/wiki/i18n.md)
      my/            Signed-in player and organizer dashboards
      tournaments/   Tournament detail, registration and checkout pages
    api/v1/          The HTTP API, see docs/wiki/api-design.md
    admin/           Platform admin pages (English only, no locale prefix)
  i18n/              Locales, messages, locale-aware links and redirects
  components/        Shared UI (components/ui: Radix/shadcn primitives)
  services/          Server-side integrations: supabase, chip, email, payouts,
                     prizes, refunds, rate-limit, fide, sentry, ...
  lib/               Framework-agnostic helpers (may not import app, components or stores)
  stores/            Zustand stores
  styles/globals.css Design tokens and component classes
  proxy.ts           Locale redirects, session refresh, route protection, rate limits, origin policy
supabase/
  migrations/        Append-only schema history (Supabase CLI)
  tests/             SQL regression suites and run.sh
  staging/           Seed data and staging-only scripts (never run on production)
docs/wiki/           Design docs and runbooks (index below)
docs/adr/            Architecture decision records: the why behind non-obvious code
.github/workflows/   CI, staging migrations and the scheduled jobs
```

## Conventions worth knowing first

- **Reading the user on the server:** `getAuthClaims()` from `@/services/supabase/permission`. It returns the `public.users.id` as `id`, which is not the Supabase Auth id. Avoid `getUser()` except where an immediate revocation check matters (checkout). See [docs/wiki/authentication-flow.md](docs/wiki/authentication-flow.md).
- **Authorization is data-driven:** roles map to permission keys, checked with `hasOrgPermission` / `hasGlobalPermission` and enforced again by RLS. See [docs/wiki/roles-and-permissions.md](docs/wiki/roles-and-permissions.md).
- **Money state lives in Postgres.** Payments, refunds, payouts and prizes change state only through `SECURITY DEFINER` functions with row locks, and every settlement is idempotent. Calls to CHIP happen outside those transactions. Read the flow doc before touching one.
- **Never show a database error to a user.** Return `internalErrorResponse()` from `@/lib/http/internal-error`; ESLint enforces this.
- **Emails go out after the response**, through `afterResponse()` / `inOrderAfterResponse()` in `@/lib/http/after-response`.
- **Pages are bilingual.** Write locale-free paths with `Link`/`useRouter` from `@/i18n/navigation` (ESLint enforces it), `redirect(await localePath(...))` on the server and `pageUrl()` for absolute links, and add every new string to both `en.json` and `ms.json`. See [docs/wiki/i18n.md](docs/wiki/i18n.md).
- **Dates:** a tournament's dates and "today" are in the venue's timezone (`tournaments.timezone`), never the server's.
- **Schema changes are new migration files.** Never edit one that has been applied. See [docs/wiki/database-migrations.md](docs/wiki/database-migrations.md).
- **A new sensitive column** must be added to `redact_audit_snapshot()` in the same PR.
- **No code comments.** ESLint (`local/no-comments`) rejects them, with per-file counts ratcheted in `eslint-suppressions.json`. Make the code say it, or record the decision in [docs/adr/](docs/adr/README.md). `/delete-comment` works through the comments that predate the rule.
- **A route handler that writes** is exported through `withAuditContext("area.action", handler)` from `@/services/supabase/audit-context`, so `audit_logs` records what was done and, through `getAuthClaims()`, by whom (#470). Writes outside a route handler (a page render) open a scope with `runWithAuditContext`.

## Testing

- **Unit and route tests:** Vitest with jsdom, in `__tests__/` folders next to the code. They mock Supabase and CHIP, so they don't reach the SQL.
- **Database tests:** `supabase/tests/*.sql`, the safety net for the money paths. CI builds a database from `supabase/migrations` and runs them all. To run them locally, see [docs/wiki/database-migrations.md](docs/wiki/database-migrations.md#tests).
- **CI** (`.github/workflows/tests.yml`) runs lint, Vitest with coverage and the SQL suites on every PR into `staging` or `master`.
- **Manual CHIP scenarios** to run before a release are in [docs/wiki/payment-flow.md](docs/wiki/payment-flow.md#c-end-to-end-manual-chip-sandbox).

## Branches, deploys and releases

1. Branch from `staging`, named after the issue (`633-automate-db-tests`), and reference the issue in commit messages (`… (#633)`).
2. Open a PR into `staging`; it is squash-merged once CI is green.
3. A pull request gets a Worker Preview of its own. A merge to `staging` deploys the staging Worker and applies any new migrations to the staging database.
4. To release: publish a pre-release tagged on `staging`, with notes written for users (they are the changelog); that redeploys staging. To ship it, untick **Set as a pre-release**: that migrates production's database and deploys the tag to the production Worker. Then **merge** (not squash) `staging` into `master`, which keeps the released history and deploys nothing. Step by step: [docs/wiki/releases.md](docs/wiki/releases.md).

## Scheduled jobs

There is no `pg_cron` and no platform scheduler. Each job is a GitHub Actions workflow that hands its route to the shared `cron-call.yml`, which POSTs it with `Authorization: Bearer $CRON_SECRET`. GitHub cron is always UTC; Malaysia is UTC+8.

| Job                    | Workflow                              | Schedule (UTC) | Frequency                                 | Route (time limit)                           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------- | -------------- | ----------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cancellation refunds   | `cancellation-refunds.yml`            | `*/5 * * * *`  | Every 5 minutes                           | `/api/v1/cron/refunds` (60 s)                | Sends to CHIP the refunds queued by an approved cancellation or by a player taking a refund after new dates (#592), then the prize pool money queued to go back to its funders. Each call fires a time-boxed chunk; the workflow keeps calling while the route answers `more: true`, up to 40 calls a run, and the next run picks up the rest. See [refund-flow.md](docs/wiki/refund-flow.md#the-refund-sweep-496).                                                                                 |
| Payouts and prizes     | `organizer-payouts.yml`               | `0 1 * * *`    | Daily, 01:00 UTC (09:00 MYT)              | `/api/v1/cron/payouts` (300 s)               | Checks the CHIP Send balance, registers or looks up bank accounts still waiting on CHIP Send, settles stuck payouts, retries pending ones and pays every tournament 3 days past its end. Then the prize passes: stuck and expired awards (unclaimed three months after the tournament), pending awards, funding reminders and auto-cancellation for unfunded tournaments, prize pool returns, and reminders to enter missing winners. See [payout-flow.md](docs/wiki/payout-flow.md#the-daily-run). |
| FIDE ratings           | `fide-ratings.yml`                    | `0 0 2 * *`    | Monthly, the 2nd at 00:00 UTC (08:00 MYT) | `/api/v1/cron/fide-ratings` (300 s)          | Refreshes every player's FIDE ratings and title after FIDE publishes its monthly list.                                                                                                                                                                                                                                                                                                                                                                                                              |
| Audit-log retention    | `audit-log-retention.yml`             | `30 2 * * *`   | Daily, 02:30 UTC (10:30 MYT)              | `/api/v1/cron/audit-logs` (60 s)             | Deletes `audit_logs` rows past their retention, a batch per call, up to 20 calls a run. Only reports what it would delete until the Worker's `AUDIT_LOG_PRUNE` is `delete`. See [audit-logs.md](docs/wiki/audit-logs.md).                                                                                                                                                                                                                                                                           |
| Guardianship age-outs  | `guardianship-age-outs.yml`           | `0 3 * * *`    | Daily, 03:00 UTC (11:00 MYT)              | `/api/v1/cron/guardianships` (60 s)          | Emails guardians whose dependent turns 18 within 30 days or has just turned 18, and ends `minor` guardianships whose 30-day grace period is over (#721).                                                                                                                                                                                                                                                                                                                                            |
| Verification documents | `organization-document-retention.yml` | `30 3 * * *`   | Daily, 03:30 UTC (11:30 MYT)              | `/api/v1/cron/organization-documents` (60 s) | Removes business verification documents a year after the organiser partnership ended or the application was turned down, unless held, 20 organizations a call, up to 10 calls a run (#669). See [organization-offboarding.md](docs/wiki/organization-offboarding.md).                                                                                                                                                                                                                               |

- **Staging until launch (#835).** Production only serves the waitlist, so every job calls staging. `cron-call.yml` reads the **staging** GitHub environment's `CRON_SECRET` secret (the same value as the staging Worker's) and `NEXT_PUBLIC_SITE_URL` variable, with `deployment: false` so the runs don't fill its deployment history. A run missing either fails with an error naming it, and a refused call prints the route's answer.
- **At launch, switch to production in `cron-call.yml` only.** The `production` environment admits only `master`, and GitHub runs schedules from the default branch (`staging`), so give the jobs an environment of their own that admits `staging` and holds only production's `CRON_SECRET` and `NEXT_PUBLIC_SITE_URL`, then name it in `cron-call.yml`. To exercise a route by hand meanwhile:
  ```sh
  curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
    https://staging.mychesstour.com/api/v1/cron/refunds   # or /payouts, /fide-ratings, /audit-logs, /guardianships, /organization-documents
  ```
- **On demand:** every workflow also has **Run workflow** in the Actions tab. All of them are safe to re-run or overlap: each refund, payout and award is claimed under a row lock, CHIP dedupes on our reference, each age-out notice and winner reminder goes out once, and a document purge removes files before rows.
- **Timing is best effort.** GitHub can start a scheduled run late under load, and it runs schedules from the default branch (`staging`). In a public repository it also disables scheduled workflows after 60 days without commits; re-enable them from the Actions tab if that happens.
- **Not scheduled:** expiring abandoned checkouts happens lazily when the data is read ([payment-flow.md](docs/wiki/payment-flow.md#expiry-no-chip-event)).

## Pre-launch checklists

These assume nothing is configured yet: no services, no Worker secrets, no GitHub secrets. Do staging first; production repeats most of it with live credentials. The details live in the linked pages. The flows to test by hand before a beta are in #673.

Put every value where [Deployed values](#deployed-values) says. Generate each `CRON_SECRET` and `GITHUB_WEBHOOK_SECRET` with `openssl rand -hex 32`, separately per environment.

### Staging

**Services**

- [ ] **Supabase** project for staging, Postgres 16 or later (the QA role needs it). Auth → JWT signing keys must be **asymmetric**, which is what lets the proxy and `getAuthClaims()` verify sessions locally. The app sends its own signup and password-reset emails through Cloudflare Email Service, so Supabase's email templates aren't used.
- [ ] **Upstash Redis:** one database shared with production, and the `staging` ACL user and REST token ([redis.md](docs/wiki/redis.md#acl-users)).
- [ ] **Cloudflare Email Service:** onboard `mychesstour.com` under Compute → Email Service → Email Sending (the zone must be on Cloudflare DNS, and the account on Workers Paid). Create an API token with the account's **Email Sending: Edit** permission as `CLOUDFLARE_EMAIL_API_TOKEN`. `CLOUDFLARE_EMAIL_ACCOUNT_ID` and `EMAIL_FROM_ADDRESS` are already in `cloudflare.config.ts` and `.env.example`. See [infrastructure.md](docs/wiki/infrastructure.md#email-sending).
- [ ] **CHIP Collect (sandbox):** API key and brand id. Under Developers → Webhooks, add `https://staging.mychesstour.com/api/v1/webhooks/chip` subscribed to `purchase.paid`, `purchase.captured`, `purchase.payment_failure`, `purchase.cancelled`, `payment.refunded`, `purchase.refund_failure` and `purchase.pending_refund`. Copy **that webhook's** public key (not the account key) into `CHIP_WEBHOOK_PUBLIC_KEY`. See [chip-webhook.md](docs/wiki/chip-webhook.md).
- [ ] **CHIP Send (sandbox,** `CHIP_SEND_API_URL=https://staging-api.chip-in.asia/api`**):** API key and secret. Register the webhook with `POST /webhooks` (callback `https://staging.mychesstour.com/api/v1/webhooks/chip/send`, hooks `bank_account_status`, `send_instruction_status`, `budget_allocation_status`). `source chip_send.sh` gives you a signed `chip_send` helper for it. Copy the returned `public_key` into `CHIP_SEND_WEBHOOK_PUBLIC_KEY`.
- [ ] **GitHub token for bug reports:** fine-grained, this repository only, Issues read and write, as `GITHUB_TOKEN`. Create the `user-reported` label on the repo.
- [ ] **GitHub release webhook** to `https://staging.mychesstour.com/api/v1/webhooks/github` (Releases event, JSON), with its secret as `GITHUB_WEBHOOK_SECRET`. It refreshes the cached changelog ([releases.md](docs/wiki/releases.md#how-the-site-reads-them)).
- [ ] **Sentry** (optional on staging, needed before launch): steps 1–7 of [error-monitoring.md](docs/wiki/error-monitoring.md#setup).
- [ ] **PostHog** (optional on staging, needed before launch): steps 1–5 of [analytics.md](docs/wiki/analytics.md#setup).

**Cloudflare Workers (staging)**

- [ ] The one-time setup in [releases.md](docs/wiki/releases.md#setting-it-up-once): API token, `workers.dev` subdomain, the GitHub environments and `WORKERS_DEPLOY_TARGETS`.
- [ ] Every server secret on the `staging` Worker and on its Previews Base, and every `NEXT_PUBLIC_*` value in the `staging` and `preview` GitHub environments ([Deployed values](#deployed-values)), with `NEXT_PUBLIC_SITE_URL=https://staging.mychesstour.com`, `NEXT_PUBLIC_ENVIRONMENT=staging` and staging's own `CRON_SECRET`.
- [ ] The `staging` Worker serves `staging.mychesstour.com` (a custom domain on the Worker).
- [ ] A release tag (`v…`) is reachable from `staging`. Without one the deploy fails ([releases.md](docs/wiki/releases.md)).

**Database**

- [ ] GitHub → Settings → Environments → `staging` (deployment branch `staging` only), secret `STAGING_DATABASE_URL` set to the session pooler string with `?sslmode=require`. See [database-migrations.md](docs/wiki/database-migrations.md#setup-admin-once).
- [ ] Apply the migrations: run **Staging database migrations** from the Actions tab.
- [ ] Optionally load test data with `supabase/staging/seed.sql`.
- [ ] Make yourself a platform admin after signing up:
  ```sql
  INSERT INTO user_global_roles (user_id, role_id)
  SELECT u.id, r.id FROM users u, roles r
  WHERE lower(u.email) = lower('<your email>') AND r.name = 'platform_admin';
  ```
- [ ] Optionally give QA read-only access: [staging-db-access.md](docs/wiki/staging-db-access.md).

**Verify end to end**

Until launch the [scheduled jobs](#scheduled-jobs) call staging, using the staging GitHub environment's `CRON_SECRET` secret and `NEXT_PUBLIC_SITE_URL` variable. Run one from the Actions tab rather than waiting for its schedule.

- [ ] Sign up → code email arrives → log in → reset the password.
- [ ] Apply as an organizer → approve in `/admin/applications` → the bank account turns verified (CHIP Send webhook).
- [ ] Create and publish a tournament, register and pay in the CHIP sandbox, and confirm the webhook settled it, not only the return page. Run the scenarios in [payment-flow.md](docs/wiki/payment-flow.md#c-end-to-end-manual-chip-sandbox).
- [ ] Cancel a paid tournament → approve in `/admin/cancellations` → call `/cron/refunds` → the refund settles and the player is emailed.
- [ ] Payout: once a tournament is 3 days past its end, call `/cron/payouts` → send instruction → `paid` → email. Do the same for a platform-distributed prize award.
- [ ] A bug report from the site files an issue.
- [ ] Sentry: step 9 of [error-monitoring.md](docs/wiki/error-monitoring.md#9-verify-on-staging).
- [ ] PostHog: step 6 of [analytics.md](docs/wiki/analytics.md#6-verify-on-staging).

### Production

**Services** (separate from staging's)

- [ ] **Supabase** project for production, with the same auth settings. No seed data and no QA role, ever.
- [ ] **Upstash:** the `production` ACL user and REST token on the shared database ([redis.md](docs/wiki/redis.md#acl-users)). **Cloudflare Email Service** (the same onboarded domain and token work; the token is a secret on the production Worker too) **Sentry** (the same project; `NEXT_PUBLIC_SENTRY_ENVIRONMENT=production`) and **PostHog** (the same project key).
- [ ] **CHIP Collect live** keys (#123) and a webhook to `https://www.mychesstour.com/api/v1/webhooks/chip` with the same events and its own public key.
- [ ] **CHIP Send production** (`CHIP_SEND_API_URL=https://api.chip-in.asia/api`), webhook registered to the production callback, and the Send balance funded with budget approvers in place.
- [ ] **Uptime monitor** on `https://www.mychesstour.com` (#572).

**Cloudflare Workers (production)**

- [ ] The `production` Worker's first deploy, by hand with its secrets file ([releases.md](docs/wiki/releases.md#setting-it-up-once), step 3). It serves `www.mychesstour.com`.
- [ ] Every `NEXT_PUBLIC_*` value in the `production` GitHub environment, with `NEXT_PUBLIC_SITE_URL=https://www.mychesstour.com` and `NEXT_PUBLIC_ENVIRONMENT=production`, and the secret `PRODUCTION_DATABASE_URL` for the release's migrations. The Worker has its own `CRON_SECRET`.

**GitHub**

- [ ] Point the scheduled jobs at production: an environment that admits `staging` with production's `CRON_SECRET` and `NEXT_PUBLIC_SITE_URL`, named in `cron-call.yml` ([Scheduled jobs](#scheduled-jobs)).
- [ ] A second release webhook, to `https://www.mychesstour.com/api/v1/webhooks/github`, with production's `GITHUB_WEBHOOK_SECRET`.
- [ ] Optionally `CLAUDE_CODE_OAUTH_TOKEN` for `claude.yml`.

**Database**

- [ ] The first push, by hand, moving the waitlist sign-ups aside and back ([database-migrations.md](docs/wiki/database-migrations.md#first-push-once)). After that, every full release migrates production before it deploys.
- [ ] Grant the admin account `platform_admin` with the SQL above (#127).

**Go live**

- [ ] Turn pre-launch mode off: production's `PRE_LAUNCH` to `""` in `cloudflare.config.ts` ([releases.md](docs/wiki/releases.md#pre-launch-mode)).
- [ ] Publish a full release (or promote the pre-release), which migrates production and deploys the tag, then **merge** (not squash) `staging` into `master` ([releases.md](docs/wiki/releases.md)).
- [ ] Run each scheduled workflow once from the Actions tab (refunds, payouts, FIDE ratings) and check it succeeds.
- [ ] Smoke-test with a real small payment, then refund it (#129).
- [ ] Sentry: repeat step 9.1 against production.
- [ ] PostHog: repeat step 6 against production.

## Docs

| Topic                                            | Page                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API routes, errors, rate limits, CORS            | [api-design.md](docs/wiki/api-design.md)                                                                                                                                                                                                                           |
| Sessions and auth                                | [authentication-flow.md](docs/wiki/authentication-flow.md)                                                                                                                                                                                                         |
| Roles and permissions                            | [roles-and-permissions.md](docs/wiki/roles-and-permissions.md)                                                                                                                                                                                                     |
| Money: payments, refunds, payouts, prizes        | [payment-flow.md](docs/wiki/payment-flow.md), [refund-flow.md](docs/wiki/refund-flow.md), [payout-flow.md](docs/wiki/payout-flow.md), [prize-flow.md](docs/wiki/prize-flow.md), [chip-webhook.md](docs/wiki/chip-webhook.md), [chip-api.md](docs/wiki/chip-api.md) |
| Editing a tournament after publish               | [tournament-editing.md](docs/wiki/tournament-editing.md)                                                                                                                                                                                                           |
| Database migrations and the SQL test suites      | [database-migrations.md](docs/wiki/database-migrations.md)                                                                                                                                                                                                         |
| Releases, the version and the changelog          | [releases.md](docs/wiki/releases.md)                                                                                                                                                                                                                               |
| Public links vs internal API calls               | [site-url.md](docs/wiki/site-url.md)                                                                                                                                                                                                                               |
| English and Bahasa Malaysia                      | [i18n.md](docs/wiki/i18n.md)                                                                                                                                                                                                                                       |
| Error monitoring                                 | [error-monitoring.md](docs/wiki/error-monitoring.md)                                                                                                                                                                                                               |
| Product analytics                                | [analytics.md](docs/wiki/analytics.md)                                                                                                                                                                                                                             |
| Third-party services and their server regions    | [infrastructure.md](docs/wiki/infrastructure.md)                                                                                                                                                                                                                   |
| Redis keys and the shared database               | [redis.md](docs/wiki/redis.md)                                                                                                                                                                                                                                     |
| Account deletion runbook                         | [account-deletion.md](docs/wiki/account-deletion.md)                                                                                                                                                                                                               |
| QA access to the staging database                | [staging-db-access.md](docs/wiki/staging-db-access.md)                                                                                                                                                                                                             |
| Visual design                                    | [design-system.md](docs/wiki/design-system.md)                                                                                                                                                                                                                     |
| Why the code is the way it is (decision records) | [docs/adr/](docs/adr/README.md)                                                                                                                                                                                                                                    |
