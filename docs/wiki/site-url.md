# Site URL: public links vs. internal API calls

The app reaches its own pages and routes in two different ways, and each needs a different source:

| Job                                                               | Who follows the URL                     | Origin comes from                              |
| ----------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------- |
| **Outbound link**: an email, a password reset, a payment redirect | A person, later, from outside the app   | `NEXT_PUBLIC_SITE_URL`                         |
| **Internal API call**: a server component reading `/api/v1/...`   | This server, during the current request | No URL at all: `callRoute` runs the handler in-process |

Using the wrong source in either case is a bug. Each mistake shows up differently.

## `NEXT_PUBLIC_SITE_URL`: the canonical public address

It is set per environment, as a variable of the GitHub environment the build reads (the build inlines it):

| Where                                 | Value                                       |
| ------------------------------------- | ------------------------------------------- |
| GitHub environment `production`       | `https://www.mychesstour.com`               |
| GitHub environment `staging`          | `https://staging.mychesstour.com`           |
| A Worker Preview                      | The preview's own URL, computed by the build |
| `.env.local`                          | `http://localhost:3000`                     |

Use it whenever the URL leaves the request and someone follows it later. The request's own host is wrong for that job: it could be a preview hostname, an internal proxy host or a `*.workers.dev` URL. None of those should end up in a user's inbox or in a payment provider's records.

Page links are built with `pageUrl(path, locale)` from `src/i18n/urls.ts`, which adds the `/en` or `/ms` prefix (and leaves `/admin/...` alone). See [i18n.md](./i18n.md). Emails link in the recipient's language (`users.locale`, #899).

Current uses:

| Where                                                            | URL built                                                                                                             |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/services/email/email.ts`, every template with a link        | e.g. `{{browseUrl}}` → `/{locale}` (the tournament list, #615), dashboard link → `/{locale}/my/organizations`, Settings link → `/{locale}/settings` |
| `src/app/[locale]/auth/forgot-password/_actions/forgotPassword.ts` | Reset link → `/api/v1/auth/callback?token_hash=…&type=recovery&next=/{locale}/auth/update-password`                   |
| `src/services/organizations/invitations.ts`, `invitationUrl`     | Invitation link → `/{locale}/invitations/{token}`                                                                     |
| `src/app/api/v1/tournaments/[slug]/checkout/route.ts`            | CHIP `success_redirect` / `failure_redirect` / `cancel_redirect` → `/{locale}/tournaments/{slug}/register[/success\|/failure]`, in the payer's `NEXT_LOCALE` |
| `src/services/prizes/funding-requests.ts`, `createLink`          | A sponsor's CHIP redirect → `/{locale}/prize-funding/thank-you`, and the "tournament is open" email's links           |

One use isn't a link: `src/lib/http/origin-policy.ts` derives the API's allowed cross-origin callers from it (the site and its `admin.` subdomain, #614).

Payment _status_ never depends on this value. It arrives through the CHIP account webhook (`/api/v1/webhooks/chip`), which is configured in the CHIP dashboard, not per purchase. See [payment-flow.md](./payment-flow.md) and [chip-webhook.md](./chip-webhook.md).

Every call site falls back to `http://localhost:3000` when the variable is unset, so a missing value never produces a link starting with `undefined/`.

## Internal API calls: `callRoute`

A server component that needs one of the app's own API routes calls the route handler **in-process**, with `callRoute` (`src/lib/http/call-route.ts`, #795). Nothing goes over the network, so the page always reads the API of the build that is rendering it.

```ts
import { callRoute } from "@/lib/http/call-route";
import { GET as getDashboard } from "@/app/api/v1/organizations/[orgId]/dashboard/route";

const res = await callRoute(getDashboard, `/api/v1/organizations/${orgId}/dashboard`, { orgId });
```

- It builds a synthetic `NextRequest` for the path and passes the route its `params`. The handler's `cookies()` and `headers()` still read the page's own request, so the route sees the same session.
- It replaced `selfApiFetch`, which fetched the route over HTTP. On Cloudflare Workers a Worker can't fetch its own hostname, so those pages failed ("Tournament Not Found" while the API itself worked).
- Before that, fetching `NEXT_PUBLIC_SITE_URL` from a server component read a *different* build whenever the page was served elsewhere. The organizer dashboard once showed "No payout bank account" for an org whose account was pending, because it read a staging API from before `bank_account` was added.

`resolveRequestOrigin(headers)` (`src/lib/http/self-fetch.ts`) still works out the origin of the request being handled: `x-forwarded-host` else `host`, and `x-forwarded-proto` else `http` for loopback hosts and `https` otherwise, falling back to `NEXT_PUBLIC_SITE_URL`. The origin policy uses it for same-origin checks ([ADR 0005](../adr/0005-browser-api-origin-policy.md)). Tests: `src/lib/http/__tests__/self-fetch.test.ts`.

Callers include the home page's tournament list, the tournament and registration pages, `/my`, `/settings`, the organizer dashboard, payouts, members, create and edit pages, and the admin dashboard (`git grep callRoute`).

## Rule of thumb

> Will a person or a third party follow this URL after the current request ends? → `NEXT_PUBLIC_SITE_URL`.
> Is this server calling itself right now? → `callRoute`.

Do not write a new `fetch(\`${process.env.NEXT_PUBLIC_SITE_URL}/api/...\`)` in a server component.

A consequence worth knowing when testing: on a branch deploy or deploy preview, outbound links still point at staging. A CHIP payment started on a preview redirects back to `staging.mychesstour.com`, and an email sent from one links to staging. That is expected; to test the full round trip, use staging itself.
