# MY Chess Tour — API Reference

What the HTTP API under `src/app/api/v1` actually is: every route, who may call it, and the conventions they share. The route files are the source of truth. Request and response shapes are documented in each route's header comment and its `__tests__`, and the money flows are walked through end to end in their own pages:

- [authentication-flow.md](./authentication-flow.md): sessions, `getAuthClaims()` vs `getUser()`, the proxy
- [roles-and-permissions.md](./roles-and-permissions.md): the roles and permission keys referenced below
- [payment-flow.md](./payment-flow.md), [refund-flow.md](./refund-flow.md), [payout-flow.md](./payout-flow.md), [prize-flow.md](./prize-flow.md): the money paths
- [chip-webhook.md](./chip-webhook.md): the two CHIP webhooks

## Table of Contents

1. [Authentication & authorization](#1-authentication--authorization)
2. [Conventions](#2-conventions)
3. [Endpoints](#3-endpoints)
4. [Errors](#4-errors)
5. [Rate limiting](#5-rate-limiting)
6. [CORS and origin policy](#6-cors-and-origin-policy)

---

## 1. Authentication & authorization

- **Sessions** are Supabase Auth cookies (`sb-*`), email + password only. The proxy (`src/proxy.ts`) verifies and refreshes the JWT on every matched request, including `/api`. Routes read the caller with `getAuthClaims()`, which returns the `public.users.id` as `id`. The one exception is checkout, which also calls `getUser()` for an immediate revocation check before taking money.
- **Sign-in, sign-out, password reset and password change are server actions, not API routes:** `src/app/[locale]/auth/login/_actions/login.ts`, `logout/_actions/logout.ts`, `forgot-password/_actions/forgotPassword.ts`, `update-password/_actions/updatePassword.ts` and `settings/_actions/changePassword.ts`. Only signup (three steps) and the email-link callback are routes.
- **Authorization** is data-driven: roles map to permission keys (`roles`, `permissions`, `role_permissions`), checked with `has_org_permission` / `has_global_permission`. In a route that is `hasOrgPermission`, `authorizeOrgPermission`, or `hasGlobalPermission` with a `platform.*` key. RLS enforces the same keys underneath, and a database function that acts for a user checks that user's permission again (#1002, [roles-and-permissions.md](./roles-and-permissions.md) §5.1).
- **Some organizer routes check the role name**, not a key: tournament create, edit, publish, close registration, cancel and participant export require an `owner` or `admin` membership of an **approved** organization (`authorizeTournamentManager` in `organizations/[orgId]/tournaments/[id]/_lib/authorize.ts`, or the same check inline). See the warning in [roles-and-permissions.md](./roles-and-permissions.md) §5.2.
- **Machine callers:** the CHIP webhooks verify an RSA signature, and the cron routes require `Authorization: Bearer $CRON_SECRET`.

---

## 2. Conventions

**Base URL:** `/api/v1`.

**Format:** JSON bodies. Instants are ISO 8601. Money is integer **sen** (`*_cents`). A tournament's calendar dates (`start_date`, `end_date`) are dates at the venue, in `tournaments.timezone`, and "today" for a tournament is today there (see [tournament-editing.md](./tournament-editing.md#stages)).

**Envelope:**

```json
// Success: most routes
{ "data": { ... } }

// Error: every route
{ "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [...] } }
```

A few routes answer success with a flat object instead of `data`: the signup steps and `/profile/oku` (`{ message }`), `PATCH /profile` (`{ success }`), `/tournaments/name-check` (`{ available }`) and `/feedback` (`{ reference }`). Check the route's tests before relying on a shape.

**No pagination or server-side filtering on public lists.** `GET /tournaments` returns every published tournament, ordered by start date, with live participant counts. The home page filters and searches it in the browser.

**Validation** is hand-written per route (no schema library), returning `400 VALIDATION_ERROR`, with `details[]` naming the fields where there is more than one (e.g. publish).

**Database errors are never shown to users.** `internalErrorResponse()` (`src/lib/http/internal-error.ts`) logs the real error and answers `500 INTERNAL_ERROR` with a generic message (#487).

**Notification emails go out after the response.** A route never waits for the email provider: it schedules its `notify*` call with `afterResponse(task)` from `src/lib/http/after-response.ts`, which wraps Next's `after()` so the platform keeps the function alive until the email is sent. This also applies to emails sent from services a route calls (`settlePayout`, `fireRefund`, bank verification). When the reader would notice the order of emails, wrap the work in `inOrderAfterResponse(fn)`: every task `fn` schedules, at any depth, then runs one at a time in scheduling order. Examples are the admin payout review ("approved" before "processed") and cancellation approval (the cancellation notice before "refund completed"). The exceptions are emails whose result goes back to the user: verification codes, password resets, and member invitations (`email_sent`). In tests, the setup file holds `after()` callbacks until `runAfterCallbacks()` from `src/test/after.ts` is called.

**Routes that read email templates from disk** declare `export const runtime = "nodejs"`.

---

## 3. Endpoints

Paths are relative to `/api/v1`. "Signed in" means any authenticated user; a key in backticks is the permission checked on the organization in the path.

### Auth

| Method | Path | Who | What |
| -- | -- | -- | -- |
| POST | `/auth/signup/create-account` | Public | Create the account (`handle_new_user` creates `users` + `players`) and email a 6-character code. Rolls the account back if the code can't be stored or sent. |
| POST | `/auth/signup/verify-code` | Public | Check the code (15-minute TTL, attempt-limited), mark the account verified and sign in. |
| POST | `/auth/signup/request-code` | Public | Send a new code. Always a generic 200, so it can't be used to find accounts. |
| GET | `/auth/callback` | Public | Email-link landing: `verifyOtp` on `token_hash` + `type` (password recovery), then redirect to `next`. |

The verify step is gated by the `SIGNUP_STEP_COOKIE`. Details in [authentication-flow.md](./authentication-flow.md).

### Profile (the signed-in player)

| Method | Path | Who | What |
| -- | -- | -- | -- |
| GET, PATCH | `/profile` | Signed in | Read or update the player profile. DOB, gender, nationality, a confirmed `fide_id` or national rating ID, and the identity document are set-once. `id_type` (`nric`, `passport`) and `id_number` are sent together, and a passport needs a nationality, saved or in the same request; the response has `id_type` and `id_last4`, and the number is never returned. Another player's document is a 409 `IDENTITY_IN_USE` (#1037). Nationality is an ISO 3166-1 alpha-2 code from the country list (#954); a name or alpha-3 code is a `VALIDATION_ERROR`. A new `fide_id` is checked against FIDE and stores FIDE's name and title in `fide_players` and this month's ratings in `fide_ratings` (#1005). An id FIDE doesn't list gets a 409 `FIDE_ID_UNLISTED`; sent again with `accept_unlisted_fide_id: true`, it is saved with `fide_rating_verified: false`, gets a nameless `fide_players` row and an empty `fide_ratings` row, and can still be changed or, with `fide_id: null`, removed (#1193). `national_rating_ids` is a list of changes, `[{ country, national_rating_id, accept_unlisted? }]`, one per country; a country left out keeps its ID and `national_rating_id: null` removes an unconfirmed one (#1247). An ID on the country's imported list (`national_players`, #1082) is confirmed if the name matches (else 422 `NATIONAL_NAME_MISMATCH`, #1007). One that isn't listed gets a 409 `NATIONAL_RATING_ID_UNLISTED` with its `country`; sent again with `accept_unlisted: true`, it is saved unconfirmed and can still be changed (#1192). An ID from a country whose list we don't import is saved unconfirmed without asking. The response lists them as `[{ country, national_rating_id, verified, rating }]`. `avatar_path` is a file in `players/<player id>/`. |
| POST | `/profile/consents` | Signed in | Record a grant of health data consent (#451). Called before the OKU upload. |
| POST, DELETE | `/profile/oku` | Signed in | Submit the uploaded OKU card for review (upserts the `oku_verifications` row as `pending` and deletes a replaced card), or withdraw it, which deletes the row and the files. |
| GET | `/me/registrations` | Signed in | The player's registrations with tournament, payment and refunds. Runs the lazy payment-expiry sweep first. |
| POST | `/me/checkouts/:id/reschedule-choices` | The checkout's payer | Keep or refund every player of the checkout after a date change (#1259): `choices`, a list of `{ registration_id, choice }`. All are saved or none, once. 409 when the players don't match, the deadline has passed or it was already answered. |
| POST | `/me/profile-claims` | Signed in | Ask for an old profile from before the caller had an account (#1038): `first_name`, `last_name`, `id_type`, `id_number`, and `nationality` with a passport. Always 202 `{ received: true }`, whether or not a profile matches. A MyKad is checked against the caller's own date of birth. A match emails the admins after the response (#1263). |
| POST | `/me/invitations/:id/accept` | Signed in (invitee) | Accept one of your own organization invitations, by id. |
| POST | `/me/invitations/:id/decline` | Signed in (invitee) | Decline one, by id. |

### Tournaments (public) and checkout

| Method | Path | Who | What |
| -- | -- | -- | -- |
| GET | `/tournaments` | Public | Every published tournament with participant counts (`get_participant_counts`). |
| GET | `/tournaments/:slug` | Public | One published tournament's details. |
| GET | `/tournaments/name-check` | Public | `?name=…&excludeId=…`: whether a tournament name is free (wizard): no published tournament has it, past ones included, case ignored. Drafts and cancelled tournaments don't count. |
| POST | `/tournaments/:slug/checkout` | Signed in | **The only register-and-pay entry point.** Checks deadline, a complete profile, eligibility, fee tier, and capacity; creates or resumes the registration and its payment attempt. A player with no date of birth, gender, nationality or identity document number is a 422 `VALIDATION_ERROR` naming the player and what's missing (#1199). `422 REGISTRATION_PAUSED` while a cancellation request is waiting (#1186). Returns `{ data: { checkout_url, items: [{ registration_id }] } }`. A zero-fee tier confirms without CHIP and returns `redirect_url` (the confirmation page) in place of `checkout_url`. `items` holds one entry per registration in the purchase; today that is always one (#513). See [payment-flow.md](./payment-flow.md). |

There is no player cancellation route yet (#509).

### Invitations (by link)

| Method | Path | Who | What |
| -- | -- | -- | -- |
| POST | `/invitations/:token/accept` | Signed in as the invited address | Accept: inserts the membership with the offered role. |
| POST | `/invitations/:token/decline` | Anyone with the link | Decline. No account needed. |

Only the token's SHA-256 is stored. Invitations expire 30 days after they were sent.

### Organizations

| Method | Path | Who | What |
| -- | -- | -- | -- |
| GET, POST | `/organizations/applications` | Signed in | List your own applications, or apply. Apply creates the organization, its first application (pending), its KYB documents and its agreement acceptance in one transaction (`create_organization_application`). Documents carry no type: the entity rule is a registration number where the entity has one and 1 to 10 documents, and the reviewer reads the files. No bank account: an approved organization adds one with `PUT /organizations/[orgId]/bank-account` (#671). |
| GET | `/organizations/search` | Signed in | Approved organizations by name (id + name), for picking a payout beneficiary. |
| PATCH | `/organizations/:orgId` | `org.update` | Edit the organization profile. |
| GET | `/organizations/:orgId/dashboard` | Member of an approved org | Dashboard stats, tournaments, agreement and bank-account notices. |
| POST | `/organizations/:orgId/agreement` | `org.agreement.accept` | Accept the current Organizer Agreement version. |
| GET, PUT | `/organizations/:orgId/bank-account` | `bank_account.read` / `bank_account.replace` | Masked payout account, or replace it (supersedes the row; re-verified with CHIP Send). |
| GET | `/organizations/:orgId/members` | Member of an approved org | Members with roles. |
| POST | `/organizations/:orgId/members/invite` | `staff.invite` | Invite by email as `admin`. Creates an invitation, grants nothing. |
| PATCH, DELETE | `/organizations/:orgId/members/:id` | `staff.role.update` / `staff.remove` | Change a member's role, or remove them. Not yourself, never `owner`. |
| GET | `/organizations/:orgId/invitations` | `staff.invite` | Pending and unanswered expired invitations. |
| DELETE | `/organizations/:orgId/invitations/:id` | `staff.invite` | Revoke one. Re-inviting the address resends it. |

### Organizer tournaments

| Method | Path | Who | What |
| -- | -- | -- | -- |
| GET | `/organizations/:orgId/tournaments` | `tournament.read` | Every tournament of the organization, 20 a page. `?q=` (name), `?status=draft\|published\|ongoing\|completed\|cancelled`, `?page=`. Upcoming and ongoing ones first, then drafts, finished and cancelled ones. |
| POST | `/organizations/:orgId/tournaments` | `tournament.create` | Create a draft. A nationality restriction must be an ISO 3166-1 alpha-2 code from the country list (#954), on create and on PATCH. |
| GET, PATCH | `/organizations/:orgId/tournaments/:id` | `tournament.read` / `tournament.update` | Read for editing, or update. What may change depends on the stage: [tournament-editing.md](./tournament-editing.md). |
| POST | `/organizations/:orgId/tournaments/:id/publish` | `tournament.publish` | Validate and publish a draft (slug on first publish). |
| POST | `/organizations/:orgId/tournaments/:id/close-registration` | `tournament.registration.close` | Close registration now. Irreversible. |
| POST | `/organizations/:orgId/tournaments/:id/cancel` | `tournament.cancel` | File a cancellation request with a reason. Registration is paused until a platform admin reviews it, and the admins are emailed (#1186). |
| GET | `/organizations/:orgId/tournaments/:id/participants/export` | `registration.export` | The confirmed players as an `.xlsx` in Swiss-Manager's rating-list format (#1234): `ID_No` is the national rating ID of the tournament's `venue_country`, or the player's MCT ID (#1260) when they have none or share an unconfirmed one with another player in the file, `Fed` the federation FIDE lists the player under (`FID` for one playing under FIDE itself) or, with no verified FIDE ID, the FIDE code of their nationality, and `Group` is `OKU` for a verified OKU player. Pending and charged-back players are left out. Refused with 403 `PARTICIPANT_EXPORT_CLOSED` from the 3rd day after the tournament, when the results are final (#1181). |
| PUT | `/organizations/:orgId/tournaments/:id/beneficiary` | `payout.beneficiary.nominate` | Nominate another organization to receive the payout, or withdraw (`null`). |

### Organizer payouts

| Method | Path | Who | What |
| -- | -- | -- | -- |
| GET, POST | `/organizations/:orgId/payouts` | `payout.read` / `payout.request` | Per-tournament payout position and history (including as beneficiary), or request an early payout. |
| GET | `/organizations/:orgId/nominations` | `payout.beneficiary.respond` | Payout nominations waiting on this organization. |
| POST, DELETE | `/organizations/:orgId/nominations/:tournamentId` | `payout.beneficiary.respond` | Accept or decline a nomination. |

### Admin

Each route checks the `platform.*` key of its action ([roles-and-permissions.md](./roles-and-permissions.md#41-platform-platform_admin)).

| Method | Path | Key | What |
| -- | -- | -- | -- |
| GET | `/admin/dashboard` | every read key it shows | Platform stats (users, organizations, tournaments, registrations, platform fees), recent tournaments, and the stuck-refund count. |
| GET | `/admin/applications` | `platform.org_application.read` | Organizer applications. |
| GET, PATCH | `/admin/applications/:id` | `platform.org_application.read` / `.review` | One application (last 4 of the account, signed document URLs, and the other organizations with its registration number), or approve/reject it. Approval creates the owner membership. 409 `REGISTRATION_NUMBER_TAKEN` names the approved organization that has the number (#1174). |
| POST | `/admin/organizations/:id/pricing-plan` | `platform.org_pricing_plan.update` | Move an approved organization to another pricing plan, with a reason. 409 `PLAN_UNCHANGED` if it is already on it. The owner and admins are emailed (#1063). |
| PATCH | `/admin/oku/:playerId` | `platform.oku.review` | Approve or reject a pending OKU verification. `document_path` is the card the admin saw; if the player has uploaded another since, the answer is 409 `OKU_DOCUMENT_CHANGED` and nothing is reviewed (#1053). |
| PATCH | `/admin/profile-claims/:id` | `platform.profile_claim.review` | Approve or reject a claim on an old profile (#1038); a rejection needs `review_note`. Approval copies the claimant's photo and OKU card to the old profile's folder, then merges the two profiles. 409 `CLAIM_REVIEWED`, `CLAIM_NOT_ALLOWED` (it has an account or a guardian now), `CLAIM_SAME_TOURNAMENT` or `CLAIM_FILES_CHANGED` (approve again). |
| PATCH | `/admin/tournament-cancellations/:id` | `platform.tournament_cancellation.review` | Approve (cancels, queues a refund per paid player) or reject a cancellation request. `409 TOURNAMENT_STARTED` once the tournament has started. |
| GET | `/admin/refunds` | `platform.refund.read` | Refunds stuck in `pending`. |
| POST | `/admin/tournaments/:id/refunds` | `platform.refund.create` | Refund part of the fee (#1281): `registration_ids`, `amount_cents` for each, `note` (the reason). All or none; `409` with `REFUND_NOT_ALLOWED`, `REFUND_ALREADY_QUEUED`, `REFUND_EXCEEDS_PAYMENT` or `REFUND_BLOCKED_BY_PAYOUT`. |
| POST | `/admin/refunds/:id/refire` | `platform.refund.refire` | Retry one, reconciling with CHIP first. |
| GET, POST | `/admin/payouts` | `platform.payout.read` / `.queue` | The payout queue and what could be paid now, or queue and send a payout. |
| PATCH | `/admin/payouts/:id` | `platform.payout.review` | Approve or reject an early payout request. |
| POST | `/admin/payouts/:id/send` | `platform.payout.send` | Retry sending an approved payout. |

Admin **pages** with no route of their own read through the server (e.g. `/admin/tournaments`, every tournament with a name search, a status filter and paging, #1316, and `/admin/tournaments/[id]`, the read-only manage view, #557). There is no transactions or users API (#110).

### Feedback

| Method | Path | Who | What |
| -- | -- | -- | -- |
| POST | `/feedback` | Public (tighter limit signed out) | In-app bug report (#616). Saved to `bug_reports`, then filed as a GitHub issue on the public repo labelled `bug` + `user-reported`, without the reporter's identity. |

### Changelog

| Method | Path | Who | What |
| -- | -- | -- | -- |
| GET | `/changelog` | Public | `?after=v0.10.0-alpha`: the releases after that one that this build carries, newest first, from the cached GitHub release notes (#640), in the request's language (`NEXT_LOCALE`, then `Accept-Language`), with English where a release has no Bahasa Malaysia notes (#929). Used by the "What's new" dialog. 503 when GitHub can't be read. |

### Webhooks and crons (machine callers)

| Method | Path | Auth | What |
| -- | -- | -- | -- |
| POST | `/webhooks/chip` | RSA-SHA256 `X-Signature` (`CHIP_WEBHOOK_PUBLIC_KEY`) | CHIP Collect: registration payments and refunds. |
| POST | `/webhooks/chip/send` | RSA-SHA512 `X-Signature` (`CHIP_SEND_WEBHOOK_PUBLIC_KEY`) | CHIP Send: bank account verdicts, budget allocations, payout and prize-award transfers. |
| POST | `/webhooks/github` | HMAC-SHA256 `X-Hub-Signature-256` (`GITHUB_WEBHOOK_SECRET`) | GitHub release events: invalidate the cached changelog (#640). |
| POST | `/cron/refunds` | `CRON_SECRET` | Fire queued cancellation refunds. Every 5 minutes (`.github/workflows/cancellation-refunds.yml`). |
| POST | `/cron/payouts` | `CRON_SECRET` | Bank registrations, payout and prize sweeps. Daily at 01:00 UTC (`organizer-payouts.yml`). |
| POST | `/cron/tournament-requests` | `CRON_SECRET` | Reject the cancellation and new-dates requests whose tournament has started, and remind admins of the ones 3 days or 1 day from the start (#1186). Daily at 23:00 UTC (`tournament-requests.yml`). |
| POST | `/cron/chargebacks` | `CRON_SECRET` | Remind platform admins of every open chargeback. Mondays at 01:30 UTC (`chargeback-reminders.yml`). |
| POST | `/cron/gateway-fees` | `CRON_SECRET` | Book the CHIP fees that weren't known at settlement ([payment-flow.md](./payment-flow.md#chips-fees-1283)). Daily at 02:00 UTC (`gateway-fees.yml`). |
| POST | `/cron/fide-ratings` | `CRON_SECRET` | Store every player's FIDE record in `fide_players` and the month's ratings in `fide_ratings`, and set `fide_rating_verified` on the unverified ids FIDE now lists under the player's name ([ADR 0043](../adr/0043-a-fide-id-can-be-used-before-it-is-listed.md)). Monthly (`fide-ratings.yml`). |
| POST | `/cron/national-ratings` | `CRON_SECRET` | Import MCF's rating list into `national_players` and `national_ratings` ([ADR 0040](../adr/0040-mcf-ratings-are-imported-from-its-published-list.md)). Monthly (`national-ratings.yml`). |
| POST | `/cron/guardianships` | `CRON_SECRET` | End the minor guardianships whose dependent has aged out and send the age-out notices (`guardianship_age_out_notices`). A player counts as 18 from 00:00 UTC on their 18th birthday (`current_date`). Daily at 03:00 UTC (`guardianship-age-outs.yml`). |
| POST | `/cron/audit-logs` | `CRON_SECRET` | Prune audit rows past retention; a dry run unless `AUDIT_LOG_PRUNE=delete`. Daily at 02:30 UTC (`audit-log-retention.yml`). |
| POST | `/cron/accounts` | `CRON_SECRET` | Delete the accounts whose deletion started 30 days ago or more, or close them if they have paid ([account-deletion.md](./account-deletion.md)). On the 1st and 15th of the month at 04:00 UTC (`account-purge.yml`). |
| POST | `/cron/account-emails` | `CRON_SECRET` | Email the users whose account deletion started, or was cancelled by a sign-in that didn't send it itself ([account-deletion.md](./account-deletion.md#the-emails)). Hourly (`account-emails.yml`). |
| POST | `/cron/organization-documents` | `CRON_SECRET` | Remove business verification documents (files, then rows) 6 months after the organization was deleted (30 days if it never published a tournament), or 30 days after its application was rejected. Daily at 03:30 UTC (`organization-document-retention.yml`, [organization-offboarding.md](./organization-offboarding.md)). |

---

## 4. Errors

Every error has the `{ "error": { "code", "message", "details"? } }` shape. The common codes:

| HTTP | Code | When |
| -- | -- | -- |
| 400 | `VALIDATION_ERROR` | The request fails validation |
| 400 | `INVALID_JSON` | The body isn't JSON |
| 401 | `UNAUTHORIZED` | No session |
| 403 | `FORBIDDEN` | Missing role or permission, or the organization isn't approved |
| 403 | `FORBIDDEN_ORIGIN` | A write or preflight from an origin the API doesn't allow ([§6](#6-cors-and-origin-policy)) |
| 404 | `NOT_FOUND` | No such resource, or not visible to the caller |
| 409 | `CONFLICT` | State conflict (e.g. a locked field changed, a duplicate) |
| 429 | `RATE_LIMITED` | Over a rate limit ([§5](#5-rate-limiting)) |
| 500 | `INTERNAL_ERROR` | Anything unexpected; details are logged, never returned |

Domain-specific codes are returned where the UI acts on them, for example `ALREADY_REGISTERED`, `CAPACITY_FULL`, `REGISTRATION_CLOSED`, `ELIGIBILITY_ERROR`, `INVALID_FEE_TIER`, `PAYMENT_IN_PROGRESS` (409, with `unlock_at`), `PRIZE_POOL_NOT_FUNDED` (422) and `PAYMENT_GATEWAY_ERROR` (503) at checkout; `EMAIL_EXISTS`, `CODE_INVALID`, `CODE_EXPIRED` and `TOO_MANY_ATTEMPTS` at signup; `CONSENT_REQUIRED`, `BANK_ACCOUNT_IN_USE`, `IDENTITY_IN_USE` (409) and `NAME_TAKEN` elsewhere. Grep the route for the full set.

---

## 5. Rate limiting

Every limit lives in `src/services/rate-limit/limits.ts` (#613). A rule counts each request in a fixed window (Upstash Redis) against every bucket that applies: per user, per client IP, and/or per IP only when signed out. A request over any bucket gets:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 480
```

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "You've tried to register several times in a short time. Please try again in 8 minutes.",
    "retry_after": 480
  }
}
```

The message is written for the user and the UI shows it as is.

| Rule                   | Routes                                                                                  | Window | Per user | Per IP              |
| ---------------------- | --------------------------------------------------------------------------------------- | ------ | -------- | ------------------- |
| `api` (baseline)       | every `/api` route, in `src/proxy.ts`, signed-in only                                   | 1 min  | 120      | —                   |
| `signup`               | `POST /auth/signup/create-account`, `/request-code`                                     | 10 min | —        | 30                  |
| `memberInvite`         | `POST /organizations/:orgId/members/invite`                                             | 1 h    | 30       | 60                  |
| `payoutNomination`     | `PUT .../tournaments/:id/beneficiary`                                                   | 1 h    | 20       | 40                  |
| `checkout`             | `POST /tournaments/:slug/checkout`                                                      | 10 min | 10       | 30                  |
| `fideLookup`           | `PATCH /profile` with a new `fide_id`                                                   | 1 h    | 10       | —                   |
| `profileSave`          | `PATCH /profile`                                                                        | 10 min | 30       | —                   |
| `organizationSave`     | `PATCH /organizations/:orgId`                                                           | 10 min | 30       | —                   |
| `okuDocument`          | `POST /profile/oku`                                                                     | 1 day  | 5        | —                   |
| `profileClaim`         | `POST /me/profile-claims`                                                               | 1 day  | 5        | 20                  |
| `organizerApplication` | `POST /organizations/applications`                                                      | 1 day  | 5        | 10                  |
| `feedback`             | `POST /feedback`                                                                        | 1 h    | 5        | 10 (3 signed out)   |

- **Exempt:** `/api/v1/webhooks/*` (CHIP) and `/api/v1/cron/*` (`CRON_SECRET`).
- **Redis down:** requests go through and the failure is logged to Sentry, except `signup` and `feedback`, which fail closed with a 500.
- **Client IP** comes only from `cf-connecting-ip` (`src/lib/http/request-ip.ts`), which Cloudflare sets on every request to the Worker and overwrites if the client sent it (ADR 0035). `x-forwarded-for` is ignored outside development. Without the header, per-IP buckets are skipped, never shared.
- **No signed-out baseline:** server components fetch the app's own API from the server's address (e.g. the home page's tournament list), so an IP-keyed baseline would throttle every visitor together.
- The per-email auth counters (login lockout, verify-code attempts, resend cooldown) use the same primitive, in `src/services/rate-limit/auth.ts`, but answer with their own UX rather than this 429.

---

## 6. CORS and origin policy

Every `/api` route authenticates with the Supabase session cookies, which the browser attaches wherever the calling page came from. The proxy (`src/proxy.ts`, policy in `src/lib/http/origin-policy.ts`, #614) runs this check before any session work:

| Request                             | From an allowed origin                                                               | From any other origin                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `POST` / `PUT` / `PATCH` / `DELETE` | Goes to the route                                                                    | `403 FORBIDDEN_ORIGIN`                                 |
| `OPTIONS` preflight                 | `204` with the exact origin, credentials, methods and `Content-Type`; 10 min cache   | `403`, no CORS headers                                 |
| `GET` / `HEAD`                      | Goes to the route; on another host, gets `Access-Control-Allow-Origin` + credentials | Goes to the route; the browser can't read the response |

**Allowed origins:**

- **The origin serving the request**: scheme, host and port, as `resolveRequestOrigin` reads them (`x-forwarded-host`, else `host`; `x-forwarded-proto`, else `http` for loopback and `https` otherwise). This is plain same-origin traffic, and it is what makes deploy previews, branch deploys and a dev server on any port work. `http://` on our own hostname is a different origin and is refused, so a page injected over plain HTTP can't pass as us.
- **`NEXT_PUBLIC_SITE_URL`** and its **admin subdomain**: `www.mychesstour.com` → `admin.mychesstour.com`, `staging.mychesstour.com` → `admin.staging.mychesstour.com`.

Deploy previews are not trusted to call _another_ deployment's API. The repo is public and previews build pull-request code.

**How the origin is read:** `Origin`, else the origin of `Referer`. `Origin: null` (sandboxed frames, some cross-site redirects) and an unparseable `Referer` are refused. A write with neither header isn't from a browser, so there is no session for a page to ride, and it goes through to the route's own auth.

`Access-Control-Allow-Origin` is never `*`. Every API response carries `Vary: Origin`.

**Exempt:** `/api/v1/webhooks/*` (CHIP RSA signature) and `/api/v1/cron/*` (`CRON_SECRET`). Servers call them, with no browser origin. Pages are not covered here either: server actions get Next's own origin check.

**How this fits with `SameSite`:** the Supabase auth cookies use the `@supabase/ssr` default, `SameSite=Lax` (the app never overrides it; the session-only marker and signup cookies are `Lax` too). Lax already keeps the cookies off cross-_site_ subrequests, including a form POST from another registrable domain, so most cross-site writes would arrive signed out. The origin check covers what Lax doesn't:

- **Same-site, cross-origin** pages: another subdomain of `mychesstour.com` counts as the same site, so Lax sends the cookies.
- **Top-level `GET` navigations**, which Lax allows. The API must not change state on `GET`; that is a convention the routes follow, not something this check enforces.
- Browsers with older or no `SameSite` support.

The two layers are independent; neither is relied on alone.
