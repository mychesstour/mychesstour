# Infrastructure and server locations

Every outside service the app or its tooling depends on, what each one is for, and where its servers are. Use this page when you set up a new environment, choose the region for a new service, or update the privacy policy's cross-border transfer wording (see [error-monitoring.md](./error-monitoring.md), "Still open").

Regions were read from each provider's dashboard or API on **2026-11-27** unless a row says otherwise. A region that couldn't be confirmed is marked **unconfirmed**. Don't fill it in from memory.

## Runtime services

The app calls these while serving requests.

| Service | Used for | Staging | Production | Env vars |
| -- | -- | -- | -- | -- |
| **Cloudflare Workers** | Hosts the app, built with vinext: server rendering, route handlers, `src/proxy.ts` ([ADR 0030](../adr/0030-host-on-cloudflare-workers-with-vinext.md)) | Cloudflare's network, with Smart Placement running the Worker near the services it calls most. Worker `staging`, plus `pr-<number>` Previews | Same. Worker `production` | Configured in `cloudflare.config.ts` |
| **Cloudflare R2 and Durable Objects** | Each Worker's response cache (one bucket and one Durable Object namespace per Worker) | Bucket `staging-response-store-cache-bodies` (Previews: `preview-response-store-cache-bodies`) | Bucket `production-response-store-cache-bodies` | `cloudflare.config.ts` |
| **Supabase** | Postgres, Auth, Storage (including the private `oku-documents` bucket) | `ap-southeast-1` (Singapore), project `mychesstour-staging` | `ap-southeast-1` (Singapore), project `mychesstour`, since #793 (read 2026-12-10) | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLIC_KEY`, `SUPABASE_SECRET_KEY`, `DATABASE_URL` |
| **Upstash Redis** | Signup verification codes (15-minute expiry), rate limits | `ap-southeast-1` (Singapore), database `stirred-crane-91044` | **unconfirmed**: database `obliging-ghost-75666` belongs to an Upstash account the team account can't see | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` |
| **Cloudflare Email Service** | Every email the app sends, including the auth emails (links come from `auth.admin.generateLink` and go out through Email Sending's REST API, not Supabase's mailer). See [Email sending](#email-sending) | **unconfirmed**: Cloudflare doesn't say where outbound email is processed. Domain `mychesstour.com` | Same domain and account | `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `CLOUDFLARE_EMAIL_API_TOKEN`, `EMAIL_FROM_ADDRESS` |
| **CHIP Collect** | Registration and sponsor payments, plus the payment webhook | `gate.chip-in.asia` (shared host, sandbox keys) | `gate.chip-in.asia` | `CHIP_API_KEY`, `CHIP_BRAND_ID`, `CHIP_WEBHOOK_PUBLIC_KEY` |
| **CHIP Send** | Payouts, refunds and prize transfers, plus the payout webhook | `staging-api.chip-in.asia` | `api.chip-in.asia` | `CHIP_SEND_API_URL`, `CHIP_SEND_API_KEY`, `CHIP_SEND_API_SECRET`, `CHIP_SEND_WEBHOOK_PUBLIC_KEY` |
| **Fly.io** | The proxy every CHIP Send call goes through, for its fixed outbound IP ([chip-send-proxy.md](./chip-send-proxy.md)) | `sin` (Singapore), app `mychesstour-chip-send`. Outbound IPv4: **to be recorded at setup** | Same app and IP | `CHIP_SEND_PROXY_URL`, `CHIP_SEND_PROXY_TOKEN` |
| **Sentry** | Error monitoring | US region (`us.sentry.io`) | US region | `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` |
| **PostHog** | Product analytics (cookieless, never identifies users). Browsers reach it through the site's own `/relay` ([analytics.md](./analytics.md#the-relay)) | US Cloud (`us.i.posthog.com`), one project for both sites | US Cloud | `NEXT_PUBLIC_POSTHOG_KEY` |
| **GitHub API** | Turns in-app bug reports into issues, reads releases for the changelog, receives the release webhook | US (github.com) | US | `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET` |
| **Lichess API** | FIDE player and rating lookups ([ADR 0029](../adr/0029-fide-players-come-from-the-lichess-api.md)), because ratings.fide.com refused requests from our former host | **unconfirmed** (public API, no account) | Same | none |

CHIP is a Malaysian provider, but it doesn't publish where its servers are. Ask CHIP before you write that location into the privacy policy.

## Build, CI and tooling

Nothing here handles user requests. Only the GitHub Actions jobs touch user data, and only through the app's own cron routes.

| Service | Used for | Location |
| -- | -- | -- |
| **GitHub Actions** | Tests (`tests.yml`), staging migrations (`staging-migrations.yml`), the scheduled cron calls, and every Worker build and deploy: previews and manual staging redeploys (`workers-deploy.yml`), releases with staging's and production's migrations and deploys (`release-deploy.yml`), both through `worker-deploy.yml` | GitHub-hosted runners (US) |
| **Anthropic** (Claude Code Action) | `claude.yml` (PR and issue assistant) | US |
| **Google Search Console** | Reports how Google crawls and lists the production site; the sitemap is submitted there at launch ([search-console.md](./search-console.md)). The site sends it nothing | Google. Ownership is a TXT record on `mychesstour.com` |
| **Google Fonts** | Cinzel and Lato through `next/font/google` | Downloaded at build time and served from our own domain, so visitors' browsers never call Google |

## DNS

`mychesstour.com` is registered at **Hostinger** (renews by 2027-02-25). The zone is on **Cloudflare** (free plan) since #797, with nameservers `amy.ns.cloudflare.com` and `skip.ns.cloudflare.com` and DNSSEC on (the DS record is at Hostinger). There are no CAA records.

### Records

Read from public DNS on **2026-12-10**.

| Name | Type | Value | Cloudflare proxy | For |
| -- | -- | -- | -- | -- |
| `mychesstour.com` | Proxied to Cloudflare | | Proxied | Redirects with a 308 to `www`. The redirect is set on the zone, not in the app |
| `www` | Worker Custom Domain | Worker `production` | Proxied | Production site |
| `staging` | Worker Custom Domain | Worker `staging` | Proxied | Staging site |
| `mychesstour.com` | MX | `10 mx.zoho.com`, `20 mx2.zoho.com`, `50 mx3.zoho.com` | n/a | Zoho Mail inboxes |
| `mychesstour.com` | TXT | `v=spf1 include:zohomail.com ~all` | n/a | SPF for mail sent from Zoho |
| `mychesstour.com` | TXT | `zoho-verification=zb75178626.zmverify.zoho.com` | n/a | Zoho domain verification |
| `zmail._domainkey` | TXT | `v=DKIM1; k=rsa; p=…` (Zoho Mail admin → Domains → DKIM) | n/a | Zoho DKIM |
| `cf-bounce` | MX, TXT | See [Email sending](#email-sending) | n/a | Cloudflare Email Sending |
| `cf-bounce._domainkey` | TXT | See [Email sending](#email-sending) | n/a | Cloudflare Email Sending DKIM |
| `_dmarc` | TXT | `v=DMARC1; p=quarantine; rua=mailto:dmarc@mychesstour.com` | n/a | DMARC for both senders |
| `default._bimi` | TXT | `v=BIMI1; l=https://assets.mychesstour.com/mct-logo.svg` | n/a | Brand logo in supporting inboxes (#884) |

The `admin` and `staging-admin` hosts and Resend's `send` and `resend._domainkey` records no longer exist.

### Rules

- **Keep one SPF record per name.** A second `v=spf1` TXT on the same name makes SPF fail for every sender. Cloudflare Email Sending puts its SPF on `cf-bounce`, a name of its own, so the apex record stays Zoho's alone.
- **Mail records go in exactly as exported.** Mail breaks without warning: an MX or DKIM mistake doesn't show on the site. Check mail delivery and a sent email's headers (SPF, DKIM and DMARC all `pass`) after every change to them.
- **Site hosts are Worker Custom Domains**, so Cloudflare manages their records and certificates. Add or move one from the Worker (Settings → Domains & Routes), not by editing DNS records.

## Email sending

The app sends through Cloudflare Email Service's REST API ([ADR 0031](../adr/0031-send-email-through-cloudflare-email-service.md)) from `noreply@mychesstour.com`, shown as "MY Chess Tour". Email Sending is part of Workers Paid: 3,000 emails a month are included, then $0.35 per 1,000. New accounts start on a conservative daily quota that Cloudflare raises as the sending reputation builds; ask for a higher limit ("Need a higher limit?" on Cloudflare's [Email Service limits](https://developers.cloudflare.com/email-service/platform/limits/) page) if launch traffic needs it sooner. Read on **2026-12-04** from Cloudflare's documentation.

**Set up once per account:**

1. Compute → Email Service → Email Sending → **Onboard Domain** → `mychesstour.com`. It adds the records below and locks them, so they can only be changed by removing the domain from Email Sending.
2. Create an API token with the account permission **Email Sending: Edit** and nothing else. Set it as `CLOUDFLARE_EMAIL_API_TOKEN` on the staging Worker, its Previews Base and the production Worker ([releases.md](./releases.md)), and in `.env.local` to send from a laptop. `CLOUDFLARE_EMAIL_ACCOUNT_ID` and `EMAIL_FROM_ADDRESS` are plain values in `cloudflare.config.ts`.

| Name | Type | Value | For |
| -- | -- | -- | -- |
| `cf-bounce` | MX | `route1.mx.cloudflare.net`, `route2.mx.cloudflare.net`, `route3.mx.cloudflare.net` | Bounces (return-path domain) |
| `cf-bounce` | TXT | `v=spf1 include:_spf.mx.cloudflare.net ~all` | Email Sending SPF |
| `cf-bounce._domainkey` | TXT | `v=DKIM1; h=sha256; k=rsa; p=…` (Email Sending → Settings) | Email Sending DKIM |

- **DMARC stays ours.** Onboarding adds a `p=reject` record only when the domain has none. `_dmarc` already has `p=quarantine` with reports to `dmarc@mychesstour.com`, which covers Zoho as well, so keep exactly that one record.
- **Resend is retired.** Its DNS records are deleted. The Resend account, and any `RESEND_*` secrets still on the Workers, are cleaned up in #934.
- **Supabase Auth's custom SMTP (#299)** can use Cloudflare too: `smtp.mx.cloudflare.net`, port 465 (implicit TLS), username `api_token`, password a token with **Email Sending: Edit**. Give Supabase its own token, so either can be revoked alone.
- **Delivery after acceptance isn't reported to the app.** A later bounce or a spam complaint shows only in Email Sending's logs in the dashboard.

## Where personal data is stored

Users are mostly in Malaysia, but none of their data is stored there:

- **Singapore:** the staging and production databases and file storage (profiles, registrations, payments, OKU documents, bank details), and the staging Redis. The production Redis is unconfirmed.
- **Cloudflare's network:** requests are processed by the Workers wherever Cloudflare runs them, and cached responses are kept in R2.
- **Unconfirmed:** email content and recipient addresses pass through Cloudflare Email Service, which doesn't say where it processes them. Resend (Japan) keeps its delivery logs for emails sent before #243 until the account is deleted.
- **United States:** error events (Sentry), analytics events (PostHog), bug reports filed as GitHub issues.

The CHIP Send proxy on Fly.io (Singapore) stores nothing, but recipients' bank details and emails pass through it.

The privacy policy currently lists only the US transfers (Sentry and PostHog). Section 7 still needs the Supabase, Cloudflare, Upstash and Fly.io entries (#917). That's the open item in [error-monitoring.md](./error-monitoring.md).

## How to re-check

| Service | Where the region is shown |
| -- | -- |
| Cloudflare Workers | Workers & Pages → the Worker → Settings (placement, domains, bindings). `cloudflare.config.ts` is the source |
| Supabase | Project settings → General → Region, or the Supabase MCP `list_projects` |
| Upstash | Console → database → Details → Region |
| Cloudflare Email Service | Compute → Email Service → Email Sending → `mychesstour.com` → Settings shows the DNS records and their status. No region is shown |
| Fly.io | `fly status` and `fly ips list` in `infra/chip-send-proxy` |
| Sentry | Organization settings → Data storage location (`us.sentry.io` means US) |
| PostHog | Project settings, or `api_host` in `project-get` (`us.i.posthog.com` means US Cloud) |
| DNS records | Cloudflare → `mychesstour.com` → DNS → Records |
| Nameservers, DNSSEC, registrar | `https://rdap.verisign.com/com/v1/domain/mychesstour.com` (`nameservers`, `secureDNS`, registrar entity) |
| What resolvers see | `nslookup -type=MX mychesstour.com 1.1.1.1` on Windows, which has no `dig`; or `https://dns.google/resolve?name=mychesstour.com&type=TXT` |

When a region changes, update this page and the privacy policy in the same PR.
