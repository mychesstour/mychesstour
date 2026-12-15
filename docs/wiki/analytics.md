# Product analytics (PostHog)

How we measure what people do on the site (which pages they reach, where they drop out of registration) and the one-time setup that turns it on. Issue #126.

The code is in place and does **nothing** until `NEXT_PUBLIC_POSTHOG_KEY` is set in a site's environment. Everything under [Setup](#setup) is account and dashboard work: no code changes.

## What gets captured

| Event          | When                                             | Notes                                                                                   |
| -------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `$pageview`    | Every page load and every client-side navigation | From `defaults: "2026-08-30"` (`capture_pageview: "history_change"`)                    |
| `$pageleave`   | Leaving a page                                   | Gives time on page and bounce rate                                                      |
| `$autocapture` | Clicks on links and buttons, form submits        | Element tag, classes, `href`. **No page text** (`mask_all_text`) and never input values |
| `$web_vitals`  | Core Web Vitals, if enabled in the project       | Project setting, off unless you turn it on                                              |

All of it is browser-only, initialised in `src/instrumentation-client.ts` next to Sentry, configured in `src/services/posthog/options.ts`. No server-side events, no custom events yet. `defaults` is pinned to a date so that upgrading `posthog-js` can't silently change what gets captured; move it forward deliberately, after reading PostHog's changelog for the new defaults. Funnels such as _tournament page → `/register` → `/register/success`_ can be built from `$pageview` URLs alone.

### Privacy design

The privacy policy says we use no tracking cookies, and the platform asks for nothing it doesn't need. The setup keeps both true without a consent banner:

- **Cookieless (`cookieless_mode: "always"`).** No cookies, `localStorage` or `sessionStorage`. PostHog counts unique visitors with a hash of IP + user agent + a salt that rotates daily, computed on its servers. Trade-off: the same person is a new visitor each day, and across devices. Daily and weekly unique counts and funnels within a visit still work. **The project setting in step 3 is required, or PostHog silently drops every event.**
- **No page text (`mask_all_text`).** Autocapture records which element was clicked but not its text: names, emails and ratings are rendered as text throughout the app.
- **Never identified.** The code never calls `posthog.identify`, so events can't be tied to an account and no person profiles are created. Don't add `identify` without revisiting the privacy policy. Cookieless mode can't keep an identity between page loads anyway.
- **URLs are scrubbed before sending** (`src/services/posthog/scrub.ts`, a `before_send` hook, using `scrubUrl` from `src/lib/http/scrub-url.ts`, which Sentry shares):
  - the fragment is dropped (Supabase puts session tokens in it on password-recovery and magic-link redirects);
  - query parameters are **allowlisted** (`tab`, `status`, `sort`, `order`, `page`, `utm_*`); everything else goes, including auth codes, `token_hash`, `redirectTo`/`next`, error messages and free-text search;
  - `/invitations/<token>` becomes `/invitations/:token` (the token is a bearer secret);
  - a referrer from another site is cut to its origin (e.g. the CHIP payment page path names a purchase).

  If you add a page whose path or query carries a secret, extend `SECRET_PATH_SEGMENTS` or leave the parameter off the allowlist. Tests are in `src/lib/http/__tests__/scrub-url.test.ts`.

- **Forced off in code, whatever the project settings say:** session replay (records what users see and type), exception capture (Sentry does that), surveys, product tours, conversations, web experiments.
- **Do Not Track** is respected (`respect_dnt`).
- Every event carries an `environment` property from `NEXT_PUBLIC_ENVIRONMENT`, so staging traffic can be filtered out (step 4).

### The relay

Ad-blockers block requests to `*.posthog.com`, so the browser doesn't call PostHog at all (#757). `api_host` is the site's own `/relay`, and a route handler forwards each request to PostHog (`src/app/relay/[...path]/route.ts`, `src/services/posthog/relay.ts`):

