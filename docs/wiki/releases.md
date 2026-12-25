# Releases and the app version

How a release is cut, how the footer and bug reports know which release a deployment is running (#621), and how users hear what changed (#622, #640).

## Git tags are the source of truth

The release version exists in exactly one place: the git tag of the GitHub release (`v0.18.0-beta`, for example). `package.json` carries no version, so there is nothing to forget to bump and nothing to drift.

At build time, `next.config.ts` calls `resolveReleaseVersion()` (`src/lib/release-version.ts`), which runs:

```sh
git describe --tags --abbrev=0 --match "v[0-9]*"
```

That is the nearest release tag reachable from the commit being built. The result is inlined as `APP_VERSION`, next to `APP_COMMIT` (the short `COMMIT_REF` the deploy job passes in). Nothing reads git at runtime; the Worker has no repository.

| Where | What it shows |
| -- | -- |
| Footer, production | `v0.18.0-beta` |
| Footer, staging, Worker Previews, local | `v0.18.0-beta · 2579032` (commit appended when `COMMIT_REF` is set, so builds between two releases can be told apart) |
| Bug reports (`/api/v1/feedback`, #616) | `v0.18.0-beta (2579032)` |

### On GitHub Actions (Cloudflare Workers)

The Worker deploy job ([below](#deploying-the-cloudflare-workers)) checks out the full history with tags (`fetch-depth: 0`) and runs the same `git describe` itself before building. It passes the result in as `APP_VERSION`, and the checked-out commit as `COMMIT_REF` (the footer's commit) and `SENTRY_RELEASE`. If no tag is reachable, the step fails with `No v* git tag is reachable`, nothing is uploaded, and the Worker keeps serving the previous version. Showing testers the wrong version is worse than a failed deploy.

**Override.** `APP_VERSION`, when set, skips git entirely and is used as the version. It is for an emergency build from a machine when git can't be reached.

### Locally

`npm run dev` and `npm run build` use whatever tags your clone has and never fetch. Run `git fetch --tags` if the footer shows an old version. A clone with no tags at all shows `dev`.

## The changelog

The changelog is the GitHub release notes (#640). Each release's notes are written for players and organizers, and the site reads them from the GitHub API at runtime. Nothing is kept in the repo, so fixing a typo is an edit on GitHub, with no PR and no deploy.

### Writing the notes

```md
Optional one-line headline.

### New
- What people can do now that they couldn't before.

### Improved
- What works better.

### Fixed
- What was broken and now works.

## Bahasa Malaysia

Tajuk satu baris (pilihan).

### New
- Apa yang kini boleh dilakukan yang tidak boleh sebelum ini.

### Improved
- Apa yang berfungsi dengan lebih baik.

### Fixed
- Apa yang rosak dan kini berfungsi.

<!-- developer notes -->

## What's Changed
* … (from "Generate release notes")
```

- **Every release is written in both languages** (#929). The English notes come first, then a `## Bahasa Malaysia` heading, then the same notes in Bahasa Malaysia. `/en` shows the English part and `/ms` the Bahasa Malaysia part, on `/changelogs` and in the "What's new" dialog. The heading is visible on the GitHub release page too, so the two languages don't run together there.
- **Keep the headings `New`, `Improved` and `Fixed` in the Bahasa Malaysia part.** The parser only knows those; the site shows them translated. Translate the headline as well: the Bahasa Malaysia part replaces the English one as a whole, so a headline left out there is missing on `/ms`.
- **A missing Bahasa Malaysia part falls back to English.** So does one with no items when the English part has some, so a half-written translation never hides the English items. Name UI elements the way `src/i18n/messages/ms.json` does ("Kejohanan Saya", "Tetapan → Tanggungan"). Like the rest of the Bahasa Malaysia UI, the text needs a native speaker's review.
- **Write for someone who has never seen the code.** "Organizers can download their participant list as a CSV or Excel file", not "Participant CSV/Excel export (#90)". Leave out refactors, dependency bumps and internal tooling.
- **Everything from `<!-- developer notes -->` on is never shown.** GitHub's generated `## What's Changed`, `## New Contributors` and `**Full Changelog**` end the part for users too. So press "Generate release notes" first, then write the notes for users above the list.
- **Only `New`, `Improved` and `Fixed` are read**, at any heading level and in any case. Items under any other heading, and list items before the first heading, are dropped. Text before the first heading is the headline.
- **Items are plain text.** A link keeps its text; bold, italics and code formatting are dropped.
- **`<!-- silent -->`** for a release with nothing user-visible, in either part; it applies to the whole release. It is still listed on `/changelogs`, but never announced in the dialog. A release whose English part has no items is treated as silent too, and `/changelogs` shows "Behind-the-scenes improvements." for it.
- **The date is the day the release was published, in Malaysia.** Drafts never show; pre-releases do.

Where it shows up:

| Where | What |
| -- | -- |
| `/changelogs` | Every release, newest first, 10 per page (`/changelogs?page=2`), with an anchor per version (`/changelogs#v0.18.0-beta`) |
| Footer | A "Changelog" link, and the version text links to that release's entry, which is always first on page 1 |
| "What's new" dialog | Once per browser after a new release, on the first ordinary page view (see below) |

### How the site reads them

- **Cached with no time limit.** `getChangelog()` (`src/services/github/releases.ts`) lists every published release, parses the notes (`src/lib/release-notes.ts`) and caches the result, both languages in one entry, under the `github-releases` tag. It uses `GITHUB_TOKEN` when it is set; without one GitHub allows 60 requests an hour per IP address, shared with whatever else runs there.
- **The release webhook invalidates it.** GitHub calls `/api/v1/webhooks/github` on every release event (published, edited, deleted, ...), and the route invalidates the tag. The first request after that is still served the old notes while new ones load, and the next one gets them. If GitHub fails during that reload, the old notes stay.
- **A failure is never cached.** `/changelogs` says it couldn't load the changelog and links to the releases on GitHub; the dialog stays quiet and tries again on the next page load. The error goes to Sentry.
- **Releases ahead of the build stay hidden.** A build only lists releases at or before its own version (`APP_VERSION`). A release published on staging doesn't show on production until production carries its tag, and on staging it shows after the redeploy that picks up the tag.

**Setting up the webhook**, once per site (repository Settings → Webhooks → Add webhook):

- Payload URL: `https://staging.mychesstour.com/api/v1/webhooks/github`, or `https://www.mychesstour.com/api/v1/webhooks/github` for production.
- Content type: `application/json`.
- Secret: generate one with `openssl rand -hex 32` and set the same value as the `GITHUB_WEBHOOK_SECRET` secret on that site's Worker. A delivery with a missing or wrong signature gets a 401; with the variable unset, every delivery gets a 500.
- Events: "Let me select individual events" → **Releases** only.

GitHub sends a `ping` when the webhook is created; its Recent Deliveries tab should show a 200. Without a working webhook, a site keeps serving the releases it already cached, so edits and new releases don't reach it.

**The "What's new" dialog** (`src/components/WhatsNew.tsx`) keeps the last version seen in `localStorage` under `mct:lastSeenVersion`, so it works signed out. A first-ever visit stores the version without showing anything. Only when the browser has missed a release does the dialog fetch the releases since, from `/api/v1/changelog?after=<last seen>`; if that fails, nothing is stored or shown. A visitor who skipped several releases sees one dialog, for the newest non-silent one. It never appears on checkout and payment return (`/tournaments/[slug]/register/**`), sign-in, sign-up, verify and password reset (`/auth/**`, since a signed-out player opening `/register` is sent to sign in first) or `/prize-funding/**`; it waits for the next ordinary page, and drops a fetch still in flight when the visitor moves into one. With storage blocked it never shows. To see it again while testing, delete the key in devtools (Application → Local Storage) or set it to an older version.

## Cutting a release

1. Merge the release's PRs into `staging`. Nothing deploys yet: staging's database and Worker change only when a release is published.
2. Draft a GitHub pre-release with a new tag on `staging`. The tag must start with `v` and a digit (`vMAJOR.MINOR.PATCH-beta`), or the resolver and the changelog ignore it. Press **Generate release notes**, then write the notes for users above the generated list, in English and then in Bahasa Malaysia under `## Bahasa Malaysia`, with `<!-- developer notes -->` between them and the list ([format](#writing-the-notes)). Drafts never show on the site, so take your time.
3. **Publish** the release.
4. **Wait for the staging deploy.** Publishing the release migrates staging's database and then deploys the staging Worker ([below](#deploying-staging-on-release)); it shows in the Actions tab as a **Deploy on release** run. Until it finishes, staging still runs the previous release.
5. On `staging.mychesstour.com`, check that the footer shows the new tag, that `/en/changelogs` and `/ms/changelogs` list it with your notes in each language, and that the "What's new" dialog appears (set `mct:lastSeenVersion` to the previous version first).
6. To ship it to production, edit the release and untick **Set as a pre-release** ([Promoting to production](#promoting-to-production)).

To fix the notes later, edit the release on GitHub. Both sites pick up the change through the webhook, without a deploy.

### Deploying staging on release

Staging changes only on a release: a push to `staging` deploys nothing. The **Deploy on release** workflow (`.github/workflows/release-deploy.yml`, #689) runs when a release is published, pre-releases included. Its `migrate-staging` job applies staging's pending migrations (`staging-migrations.yml`, [database-migrations.md](database-migrations.md#the-workflow)), and only if that succeeds its `worker` job deploys the **staging Worker** ([below](#deploying-the-cloudflare-workers)). Both work from `staging`'s head, never the tag itself, so a release tagged on an older commit can't roll staging back, and the schema and the code always move together. If `staging` has moved past the tag, the footer shows the tag plus the newer commit, as for any build between releases.

A release event runs the workflow file in the tagged commit, so this works for any release tagged on `staging` once the workflow is there. Run by hand from the Actions tab, the workflow only migrates and deploys staging when **Use workflow from** is `staging`: a called workflow keeps the ref it was started from, and the `staging` environment refuses other branches. To redeploy only the Worker, use **Deploy Workers** ([below](#redeploying-by-hand)).

### Promoting to production

Production runs tagged releases only (#821). A **full release** deploys its tag to the production Worker; a pre-release never does. So test a release on staging as a pre-release, then promote it by editing the release and unticking **Set as a pre-release** (or publish a full release straight away). Either fires GitHub's `released` event, and the **Deploy on release** workflow then:

1. **Migrates production's database** (`migrate-production` job): `supabase db push --include-all` with the tag's `supabase/migrations`, as staging's workflow does ([database-migrations.md](database-migrations.md#production)).
2. **Deploys the tag** to the production Worker (`production` job), built from the tag itself rather than a branch head, so the footer shows exactly that release and `/changelogs` lists it straight away.

If the migration fails, the deploy is skipped and production keeps the previous release. Fix the migration in a new release; the failed file was never recorded, so it may still be edited.

**Rolling back or redeploying.** Actions → **Deploy on release** → **Run workflow**, with **Use workflow from** set to the release's tag (under **Tags**). It deploys that tag to production and skips the migration, so the schema stays at the newest release's, which is fine as long as migrations only add things ([Ordering against the deploy](database-migrations.md#ordering-against-the-deploy)). Only tags cut after #821 can be picked: older ones don't have the production job.

**`master` is a record.** After promoting, merge `staging` into `master` with a **merge** (not a squash or a rebase), so `master` keeps the released history. Merging deploys nothing: production only ever runs release tags. `master` still holds a temporary `production-worker-deploy.yml` from before #821, which runs only when that file itself changes on `master`.

## Deploying the Cloudflare Workers

Staging and production run on Cloudflare Workers (#795, #800, [ADR 0030](../adr/0030-host-on-cloudflare-workers-with-vinext.md)), at `staging.mychesstour.com` and `www.mychesstour.com`. GitHub Actions deploys them (#799).

| Target | Worker | Deploys | Workflow |
| -- | -- | -- | -- |
| Staging | `staging` | every published release, after migrating staging's database (built from `staging`'s head); by hand from **Deploy Workers** | `release-deploy.yml`, `workers-deploy.yml` |
| Production | `production` | every full release, after migrating production's database (built from the release's tag) | `release-deploy.yml` |
| PR previews | a Worker Preview `pr-<number>` of the staging Worker | every push to a pull request against `staging` from a branch of this repository; deleted when the PR closes, and the job fails if it can't be | `workers-deploy.yml` |

All three call `.github/workflows/worker-deploy.yml`, which builds with `vite build --mode <mode>` and then deploys that build with `cf deploy --prebuilt` (`cf previews deploy` for a preview).

- **One config, two Workers.** `cloudflare.config.ts` picks the Worker and its Response Store bucket from cf's mode: `production` → production, anything else → staging. They never share a cache. A preview build uses the staging Worker with its own bucket (`preview-response-store-cache-bodies`), and a preview of production is refused.
- **Runtime values are declared in `cloudflare.config.ts`.** A server-side `process.env` value reaches the Worker only if the config declares it. Secrets use `bindings.secret()` and get their value on the Worker (dashboard or `npx cf workers secrets update`); a new one needs a value on the staging Worker, its Previews Base and the production Worker before the change that declares it is merged. Plain values use `bindings.text()`: per target in the config's `targets` (`CHIP_SEND_API_URL`, `AUDIT_LOG_PRUNE`, `PRE_LAUNCH`), or once for both (`CHIP_SEND_PROXY_URL`, `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `EMAIL_FROM_ADDRESS`). Don't change the Worker's configuration in the dashboard (variables, bindings): CI deploys with `cf deploy --force`, which replaces it with the config's, and Cloudflare's prompt to copy variables into `wrangler.toml` doesn't apply to this project. Secrets are kept across deploys.
- **Previews never touch production.** They run with the staging Worker's Previews secrets (staging's Supabase project and CHIP sandbox keys) and get their own Durable Object namespace. The Workers Free plan allows 100 namespaces per account, so every preview left behind counts against it; once they run out, every new preview deploy fails (`[10067]`). Delete leftovers with `npx cf previews delete pr-<number> --worker staging --mode staging --force`. Their `workers.dev` URL sends `X-Robots-Tag: noindex` (#653). Forks and Dependabot get no preview: their runs can't read the Cloudflare token.
- **Build-time values.** `NEXT_PUBLIC_*` values are inlined by the build, so each target reads them from the GitHub environment of the same name (`staging`, `production`, `preview`). A preview's `NEXT_PUBLIC_SITE_URL` is computed from its URL instead. A missing required value fails the build with an error naming it.
- **A failed run changes nothing.** The build finishes before anything is uploaded, and cf only moves traffic to a new version after the whole upload succeeds, so the previous version keeps serving. The run's summary and the environment link on the commit or PR show the deployed URL.
- **Concurrency.** A newer run cancels a staging or preview deploy still in progress. Production deploys queue instead.
- **Version.** See [On GitHub Actions](#on-github-actions-cloudflare-workers).

### Pre-launch mode

Until launch, the production Worker serves only the coming-soon waitlist page (#822), not the app. It's switched by `PRE_LAUNCH` in `cloudflare.config.ts`: `"true"` for production, empty for staging (and so for previews). Anything other than exactly `"true"` turns it off.

With it on, `src/proxy.ts` decides every request before the app sees it:

| Request | Answer |
| -- | -- |
| `/` | The waitlist page (`src/app/[locale]/coming-soon/page.tsx`), served at `/` |
| `/api/v1/webhooks/*`, `/api/v1/cron/*`, `/robots.txt` | Handled as usual |
| Any other `/api/*` | 404 |
| Any other page, `/coming-soon` included | 307 redirect to `/` |

The root layout leaves out the footer, the bug report button, the "What's new" dialog and the signed-in user, and titles the site "MY Chess Tour — Coming Soon". `robots.txt` allows only `/`. With the mode off, `/coming-soon` is a 404 and the waitlist action refuses, so staging behaves as before.

The form writes the `waitlist` table with the service role. The table exists only in production, created outside the migrations, so it isn't in the generated database types. RLS lets the client roles insert a sign-up and nothing else (#949, [database-migrations.md](database-migrations.md#first-push-once)). Its six roles mirror `src/lib/waitlist-roles.ts`.

**To launch**, set production's `PRE_LAUNCH` to `""` in `cloudflare.config.ts`, merge, and cut a full release. The release migrates production's database before deploying, so the app's schema is in place when the app goes live.

### Redeploying by hand

- **From Actions:** staging: **Deploy Workers** → **Run workflow** from `staging`. Production: **Deploy on release** → **Run workflow** from a release tag ([Rolling back or redeploying](#promoting-to-production)).
- **Re-run** a failed deploy job from its run page. It rebuilds the same commit.
- **From a machine** (the first deploy of a Worker, or when Actions is down). Node 24.22 or later, logged in with `npx cf auth login`:

  ```bash
  npm run deploy:vinext                           # staging: vinext-cloudflare deploy --env staging
  npx vinext-cloudflare deploy --env production   # production
  ```

  vinext loads `.env.<mode>` for the `NEXT_PUBLIC_*` values, but `.env.local` takes priority over it, so move `.env.local` aside before a production build. Export `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` first if the build should upload source maps.

### Setting it up, once

**Cloudflare**

1. **API token.** My Profile → API Tokens → Create Token, custom: *Account → Workers Scripts → Edit* and *Account → Workers R2 Storage → Edit*, for this account only. It must also be allowed to delete Worker Previews: with only these two, the delete answers 403 "No access to the specified resource". Save it as the repository secret `CLOUDFLARE_API_TOKEN`. `CLOUDFLARE_ACCOUNT_ID` isn't needed: `cloudflare.config.ts` sets `accountId`.
2. **workers.dev subdomain.** Workers & Pages → Account details → Subdomain. Save the part before `.workers.dev` as the repository variable `WORKERS_DEV_SUBDOMAIN`. Previews build their URL from it.
3. **Production Worker.** A Worker's first deploy fails until every `bindings.secret()` in `cloudflare.config.ts` has a value, and Actions doesn't upload secrets. So deploy production once by hand, with production's values for all 14 secrets in a JSON file (JSON, not `.env`: cf expands `$VAR` in `.env` files). Delete the file afterwards:

   ```bash
   npx vite build --mode production
   npx cf deploy --prebuilt --mode production --secrets-file prod-secrets.json
   ```

   The first deploy creates the production R2 bucket (`production-response-store-cache-bodies`) and the cache Durable Object. Later secret changes go through `npx cf workers secrets update`, or the dashboard.
4. **Preview secrets.** Worker → `staging` → Settings → Variables and secrets → **Previews Base** → import from production (that is, staging's values), then re-enter each secret: imports don't copy secret values. Changes to the base only reach previews created afterwards. Create the preview bucket `preview-response-store-cache-bodies` under R2 if the first preview reports it missing.

**GitHub** (Settings → Environments, and Settings → Secrets and variables → Actions)

5. **Environments.** `staging` already exists (it holds the migration secret). Add **Deployment branches and tags → tag `v*`** to it, because a release event runs on its tag, and without the rule the release's Worker deploy is refused. Create `production` (branch `master` and tag `v*`: a full release deploys from its tag, and `master` only for the temporary `production-worker-deploy.yml` there) and `preview` (no restriction: pull request runs use `refs/pull/...`).
6. **Variables of each environment:** `NEXT_PUBLIC_SITE_URL` (staging and production only: `https://staging.mychesstour.com` and `https://www.mychesstour.com`), `NEXT_PUBLIC_ENVIRONMENT` (`staging` for staging and preview, `production`), `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLIC_KEY`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_POSTHOG_KEY`. `preview` gets staging's values. Paste them without quotes.
   Add the secret `PRODUCTION_DATABASE_URL` to `production`, for the release's migrations ([database-migrations.md](database-migrations.md#setup-admin-once)).
7. **Repository secrets and variables for source maps** ([error-monitoring.md](error-monitoring.md)): secret `SENTRY_AUTH_TOKEN`, variables `SENTRY_ORG` and `SENTRY_PROJECT`. Without the token, builds still deploy, with minified stack traces.
8. **Supabase redirect URLs.** Add each Worker's URL, and `https://*-staging.<subdomain>.workers.dev/**` to the staging project, so sign-in links work there.
9. **Turn the targets on** with the repository variable `WORKERS_DEPLOY_TARGETS`, a comma-separated list such as `staging,preview`. A target that isn't listed is skipped, so the jobs stay quiet until their secrets exist, and a target can be paused by removing it.

A pull request workflow runs the workflow files from the PR's branch, so anyone who can push a branch to this repository could edit them to read `CLOUDFLARE_API_TOKEN`. That's the same trust as pushing to `staging`. Keep the token limited to Workers and R2 on this account.
