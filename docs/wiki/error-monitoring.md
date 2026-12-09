# Error monitoring (Sentry)

How production and staging errors reach us, and the one-time setup that turns it on. Issue #125; [launch-readiness](./launch-readiness.md) S6.

The code is in place and does **nothing** until `NEXT_PUBLIC_SENTRY_DSN` is set in a site's environment. Everything under [Setup](#setup) is account and dashboard work: no code changes.

## What gets reported

| Source | How it reaches Sentry | Where |
| -- | -- | -- |
| Errors thrown in Server Components, Route Handlers, Server Actions, the proxy | `onRequestError` → `Sentry.captureRequestError` | `src/instrumentation.ts` |
| Handled failures logged with `console.error` (CHIP calls, refund settlement, payouts, webhook reconciliation, auth) | `captureConsoleIntegration({ levels: ["error"] })` | `src/services/sentry/server.ts` |
| Uncaught errors and unhandled promise rejections in the browser | Browser SDK global handlers | `src/instrumentation-client.ts` |
| Render errors caught by the root error boundary | `Sentry.captureException` in the boundary | `src/app/global-error.tsx` |

The `console.error` row matters most. Most failures in this app never throw: a route catches the error, logs it, and returns a 4xx/5xx. Without that integration none of them would show up. A `console.error` that includes an `Error` becomes an exception event with a stack trace; one without becomes a message event. Either way, every argument that was logged is attached as `extra.arguments`.

**Netlify flush.** Sentry sends events in the background and only forces a flush before the function freezes on Vercel and Cloudflare. `src/services/sentry/flush-after-response.ts` schedules `Sentry.flush()` with Next's `after()` for every captured event, so Netlify keeps the function alive until the event is sent. Step 9 below verifies this on real infrastructure. It is the one part that tests can't cover.

**Deliberately off:**

- **Session Replay.** It records what users see and type, which is PII, and it uses up the free quota.
- **Tracing / performance.** Also quota. Turning it on later only needs `tracesSampleRate` in `src/services/sentry/options.ts`.
- **`sendDefaultPii`.** No IP addresses, cookies, or request bodies are sent.
- **Ad-blocker tunnel (`tunnelRoute`).** Some browser events will be blocked by ad-blockers. A tunnel would route them through our own functions (more invocations), and the proxy matcher would have to exclude it. Revisit if browser coverage turns out to be poor.

## Environment variables

| Variable | Value | Production site | Staging site | Secret? |
| -- | -- | -- | -- | -- |
| `NEXT_PUBLIC_SENTRY_DSN` | Project DSN (step 3) | ✅ | ✅ (same DSN) | No: a DSN only allows *sending* events |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | `production` / `staging` | `production` | `staging` | No |
| `SENTRY_AUTH_TOKEN` | Organization token (step 4) | ✅ | ✅ | **Yes** |
| `SENTRY_ORG` | Organization slug | ✅ | ✅ | No |
| `SENTRY_PROJECT` | Project slug | ✅ | ✅ | No |