- `/relay/static/*` and `/relay/array/*` (scripts the SDK loads later, and remote config) go to `us-assets.i.posthog.com`. Everything else, events and flags included, goes to `us.i.posthog.com`. The hosts are in `src/services/posthog/hosts.ts`.
- Only `Content-Type`, `Content-Encoding`, `User-Agent` and `PostHog-*` headers are passed on. Cookies (the Supabase session), `Referer` (an unscrubbed URL) and `Authorization` never reach PostHog.
- The visitor's IP is passed on as `X-Forwarded-For`, read from `cf-connecting-ip` ([ADR 0035](../adr/0035-client-ip-comes-from-cf-connecting-ip.md)). PostHog needs it for the approximate location and for the cookieless visitor hash. Without it every visitor would look like the Worker, and unique counts would collapse. PostHog received the same IP when browsers called it directly, so the privacy policy doesn't change.
- PostHog's status, body and headers come back unchanged, except `Set-Cookie`. If PostHog can't be reached, the relay answers 502.
- The matcher in `src/proxy.ts` skips `/relay/`, so relayed requests get no locale redirect, session refresh, rate limit or pre-launch gate. The coming-soon page is counted too.
- The path avoids words that filter lists match, such as `analytics`, `posthog`, `tracking` or `ingest`. If a list starts blocking `/relay`, rename the path in `hosts.ts` and the proxy matcher together.
- `ui_host` is `https://us.posthog.com`, so the toolbar still opens PostHog itself.
- Cost: every batch of events the SDK sends is one Worker request, so analytics adds to the Workers request count.

**Deliberately not done:**

- **Consent banner.** Not needed while analytics stays cookieless and anonymous. If cookies or identification are ever wanted, switch to `cookieless_mode: "on_reject"` with a banner, and update the policy.

## Environment variables

| Variable                  | Value                                        | Production site | Staging site  | Secret?                             |
| ------------------------- | -------------------------------------------- | --------------- | ------------- | ----------------------------------- |
| `NEXT_PUBLIC_POSTHOG_KEY` | Project API key (step 2), starts with `phc_` | ✅              | ✅ (same key) | No: it only allows _sending_ events |

- `NEXT_PUBLIC_ENVIRONMENT` (already set on both sites) tags each event. Make sure it is `staging` on staging.
- `NEXT_PUBLIC_` values are **inlined at build time**. Changing them needs a redeploy.
- GitHub environment variables store values verbatim. Paste them **without quotes**.
- Locally: leave the key unset (the default) and nothing is sent. To try it locally, put the key in `.env.local`; events arrive tagged `environment: development`.

## Setup

### 1. Create the PostHog organization and project

1. Sign up at posthog.com on the **free** plan. Use the shared/ops mailbox, as for Sentry, so ownership survives people changes.
2. **Choose the region: US Cloud.** This can't be changed later. It decides where analytics data is stored, and the privacy policy says **United States** (it matches Sentry). If you pick EU instead, change the three hosts in `src/services/posthog/hosts.ts` to `eu.i.posthog.com`, `eu-assets.i.posthog.com` and `eu.posthog.com`, **and** change the policy wording (step 7).
3. Name the organization (e.g. `MY Chess Tour`) and the project (`my-chess-tour`). One project serves both sites.
4. When the onboarding asks to install the snippet or run a wizard, **skip it**. The SDK is already wired in.

### 2. Copy the project API key

**Project settings → General → Project API key** (`phc_…`). This is `NEXT_PUBLIC_POSTHOG_KEY`. Don't confuse it with a _personal_ API key (`phx_…`), which **is** secret and isn't needed.

### 3. Project settings (required before any event is kept)

