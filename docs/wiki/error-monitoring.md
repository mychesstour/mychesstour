# Error monitoring (Sentry)

How production and staging errors reach us, and the one-time setup that turns it on. Issue #125.

The code is in place and does **nothing** until `NEXT_PUBLIC_SENTRY_DSN` is set in a site's environment. Everything under [Setup](#setup) is account and dashboard work: no code changes.

## What gets reported

| Source | How it reaches Sentry | Where |
| -- | -- | -- |
| Errors thrown in Server Components, Route Handlers, Server Actions, the proxy | `onRequestError` → `Sentry.captureRequestError` | `src/instrumentation.ts` |
| Handled failures logged with `console.error` (CHIP calls, refund settlement, payouts, webhook reconciliation, auth) | `captureConsoleIntegration({ levels: ["error"] })` | `src/services/sentry/server.ts` |
| Uncaught errors and unhandled promise rejections in the browser | Browser SDK global handlers | `src/instrumentation-client.ts` |
| Render errors caught by the root error boundary | `Sentry.captureException` in the boundary | `src/app/global-error.tsx` |
| A recording of the browser session leading up to an error (#943) | `replayIntegration`, errors only | `src/services/sentry/client.ts` |
| Counters and durations for API actions, checkout settlements, emails and rate limits (#945) | `countMetric` / `recordDuration` | `src/services/sentry/metrics.ts` |
| Traces of page loads, navigations and server requests, with Web Vitals (#944) | `tracesSampleRate`; `browserTracingIntegration` is added by `@sentry/nextjs` | `src/services/sentry/options.ts` |

The `console.error` row matters most. Most failures in this app never throw: a route catches the error, logs it, and returns a 4xx/5xx. Without that integration none of them would show up. A `console.error` that includes an `Error` becomes an exception event with a stack trace; one without becomes a message event. Either way, every argument that was logged is attached as `extra.arguments`.

**How a message event is titled and grouped (#946).** The SDK builds a message event around a synthetic exception that has no type, so Sentry used to title it after the top stack frame: the integration's own minified handler, `h`. `beforeSend` in `src/services/sentry/server.ts` runs `titleConsoleEvent` (`src/services/sentry/console-events.ts`) on every event the integration captured that has no type:

- The exception gets the type `ConsoleError`, and its value is rebuilt from the logged arguments the way the console prints them: `%s`/`%d`/`%%` placeholders are filled in, an object shows its `message`, and any other object is left out of the title instead of appearing as `[object Object]`. The full arguments stay in `extra.arguments`.
- The fingerprint is `["console", <message>]`, with emails, UUIDs and numbers replaced by `<email>`, `<id>` and `<n>`. Each log line is then one issue, whatever ids it carries and whichever build logged it.
- A `console.error` that includes an `Error` keeps that error's type, title and default grouping.

**Flushing after the response.** Sentry sends events in the background. `src/services/sentry/flush-after-response.ts` schedules `Sentry.flush()` with Next's `after()` for every captured event, so the runtime stays alive until the event is sent. It was added for Netlify, and the Workers still need it (#934): `@sentry/nextjs` only waits for a flush through Vercel's `waitUntil`, while vinext's `after()` hands the flush to the Worker's `ctx.waitUntil`. Step 9 below verifies delivery on real infrastructure. It is the one part that tests can't cover.

**Page addresses are scrubbed before they are sent.** `scrubUrlsIntegration` (`src/services/sentry/scrub.ts`) runs on every event, browser and server. It cuts each URL down with the same `scrubUrl` that PostHog uses (`src/lib/http/scrub-url.ts`): the fragment goes, every query parameter not on the allowlist goes (so `/auth/callback?code=…` and `token_hash` never reach Sentry), and the token in `/invitations/<token>`, `/helper-invitations/<token>`, `/claim/<token>` and their `/api/v1/…` routes becomes `:token`. It covers the request URL and `Referer`, navigation and fetch breadcrumbs, the page list of a replay, and a trace's name, span names and URL attributes (#944). It also drops the request's query string, cookies and body, which `dataCollection` already keeps out.

## Session Replay

A replay is a recording of the page (the DOM, not video) that Sentry attaches to an error, so you can see what the user did before it broke. Issue #943.

| Setting | Value | Why |
| -- | -- | -- |
| `replaysSessionSampleRate` | `0` | No replay of ordinary sessions. The free plan includes 50 replays a month. |
| `replaysOnErrorSampleRate` | `1` | Every browser session that hits an error keeps the last minute or so before it, and records on until the session ends. |
| `maskAllText`, `maskAllInputs` | `true` | Every piece of text and every input value is replaced by `*` in the browser, before it is sent. Names, emails, IC numbers, bank details and OKU status never leave the page. |
| `blockAllMedia` | `true` | Images, video and `<svg>` are replaced by a placeholder, so profile photos and uploaded documents aren't recorded. |
| `networkDetailAllowUrls` | `[]` | Request and response bodies and headers are never captured; the replay only shows that a request happened, its URL, status and timing. |
| `beforeAddRecordingEvent` | `scrubRecordingFrame` | The URLs of recorded navigations and requests go through `scrubUrl`. |

- **Only the browser records.** The integration is in `src/services/sentry/client.ts`, which only `src/instrumentation-client.ts` loads. The server SDK has no replay.
- **Unmasking something is a decision, not a fix.** `unmask` and the `sentry-unmask` class exist, but each one is a new kind of data sent to the US. Don't add one without updating the privacy policy.
- **One URL the SDK can't reach.** The recording's own metadata stores the page address (`location.href`) at each full snapshot, and the SDK offers no hook for it. That address keeps its path tokens, query and fragment. Sign-in codes and session tokens don't end up there: every emailed sign-in link goes to `/api/v1/auth/callback`, a route handler that verifies the `token_hash` (or `code`) and redirects, so no page is ever recorded at that address. Other query parameters (`redirectTo`, `message`, a search) can appear. An invitation or claim page will show its token in the replay's metadata. Those tokens are single use and we only store their hashes, so a recorded one can't be replayed once the link is used. If that changes, stop the replay on those pages (`Sentry.getReplay()?.stop()`) instead of relying on masking.
- **Quota.** 50 replays a month on the free plan. A replay only counts when it is sent with an error, so the quota follows the error rate. Once it runs out, errors still report without a replay until the month resets.
- **Bundle size.** The replay integration adds roughly 50 KB (gzip) to every page's client bundle, and its compression runs in a web worker created from a `blob:` URL. If a Content Security Policy is ever added, it needs `worker-src 'self' blob:`.

## Tracing

A trace follows one page load or request through the browser and the Worker, so slow pages and slow calls to Supabase, CHIP or Upstash show up under **Insights** and **Explore → Traces**. Issue #944.

| | Browser | Worker |
| -- | -- | -- |
| What is traced | Page loads and client-side navigations, with Web Vitals (LCP, INP, CLS), resource loads and `fetch` calls | Every request vinext handles (its Next.js-style OpenTelemetry spans: routing, rendering, route handlers, server actions) and the `fetch` calls it makes |
| Integration | `browserTracingIntegration`, added by `@sentry/nextjs` once a sample rate is set | The edge SDK registers an OpenTelemetry tracer provider, which vinext's framework tracer uses |
| Trace headers sent | To this site only (the browser default). The page load picks up the Worker's trace from the `sentry-trace` and `baggage` meta tags vinext renders, so both halves are one trace | None: `tracePropagationTargets: []` in `src/services/sentry/server.ts`, so Supabase, CHIP, Upstash and the rest never receive `sentry-trace` or `baggage` |

- **Sample rate.** `tracesSampleRate` is `0.2` in production and `1` everywhere else (`PRODUCTION_TRACES_SAMPLE_RATE` in `src/services/sentry/options.ts`). The decision is made once per trace in the browser and carried to the Worker, so a sampled page load is traced end to end. The free plan includes 5M spans a month. A traced page load with its requests is roughly 50–150 spans (resource loads are most of them), so 0.2 covers on the order of 150,000 page loads a month. Spans past the quota are dropped, not billed. Check **Stats → Spans** in the first month after launch, and lower the rate if it runs close.
- **Scrubbing.** `scrubUrlsIntegration` scrubs the trace's name, each span's name (`GET https://….supabase.co/rest/v1/users?email=eq.…` becomes `GET https://….supabase.co/rest/v1/users`) and its URL attributes (`url.full`, `http.url`, `http.target`, `url.path`, the `Referer` header), and drops `url.query`, `http.query` and the fragment attributes. With `dataCollection.urlQueryParams: false` the SDK already leaves most query strings out; the scrubber also covers path tokens and anything an instrumentation sets on its own.
- **Flushing on Workers.** The edge SDK flushes when a request's root span ends, through `waitUntil` on the request's execution context. It finds that context under OpenNext's `Symbol.for("__cloudflare-context__")`, which vinext provides (`vinext/shims/request-context`). `flush-after-response.ts` still covers error events. If traces stop arriving while errors keep coming, check that vinext still installs that bridge.
- **Cloudflare traces are separate.** `cloudflare.config.ts` turns on Workers Traces for every request ([below](#cloudflare-workers-logs-traces-and-issues)). Those stay in Cloudflare, cover only the Worker and aren't sampled. Sentry's traces add the browser half and link to errors and replays.

## Application metrics

Counters and distributions the Worker sends to Sentry, under **Explore → Metrics**. Issue #945. Unlike traces, they aren't sampled: every action is counted, so rates and error ratios are exact.

| Metric | Type | Attributes | Recorded in |
| -- | -- | -- | -- |
| `api.action` | counter | `action`, `status`, `outcome` (`ok`, `client_error`, `server_error`, `threw`) | `withAuditContext` (`src/services/supabase/audit-context.ts`), so every webhook, cron job and mutating API route that names an audit context |
| `api.action.duration` | distribution (ms) | same as `api.action` | same |
| `checkout.settlement` | counter | `paid`, `result` (`confirmed`, `failed`, `already_processed`, `amount_mismatch`, `duplicate_payment`, `error`) | `settleCheckoutAttempt` (`src/services/checkout/settle.ts`) |
| `checkout.registrations_confirmed` | counter (value = registrations) | none | same, when a settlement confirms registrations |
| `email.delivery` | counter | `outcome` (`sent`, `not_configured`, `request_failed`, `refused`, `bounced`, `suppressed`) | `deliverEmail` (`src/services/email/transport.ts`) |
| `rate_limit.rejected` | counter | `limit`, `reason` (`exceeded`, `unavailable`) | `enforceRateLimit` (`src/services/rate-limit/limiter.ts`). The per-email sign-in throttles in `src/services/rate-limit/auth.ts` (login lockout, code attempts, resend cooldown) aren't counted. |

- **The `action` attribute is the audit context** (`webhook.chip`, `cron.refunds`, `registration.checkout`, …), so a metric and an audit log row name the same thing. A route without `withAuditContext` isn't counted; tracing still covers it.
- **Attributes stay low-cardinality and personal-data-free.** Use fixed sets of values: never an id, email, name, amount, slug or free text. A new value per user or per tournament makes the metric useless and turns it into personal data. Money amounts stay out entirely.
- **Adding one.** Add its name to `CounterName` or `DistributionName` in `src/services/sentry/metrics.ts` and call `countMetric` or `recordDuration`. Tests get a global mock of that module from `src/test/setup.ts`, so they don't load the Sentry SDK; assert on `vi.mocked(countMetric)`.
- **Flushing on Workers.** Metrics are buffered and normally sent every 5 seconds, a timer a Worker may never reach. `flushAfterResponseIntegration` also hooks `afterCaptureMetric` and schedules `Sentry.flush()` with `after()`, as it does for errors.
- **Duration on Workers.** `performance.now()` in a Worker only advances across I/O, so `api.action.duration` measures time waiting on Supabase, CHIP, Redis and email, not CPU time. That is the part that varies.
- **Quota.** The free plan includes 5 GB of metrics a month. Each metric is a few hundred bytes, so millions of actions fit; past the quota they're dropped, not billed.
- **Privacy.** No personal data is sent (`dataCollection.userInfo` is off, and the attributes above are fixed values), so the Privacy Policy needs no change for metrics.

**Deliberately off:**

- **Personal data the SDK would collect by default.** `@sentry/nextjs` 11 has no `sendDefaultPii`; its `dataCollection` option collects everything unless told otherwise. `src/services/sentry/options.ts` turns off user info (so no IP is sent or inferred), cookies, request and response bodies, query strings and Supabase operation data, and keeps only the `User-Agent` request header. The options are typed with `satisfies`, so an option the SDK doesn't know fails the build. Until #943 the options still said `sendDefaultPii: false`, which the SDK ignored; only the project's *Prevent Storing of IP Addresses* setting kept IPs out.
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
- GitHub variables and Worker secrets store values verbatim. Paste them **without quotes**.
- Locally: leave the DSN unset (the default) and nothing is sent. To test locally, put the DSN in `.env.local` with `NEXT_PUBLIC_SENTRY_ENVIRONMENT=development`.

## Source maps

Both builds upload source maps during the build itself, so there is no separate upload step to forget.

| | `next build` | Cloudflare Workers (`vite build`, ADR 0030) |
| -- | -- | -- |
| Configured in | `withSentryConfig` in `next.config.ts` | `@sentry/vite-plugin` in `vite.config.ts` (vinext ignores `withSentryConfig`'s build options) |
| Runs during | `npm run build`, which nothing deploys since #800 | every `npm run build:vinext` and `npm run deploy:vinext`, and the CI deploy jobs (#799) |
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

**Settings → Developer Settings → Organization Tokens → Create New Token** (name: `cloudflare-build`). Organization tokens are scoped to source-map upload and release management, which is all the build needs. Copy it once; it's shown only at creation. Revoke the old `netlify-build` token if it's still listed.

### 5. Configure the Worker builds

The upload runs wherever `vite build` runs, so the token goes into the build environment, not into the Worker.

- **CI deploy jobs (#799).** Add `SENTRY_AUTH_TOKEN` (the `cloudflare-build` token) as a GitHub Actions secret, and `SENTRY_ORG` and `SENTRY_PROJECT` as variables, and pass all three to the build step's `env`. The deploy job also needs the two `NEXT_PUBLIC_SENTRY_*` values, as variables of each GitHub environment (`staging`, `production`, `preview`).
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

Sentry is a processor that receives personal data: error messages can contain a user id, an email in a validation error, or a quoted row value, and a replay records which pages someone visited and where they clicked, and a trace records how long a page or request took and which addresses were involved. The policy now discloses it in the current version's `src/components/legal/versions/privacy/<version>/PrivacyEn.tsx` and `PrivacyMs.tsx`, which both `/privacy` and the signup modal render:

- **§7 Sharing of Data:** a Sentry entry covering what it receives, the masked recording that comes with an error in the browser (#943), the timing data for a sample of page loads (#944), that its servers are in the **United States** (so reports are processed outside Malaysia), that IPs and cookies aren't sent, and that reports and recordings are deleted after **30 days**.
- **§4 Data Retention:** a row for *Error reports, recordings and timing data (Sentry): 30 days, then deleted automatically*.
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

1. **Server, handled error (also proves the flush).** Send a malformed body to an endpoint that logs and returns 400:

   ```bash
   curl -i -X POST https://staging.mychesstour.com/api/v1/auth/signup/request-code \
     -H 'content-type: application/json' --data 'not json'
   ```

   Expect a 400 (a 429 means the per-IP signup rate limit tripped, since each call counts as an attempt; wait it out). Within a minute you should see a `SyntaxError` issue in Sentry tagged `environment:staging`, with the message *"Failed to parse JSON body in request-code endpoint"* in its extra data. If the 400 arrives but the event never does, the `after()` flush isn't being honoured on the Worker. Check `flush-after-response.ts` before going further.
2. **Browser.** On any staging page, open DevTools and run:

   ```js
   setTimeout(() => { throw new Error("Sentry browser test") })
   ```

   (The `setTimeout` matters. An error thrown directly at the console prompt doesn't reach `window.onerror`.) Expect a browser issue whose stack trace shows the original source, not minified code. Minified frames mean the source-map upload in step 5 didn't happen.
3. **Scrubbing.** Open either event and confirm there's no IP address under *User* and no cookies under *Request*.
4. **Replay.** The browser issue from 9.2 should have a replay under *Replays*. Play it and confirm every piece of text shows as `*`, images are grey boxes, and the *Network* tab lists requests without bodies. Then load `/en?status=open&q=test`, throw the same test error, and confirm the replay's breadcrumbs show `/en?status=open` with no `q`.
5. **Tracing.** Load `/en/invitations/test-token-123?next=%2Fmy` on staging, then open **Explore → Traces** for `environment:staging`. The page load's trace should hold the browser spans and, below them, the Worker's spans for the same request (one trace, not two). Its name and every span's URL should read `/en/invitations/:token` with no query, and the Supabase `fetch` spans should have no query string. If the trace has only browser spans, the Worker's spans aren't joining it. The page's HTML should carry `<meta name="sentry-trace">` and `<meta name="baggage">` (vinext renders them from the `experimental.clientTraceMetadata` that `withSentryConfig` sets), `fetch` calls to `/api/v1/…` should carry a `sentry-trace` header (DevTools → Network), and the Worker's own spans should show up in Sentry at all.
6. **Resolve** the test issues so they don't count as regressions later.

Then repeat step 9.1 against production once, right after its first deploy with the DSN.

**On every Worker build** (staging, production, or a `pr-<number>` Preview), repeat 9.1 and 9.2 against its URL, and also check:

- Both issues show original file names and line numbers (`src/app/...`, `src/services/...`), and their **Release** is the deployed commit's full SHA. A frame marked *"missing source map"* or a release that doesn't match the commit means the build didn't upload: look for `sentry-vite-plugin` errors in the build log.
- No map is served. Take any chunk the page loads (DevTools → Network, `/_next/static/chunks/<name>.js`) and request its map:

  ```bash
  curl -sI https://<worker>/_next/static/chunks/<name>.js.map | head -1
  ```

  Expect a 404.

## Day-to-day

- **Grouping.** Log messages that interpolate an id (e.g. ``console.error(`Refund ${id}: settle_refund failed`, error)``) group by the attached `Error` when there is one. Without one, the id is taken out of the fingerprint ([How a message event is titled and grouped](#what-gets-reported)), so every refund's failure lands in one issue.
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