- The two `NEXT_PUBLIC_` values are **inlined at build time**. Changing them requires a redeploy, not just a restart.
- Without `SENTRY_AUTH_TOKEN` the build skips source maps entirely (`next.config.ts` for `next build`, `vite.config.ts` for the Worker build). Errors still report, but stack traces point at minified code. See [Source maps](#source-maps).
- The three `SENTRY_*` build values belong to whatever runs the build, never to the running site. On Cloudflare they are **not** Worker secrets: don't add them to `cloudflare.config.ts`.
- If `NEXT_PUBLIC_SENTRY_ENVIRONMENT` is unset, it falls back to `NODE_ENV`, which is `production` on both sites. Set it on staging so staging noise doesn't page anyone.
- Netlify stores values verbatim. Paste them **without quotes**.
- Locally: leave the DSN unset (the default) and nothing is sent. To test locally, put the DSN in `.env.local` with `NEXT_PUBLIC_SENTRY_ENVIRONMENT=development`.

## Source maps

Both builds upload source maps during the build itself, so there is no separate upload step to forget.

| | Netlify (`next build`) | Cloudflare Workers (`vite build`, ADR 0030) |
| -- | -- | -- |
| Configured in | `withSentryConfig` in `next.config.ts` | `@sentry/vite-plugin` in `vite.config.ts` (vinext ignores `withSentryConfig`'s build options) |
| Runs during | every Netlify build | every `npm run build:vinext` and `npm run deploy:vinext`, and the CI deploy jobs (#799) |
| Uploads | client and server maps | client chunks and the Worker's `rsc` and `ssr` bundles (three uploads per build) |
| Release | the commit SHA | the commit SHA (`GITHUB_SHA` on Actions, otherwise `git rev-parse HEAD`) |

On the Worker build the plugin:

- **Injects the release and debug IDs into every bundle**, so the runtime reports the same release that the maps are uploaded under. Without it the Worker would report no release at all. Sentry matches frames to maps by debug ID, so paths in the Worker's stack traces don't need to line up with the uploaded file names.
- **Never publishes client maps.** Client source maps are generated *hidden* (no `sourceMappingURL` comment), uploaded, and removed from `.cloudflare/output/v1/workers/default/assets` before `cf deploy` reads it. The Worker's own maps stay in its `bundle/` directory: that is Worker code, not static assets, so nothing serves it.
- **Doesn't fail the build when the upload fails.** The log shows `[sentry-vite-plugin] Error: Source map upload failed`, and the client maps are kept in a temp directory named in the message (never in the build output), so they can be uploaded by hand with the command it prints. The deploy goes ahead with minified traces.
- **Does nothing to source maps without `SENTRY_AUTH_TOKEN`**, as `next.config.ts` does. The release is still injected, and no client map is written to the output.

## Setup

### 1. Create the Sentry organization

1. Sign up at sentry.io on the **Developer** (free) plan. Use a shared/ops mailbox rather than a personal one, so ownership survives people changes.
2. **Choose the data storage region.** This can't be changed later. Pick it deliberately, because it decides where error data, which may contain personal data, is stored. The org was created in the **US** region, and the privacy policy says so (step 8).
3. Name the organization (e.g. `my-chess-tour`). Its slug is `SENTRY_ORG`.

### 2. Create the project

1. **Projects → Create Project → Next.js.** Use the name `my-chess-tour`; the slug is `SENTRY_PROJECT`.
2. Alert frequency: choose **"Alert me on high priority issues"** for now (tuned in step 6).
3. **Skip the setup wizard** (`npx @sentry/wizard`). The SDK is already wired in, and the wizard would generate duplicate config files.

One project serves both sites. Staging and production are told apart by the `environment` tag.

### 3. Copy the DSN

**Settings → Projects → my-chess-tour → Client Keys (DSN)** → copy the DSN. On the same page, set a **rate limit** on the key (e.g. 100 events/minute). Then a single error loop can't burn the month's 5,000-error free quota in an hour.

### 4. Create the build token

**Settings → Developer Settings → Organization Tokens → Create New Token** (name: `netlify-build`). Organization tokens are scoped to source-map upload and release management, which is all the build needs. Copy it once; it's shown only at creation.

Create a second one named `cloudflare-build` for the Worker builds (step 5b), so either host's token can be revoked without breaking the other.

### 5. Configure Netlify (both sites)

For the **production** site, then the **staging** site: **Site configuration → Environment variables → Add a variable**, using the table above.

- `SENTRY_AUTH_TOKEN`: tick **"Contains secret values"** and set the scope to **Builds** only. Nothing at runtime needs it.
- Everything else: all scopes.

Then **Deploys → Trigger deploy → Clear cache and deploy site** on each site. The build log should show `Running next.config.js provided runAfterProductionCompile` followed by a source-map upload. In Sentry, **Settings → Projects → my-chess-tour → Source Maps** should list an artifact bundle for the release.

### 5b. Configure the Cloudflare Worker builds

The upload runs wherever `vite build` runs, so the token goes into the build environment, not into the Worker.

- **CI deploy jobs (#799).** Add `SENTRY_AUTH_TOKEN` (the `cloudflare-build` token) as a GitHub Actions secret, and `SENTRY_ORG` and `SENTRY_PROJECT` as variables, and pass all three to the build step's `env`. The deploy job also needs the two `NEXT_PUBLIC_SENTRY_*` values for each environment, as Netlify does.
- **A deploy by hand** (`npm run deploy:vinext`). Export the three values in the shell first. `.dev.vars` doesn't work: it only feeds the local Worker's runtime, and `vite.config.ts` reads the token when it loads.

  ```bash
  export SENTRY_AUTH_TOKEN=sntrys_... SENTRY_ORG=<org slug> SENTRY_PROJECT=<project slug>
  npm run deploy:vinext
  ```

- **Never** declare them with `bindings.secret()` in `cloudflare.config.ts`. Nothing at runtime needs them.

A build with the token logs `[sentry-vite-plugin] Info: Enabling hidden source maps` once and finishes without an upload error, and **Settings → Projects → my-chess-tour → Source Maps** lists artifact bundles for the release (the build makes one upload each for the client, `rsc` and `ssr`). Before deploying, `find .cloudflare/output/v1/workers/default/assets -name '*.map'` should print nothing.

### 6. Alerts

**Alerts → Create Alert → Issues**:

1. **Production, new issue.** Environment `production`; when *a new issue is created*; notify by email (the ops mailbox, or the on-call person).
2. **Production, regression.** Environment `production`; when *an issue changes state from resolved to unresolved*.
3. Edit the default alert created in step 2 and filter it to `environment:production`, so staging doesn't email anyone. Staging issues are still visible in the Issues list.

If a team chat is used for ops, add it under **Settings → Integrations** and route the production alerts there as well as email.

### 7. Privacy and noise settings

**Settings → Projects → my-chess-tour → Security & Privacy:**

- **Data Scrubber:** on. **Use Default Scrubbers:** on.
- **Prevent Storing of IP Addresses:** on.
- **Additional Sensitive Fields:** add the columns that can appear in a logged Supabase error or request payload:

  ```
  account_number
  bank_account_number
  bank_account_holder
  account_holder
  date_of_birth
  dob
  phone
  oku_status
  oku_rejection_reason
  oku_document_path
  ```

  This matters because `captureConsoleIntegration` attaches the full logged arguments, and a Postgres error's `details` can quote row values. Scrubbing runs on Sentry's side before storage.

**Settings → Projects → my-chess-tour → Inbound Filters:** enable *browser extension errors*, *localhost events*, *legacy browsers*, and *web crawlers*.

**Settings → Subscription / Spend:** confirm there is **no on-demand / pay-as-you-go budget**. On the free plan, events over quota are dropped rather than billed.

### 8. Privacy policy (wording added; review before launch)

Sentry is a processor that receives personal data: error messages can contain a user id, an email in a validation error, or a quoted row value. The policy now discloses it in the current version's `src/components/legal/versions/privacy/<version>/PrivacyEn.tsx` and `PrivacyMs.tsx`, which both `/privacy` and the signup modal render:

- **§7 Sharing of Data:** a Sentry entry covering what it receives, that its servers are in the **United States** (so reports are processed outside Malaysia), that IPs and cookies aren't sent, and that reports are deleted after **30 days**.
- **§4 Data Retention:** a row for *Error reports (Sentry): 30 days, then deleted automatically*.
- The first-version summary in `src/lib/reference/legal.ts` mentions Sentry alongside CHIP.

`TERMS_VERSION` was **not** bumped. Nothing has been published to users yet, so there's no earlier wording to re-accept; the #503 policy change followed the same rule. Once the platform is live, a change like this needs a new `TERMS_HISTORY` entry.

**If the setup changes, change the policy with it:**

- The org is in Sentry's **US** region. A move to another region means a new org, and new wording.
- **30 days** must match the org's actual data retention. 30 days also matches the account-deletion promise ([account-deletion.md](./account-deletion.md)), so a deleted user's events age out on their own. If retention ever becomes longer, either delete a user's events by hand during a deletion, or state the longer period.

**Still open:**

- Have a second person review the wording before launch, as with #503. That includes whether the US transfer needs anything more under the PDPA's cross-border transfer rules (s129).
- §7 still doesn't list the other infrastructure providers (Supabase, Cloudflare, Upstash). That's a separate decision, because their regions have to be confirmed first.

### 9. Verify on staging

After the staging deploy from step 5:

1. **Server, handled error (also proves the Netlify flush).** Send a malformed body to an endpoint that logs and returns 400:

   ```bash
   curl -i -X POST https://staging.mychesstour.com/api/v1/auth/signup/request-code \
     -H 'content-type: application/json' --data 'not json'
   ```

   Expect a 400 (a 429 means the per-IP signup rate limit tripped, since each call counts as an attempt; wait it out). Within a minute you should see a `SyntaxError` issue in Sentry tagged `environment:staging`, with the message *"Failed to parse JSON body in request-code endpoint"* in its extra data. If the 400 arrives but the event never does, the `after()` flush isn't being honoured on Netlify. Check `flush-after-response.ts` before going further.
2. **Browser.** On any staging page, open DevTools and run:

   ```js
   setTimeout(() => { throw new Error("Sentry browser test") })
   ```

   (The `setTimeout` matters. An error thrown directly at the console prompt doesn't reach `window.onerror`.) Expect a browser issue whose stack trace shows the original source, not minified code. Minified frames mean the source-map upload in step 5 didn't happen.
3. **Scrubbing.** Open either event and confirm there's no IP address under *User* and no cookies under *Request*.
4. **Resolve** both test issues so they don't count as regressions later.

Then repeat step 9.1 against production once, right after its first deploy with the DSN.

**On a Worker deploy** (staging's `*.workers.dev` URL until #800), repeat 9.1 and 9.2 against that URL, and also check:

- Both issues show original file names and line numbers (`src/app/...`, `src/services/...`), and their **Release** is the deployed commit's full SHA. A frame marked *"missing source map"* or a release that doesn't match the commit means the build didn't upload: look for `sentry-vite-plugin` errors in the build log.
- No map is served. Take any chunk the page loads (DevTools → Network, `/_next/static/chunks/<name>.js`) and request its map:

  ```bash
  curl -sI https://<worker>/_next/static/chunks/<name>.js.map | head -1
  ```

  Expect a 404.

## Day-to-day

- **Grouping.** Log messages that interpolate an id (e.g. ``console.error(`Refund ${id}: settle_refund failed`, error)``) group by the attached `Error` when there is one. Without one, each id becomes its own issue. If that gets noisy, add a fingerprint rule under **Settings → Projects → my-chess-tour → Issue Grouping**, or move the id out of the message string and into a separate argument.
- **Expected 4xx noise.** Some routes `console.error` on client mistakes (e.g. invalid JSON). Archive those issues with *"until it escalates"* rather than deleting the log line.
- **Quota.** The free plan includes 5,000 errors a month. Check **Stats** weekly for the first month after launch.

## Cloudflare Workers Logs, Traces and Issues

Once the app runs on Cloudflare Workers, Cloudflare's own observability runs alongside Sentry (#836). It is set in `cloudflare.config.ts` under `worker.observability`, for both the `staging` and `production` Workers, and takes effect on the next deploy:

| Setting | Value | What you get |
| -- | -- | -- |
| `logs` | on, invocation logs on, every request | Each request's invocation log plus every `console.*` line, under the Worker's **Observability** tab |
| `traces` | on, every request | Automatic spans for each fetch to Supabase, CHIP, Upstash and the rest |
| `issues` | on | Uncaught exceptions, failed invocations, 5xx responses and `console.error` lines, grouped into issues |
| `redactQueryString` | on | Request URLs in logs and traces lose their query string |

- **Why the query string is redacted.** `/api/v1/auth/callback` receives the sign-in `code` and the email `token_hash` in the query. Path tokens aren't redacted. `/invitations/[token]`, `/helper-invitations/[token]` and `/claim/[token]` still show up in full. Those tokens are single use and only their hashes are stored.
- **Retention.** 7 days on Workers Paid (3 on Free). From 2026-12-01 logs, traces and Issues share the account's Cloudflare Observability ingestion and storage allowance. Every request is sampled while traffic is low. Lower `headSamplingRate` on `logs` or `traces` if usage grows.
- **The config wins over the dashboard.** CI deploys with `cf deploy --force`, so a setting changed in the dashboard is reset on the next deploy. Change it here instead.
- **Privacy policy.** Cloudflare as the host isn't listed in §7 yet. That is the same open item as in step 8.

## Not covered here

- **Uptime monitoring.** Launch-readiness S6 pairs error monitoring with an uptime check. Sentry errors only fire when the app is up enough to run code. A separate uptime monitor (Sentry Uptime if the plan includes a monitor, otherwise any free external pinger) against `https://www.mychesstour.com` covers the site being down. Tracked in #572.
- **User context.** Events carry no user id. Attaching the pseudonymous `users.id` with `Sentry.setUser({ id })` would make support lookups easier. Decide on it together with the step 8 privacy review.