**Project settings → General** (names may differ slightly in PostHog's UI):

1. **Cookieless server hash mode: enable** (it might be called _Cookieless tracking_). Without it, every event from this app is **dropped**.
2. **Discard client IP data: on.** The policy says PostHog doesn't store IP addresses. Location is still estimated from the IP at ingestion. After step 6, check that events still show a country and that unique visitors aren't all collapsed into one. If either breaks, tell the developer before launch rather than turning the setting off: the policy wording depends on it.
3. **Session replay: leave off.** The code forces it off anyway.
4. **Autocapture: leave on.** **Heatmaps / dead clicks:** your call, they only send coordinates and element selectors. **Web vitals:** your call; cheap and useful.
5. **Exception autocapture: off.** Errors go to Sentry. The code forces it off anyway.
6. **Authorized URLs / Toolbar:** add `https://www.mychesstour.com` and `https://staging.mychesstour.com` so the toolbar works on the live sites.

### 4. Filter staging out of reports

**Project settings → Product analytics → Filter out internal and test users → add filter:** event property `environment` **is not** `production`. (If the filter UI won't take an event property, use `$host` **is not** `www.mychesstour.com` instead; that also drops local traffic.)

Then leave **"Filter out internal and test users"** ticked (the default) on insights and dashboards, and staging and local traffic won't count. Untick it on an insight to see staging, e.g. during step 6.

### 5. Configure the deploys

GitHub → Settings → Environments → `production`, `staging` and `preview` → **Add variable**: `NEXT_PUBLIC_POSTHOG_KEY` = the `phc_…` key. It's a variable, not a secret: it ends up in the browser bundle. The build inlines it, so a Worker doesn't need it.

Then redeploy: **Deploy Workers** → **Run workflow** from `staging` for staging; production picks them up at its next release ([releases.md](./releases.md#redeploying-by-hand)).

### 6. Verify on staging

1. Open `https://staging.mychesstour.com` in a normal browser window. Leave an ad-blocker on if you use one: the [relay](#the-relay) is there to get past it.
2. DevTools → **Network**, filter `relay`. Click around: there should be requests to `staging.mychesstour.com/relay/i/v0/e/` (or `/relay/e/`) returning 200, and none to `posthog.com`.
3. DevTools → **Application**: there must be **no** `ph_…` cookie and **no** `ph_…` entries in Local or Session Storage. If there are, cookieless mode isn't active.
4. In PostHog, **Activity** (live events), with _Filter out internal and test users_ **unticked**: `$pageview` events appear with `environment = staging`.
5. Scrubbing: visit `https://staging.mychesstour.com/en/auth/login?redirectTo=/my&message=x` and `https://staging.mychesstour.com/en/invitations/test-token-123`. In Activity the URLs must show as `/en/auth/login` and `/en/invitations/:token` (`helper-invitations` and `claim` tokens are scrubbed the same way).
6. Open one event and check its properties: no `$ip`, and a `$geoip_country_name` for where you are, not where the Worker ran. The wrong country means the relay isn't passing the IP on.
7. Tick _Filter out internal and test users_ again: the staging events disappear from insights.

Repeat 1–4 on production after its first deploy with the key (expect `environment = production`, and the events stay visible with the filter ticked).

### 7. Privacy policy (wording added; review before launch)

PostHog is a processor that receives personal data (an IP address at ingestion, and browsing behaviour). The policy discloses it in the current version's `src/components/legal/versions/privacy/<version>/PrivacyEn.tsx` and `PrivacyMs.tsx`, which both `/privacy` and the signup modal render:

- **§7 Sharing of Data:** a PostHog entry: what it receives, that the IP is used for approximate location and not stored, no cookies or device storage, not linked to the account, URLs scrubbed, servers in the **United States**.
- **§4 Data Retention:** _Usage analytics (PostHog): 1 year, then deleted automatically._
- **§8 Cookies:** analytics uses no cookies or device storage.
- The first-version summary in `src/lib/reference/legal.ts` mentions PostHog.

`TERMS_VERSION` was **not** bumped, for the same reason as Sentry ([error-monitoring.md](./error-monitoring.md#8-privacy-policy-wording-added-review-before-launch)): nothing has been published to users yet. Once the platform is live, a change like this needs a new `TERMS_HISTORY` entry.

**If the setup changes, change the policy with it:**

- **Region:** the policy says United States. An EU project means new wording.
- **Retention: confirm "1 year".** Check the organization's billing/plan page for the event retention on the plan you're on. If it is longer (paid plans keep data for years), either set a shorter retention in PostHog if the plan allows it, or change the policy to state the real period.
- **Discard client IP data** must stay on, or remove "which PostHog does not store" from the policy.
- Adding `identify`, session replay, or cookies all need new wording (and, for cookies, a banner).

**Still open:** a second person reviews the wording before launch, together with the Sentry wording, including whether the US transfer needs anything more under the PDPA's cross-border transfer rules (s129).

## Day-to-day

- **Quota.** The free plan includes a monthly allowance of analytics events (1 million at the time of writing). Check **Billing** in the first week after launch. With no card on file, PostHog stops ingesting over the allowance rather than billing; if a card is added, set a billing limit.
- **Funnels.** Build them from `$pageview` with _Path name_ filters: `/tournaments/<slug>` → `/tournaments/<slug>/register` → `/tournaments/<slug>/register/success` (or `/register/failure`). Paths keep the slug, so a funnel can be per tournament, or across all of them with _contains_ `/register/success`. The success page is CHIP's return page, so it counts players who came back from paying, not confirmed payments: the webhook confirms those.
- **Custom events.** If a step isn't a page (e.g. "clicked Pay"), add `posthog.capture("…")` in the component. Keep personal data out of event properties. The `before_send` hook only scrubs URL properties.
