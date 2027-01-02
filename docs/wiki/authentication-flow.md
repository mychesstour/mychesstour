# MY Chess Tour — Authentication Flow

> Onboarding guide for developers (and AI agents) working on auth-touching code.
> Covers how sessions are maintained, token lifetimes, refresh, and the
> `getAuthClaims()` vs `getUser()` decision. Read this **before** adding any
> code that reads the signed-in user.

## Table of Contents

1. [TL;DR / Golden Rules](#1-tldr--golden-rules)
2. [Provider & Clients](#2-provider--clients)
3. [How a session is maintained](#3-how-a-session-is-maintained)
4. [Tokens: access + refresh, TTL, renewal](#4-tokens-access--refresh-ttl-renewal)
5. [getAuthClaims() vs getUser()](#5-getauthclaims-vs-getuser)
6. [Where getUser() is still used, and why](#6-where-getuser-is-still-used-and-why)
7. [Authorization (RLS + permission helpers)](#7-authorization-rls--permission-helpers)
8. [Middleware route protection](#8-middleware-route-protection)
9. [Client-side auth state](#9-client-side-auth-state)
10. [Login & "Keep me signed in"](#10-login--keep-me-signed-in)
11. [Cheat sheet for new code](#11-cheat-sheet-for-new-code)

---

## 1. TL;DR / Golden Rules

- **Server code: use `getAuthClaims()`** from `@/services/supabase/permission`.
  It validates the JWT locally (no auth-server round trip) and is deduped per
  request. Returns `{ id, authUserId, email, userMetadata, role }` or `null`,
  where `id` is the `public.users.id`, which is also the Supabase Auth id
  (#1000; see §5).
- **Do NOT use `supabase.auth.getUser()` in new server code** unless you have a
  specific reason to catch *mid-session revocation* immediately (see §6). It
  costs a network round trip to the Supabase Auth server on every call.
- **Client components can't use `getAuthClaims()`** (it's server-only). They use
  the browser Supabase client / the `AuthProvider` store.
- **Never** use the admin client (`supabaseAdmin`) to *authenticate* a user — it
  bypasses all RLS and has no session. It's for trusted server-side data access.
- The middleware (`src/proxy.ts`) already verified the JWT for every matched
  page and `/api` route before your handler runs. A second `getUser()` is
  usually redundant.

---

## 2. Provider & Clients

**Provider:** Supabase Auth, cookie-based sessions via `@supabase/ssr`.
JWTs are signed with **asymmetric keys**, which is what makes local
verification (`getClaims()`) possible.

There are **four** Supabase clients — pick the right one:

| Client | File | Auth context | Use for |
| --- | --- | --- | --- |
| **Browser** | `src/services/supabase/client.ts` | Live browser session | Client components, `onAuthStateChange` |
| **Server** | `src/services/supabase/server.ts` | Reads/writes `sb-*` cookies | Server components, route handlers, server actions — RLS-scoped queries & `getClaims()` |
| **Anon** | `src/services/supabase/anon.ts` | **None** (publishable key, reads what a visitor may) | Public pages and routes, including inside `unstable_cache`, where cookies can't be read |
| **Admin** | `src/services/supabase/admin.ts` | **None** (service-role key, **bypasses RLS**) | Writes, and the few reads [ADR 0039](../adr/0039-user-scoped-reads-go-through-the-session-client.md) lists (platform admin, cron, webhooks, token links). **Never** for auth. |

Relevant env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLIC_KEY`
(publishable/anon key), `SUPABASE_SECRET_KEY` (service-role — secret, server-only).

---

## 3. How a session is maintained

The session lives in **`sb-*` cookies** (set by `@supabase/ssr`), not in
`localStorage`. They aren't `httpOnly`: the browser client reads and refreshes them
too. They hold the **access token** (a JWT) and the **refresh token**.

```
                                                   ┌─────────────────────┐
  Browser request  ──cookies──▶  Middleware        │ Supabase Auth server│
  (any matched route)            (src/proxy.ts)     └─────────────────────┘
                                      │                       ▲
                  getClaims():        │   (only on refresh / token expiry)
                  local WebCrypto  ───┤                       │
                  verify vs JWKS      │ ──── refresh token ───┘
                                      │      → new access token
                                      ▼
                          rewrites sb-* cookies (setAll)
                                      │
                                      ▼
            Page / route handler runs ──▶ getAuthClaims() (re-verifies locally,
                                          deduped per request)
```

Key point: **the middleware is what keeps the session fresh.** On every matched
request it calls `supabase.auth.getClaims()`, which (a) verifies the current
access token locally and (b) refreshes it via `getSession()` under the hood when
expired, writing the new cookies back through the `setAll` cookie adapter. This
call is load-bearing: without it nothing refreshes the session, so don't remove
it even where its result looks unused.

The matcher (`config.matcher` in `src/proxy.ts`) covers essentially everything
except static assets, so both pages and `/api/*` are refreshed.

---

## 4. Tokens: access + refresh, TTL, renewal

**Access token (JWT)**
- Short-lived. **TTL is a Supabase project setting** (Dashboard → Auth → Sessions
  / "Access token expiry"), **default 1 hour (3600s)**. It is *not* hardcoded in
  this repo; the codebase assumes the ~1h default.
- Carries the identity claims: `sub` (user id), `email`, `role`,
  `user_metadata`, `amr` (auth-method references), `exp`, etc.
- Verified **locally** via WebCrypto against the project's JWKS — no network call.

**Refresh token**
- Long-lived, single-use, rotated on each use. Stored alongside the access token
  in the `sb-*` cookies.
- Used to mint a new access token when the old one is expired/near expiry.

**Renewal (who refreshes, when)**
- **Server:** the middleware's `getClaims()` call refreshes when needed and
  rewrites the cookies. This is the primary refresh path for SSR.
- **Client:** the browser Supabase client auto-refreshes in the background and
  emits `onAuthStateChange` (`TOKEN_REFRESHED`), which the `AuthProvider`
  listens to (see §9).
- A refresh fails (and the session ends) if the refresh token is revoked/expired
  — e.g. logout-everywhere, password change, or ban.

**Revocation window:** because the access token is verified locally, a
revocation (ban / global sign-out / password change) is **not** detected until
the current access token expires (≤ TTL, ~1h) and the next refresh fails. This
bounded window is acceptable everywhere except the payment path (see §6).

---

## 5. getAuthClaims() vs getUser()

Both live on the Supabase auth API; the difference is **local verification vs a
round trip to the Auth server**.

| | `getAuthClaims()` (wraps `getClaims()`) | `supabase.auth.getUser()` |
| --- | --- | --- |
| Validation | **Local** WebCrypto vs JWKS | **Network** `GET /auth/v1/user` |
| Latency | ~0 (no round trip) | One auth-server round trip per call |
| Detects revocation mid-session | No — only at token expiry (≤ TTL) | **Yes, immediately** |
| Per-request dedupe | Yes (React `cache()`) | No |
| Returns | `{ id, authUserId, email, userMetadata, role }` \| `null` | full Supabase `User` \| `null` |
| Availability | **Server only** | Server or browser client |

`getAuthClaims()` is defined in `src/services/supabase/permission.ts`:

```ts
// src/services/supabase/permission.ts
export const getAuthClaims = cache(resolveAuthClaims); // per-request memoized

async function resolveAuthClaims(): Promise<AuthIdentity | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims(); // local JWT verification
  const claims = data?.claims;
  if (!claims) return null;
  const appUserId = await lookupAppUserId(claims.sub); // the users row exists
  if (!appUserId) return null;                         // fail closed
  return {
    id: appUserId,                                     // public.users.id
    authUserId: claims.sub,                            // Supabase Auth id
    email: claims.email ?? "",
    userMetadata: (claims.user_metadata ?? {}),
    role: claims.role,
  };
}
```

Related helpers in the same file:
- `getNavUser()` — `getAuthClaims()` **plus** the avatar from the `users` table
  (avatar is intentionally *not* in the JWT). Used by the root layout/navbar.

**Standard server pattern:**

```ts
import { getAuthClaims } from "@/services/supabase/permission";

const claims = await getAuthClaims();
if (!claims) {
  // page:  redirect("/auth/login")
  // route: return 401 UNAUTHORIZED
}
// use claims.id  (claims.email / claims.role as needed)
```

> Gotcha: `claims.id` is the caller's **account**, never their player. Since
> #1000 `users.id` is the Supabase Auth id, so `getAuthClaims()` only checks
> through `lookupAppUserId` (`src/services/supabase/identity.ts`) that the
> `users` row exists. Use `claims.id` for anything that names an account (payer,
> guardian, member, `*_by`). Anything about the person who plays (registrations,
> consents, OKU, bank details, prizes) takes the caller's player id from
> `getAppPlayerId()` (`src/services/supabase/permission.ts`). Don't read
> `claims.sub` yourself.

---

## 6. Where getUser() is still used, and why

`getUser()` is retained in exactly **three** places. Everything else was migrated
to `getAuthClaims()`.

| File | Reason it keeps `getUser()` |
| --- | --- |
| `src/app/api/v1/tournaments/[slug]/checkout/route.ts` | **Payment initiation.** Needs an immediate server-side **revocation check** right before taking money — the ~1h local-verification window is unacceptable here. Worth the round trip. |
| `src/app/[locale]/settings/_components/ProfileClient.tsx` | **Client component.** `getAuthClaims()` is server-only; this needs the live browser session. |
| `src/app/[locale]/organizations/apply/_components/ApplyForm.tsx` | **Client component.** Uploads KYB documents browser→storage before the POST, and needs the live session to confirm it is still signed in. |

If you're adding a money-movement or account-takeover-sensitive server action,
consider `getUser()` for the immediate revocation guarantee. Otherwise default to
`getAuthClaims()`.

---

## 7. Authorization (RLS + permission helpers)

Authentication answers "who are you"; authorization is separate and lives mostly
in Postgres RLS + RPCs, surfaced through helpers in `permission.ts`:

- `hasOrgPermission(orgId, permissionKey)` → RPC `has_org_permission`
- `hasGlobalPermission(permissionKey)` → RPC `has_global_permission`
- `requireOrgPermission(...)` / `requireGlobalPermission(...)` — throw if missing

They check the **signed-in user** (the RPCs take no user id and check
`(SELECT auth.uid())`, #952), so they run on the server client, never `supabaseAdmin`:

```ts
const claims = await getAuthClaims();
if (!claims) return unauthorized();
const canReadPayouts = await hasGlobalPermission("platform.payout.read");
```

Reads use the **server** client, or the **anon** client on public pages, so RLS
decides what they return. `supabaseAdmin` reads only what
[ADR 0039](../adr/0039-user-scoped-reads-go-through-the-session-client.md) lists,
**after** the permission check has passed.

---

## 8. Middleware route protection

`src/proxy.ts` gates routes after resolving the session:

- **Protected prefixes:** `/admin`, `/my`, `/organizations/` (trailing slash —
  the bare `/organizations` landing is public), `/settings`. Unauthenticated →
  redirect to `/auth/login?redirectTo=…`.
- **Guest-only:** `/auth/login`, `/auth/signup`, `/auth/logout` — authenticated
  users are bounced to `/`. `/auth/forgot-password` is open to them too, for someone
  who can't give their current password in Settings (#1319).
- **18 or over:** signup asks for a date of birth, says accounts are for 18 and over and that under-18s take part through a parent or guardian's account, and refuses an under-18 date. `POST /api/v1/auth/signup/create-account` answers a missing or invalid date (not a real date, in the future, or more than 120 years ago) with 400 `VALIDATION_ERROR` and an under-18 one with 422 `UNDER_18`, the code #711 uses at the profile route and checkout. Under 18 means `date_of_birth > today − 18 years`, today being the UTC date the database's `current_date` gives (`isUnderAdultAge`, `src/lib/auth/adult-age.ts`). The route puts `date_of_birth` in the auth metadata, and `handle_new_user` writes it to `player_details.date_of_birth` in the statement that creates the `users` and `players` rows, refusing a missing date (`DATE_OF_BIRTH_REQUIRED`) and an under-18 date itself as a backstop (#710, #1083). The profile treats it as set-once and never clears it, so a typo means contacting support.
- **Signup step gating:** a `SIGNUP_STEP_COOKIE` (`verify`) prevents reaching the verify step by URL before an account exists; it's cleared once verified.
- **One account per mailbox:** signup refuses an address whose mailbox already has an account, live or deactivated, so `test+123@gmail.com` or `t.e.s.t@googlemail.com` gets `EMAIL_EXISTS` when `test@gmail.com` is registered. The route asks `email_registered()`, and the unique `users.email_canonical` index is the backstop ([ADR 0027](../adr/0027-one-account-per-mailbox.md)).
- **Signing in cancels a pending deletion:** deleting an account sets `users.deleted_at` and deactivates it; the purge deletes it 30 days later (#1050). A sign-in before then moves `auth.users.last_sign_in_at`, and the `on_auth_user_signed_in` trigger clears `deleted_at`, so the account is live again (#1051). Starting the deletion deletes the user's `auth.sessions`, and a token refresh never moves `last_sign_in_at`, so only a real sign-in brings the account back. Guardianships revoked when the deletion started stay revoked.
- **Password reset:** `/auth/update-password` requires a *recovery* session —
  checked via the JWT's `amr` containing an `otp` method.
- **Signup return path:** a page that sends someone to signup (the organization
  invitation page) can leave a same-site path in sessionStorage
  (`rememberSignupReturnTo`); the verify step follows it once instead of
  `/`. Login's detour through the verify step carries `redirectTo`
  the same way.

> Middleware runs on the **Node** runtime here (Next 16 `src/proxy.ts`), not edge.

---

## 9. Client-side auth state

`src/components/AuthProvider.tsx` (mounted in the root layout) owns app-wide auth
state in a Zustand store:

1. **Seed from server:** the layout resolves the user via `getNavUser()` and
   passes it down; `toAuthUser()` (`src/lib/auth/auth-user.ts`) normalizes either a
   JWT-claims shape (`sub`) or a session-user shape (`id`) into the store. No
   client round trip needed for first paint.
2. **Stay live:** a single `supabase.auth.onAuthStateChange` subscription updates
   the store on sign-in/out and token refresh — including changes made in other
   tabs.
3. **Avatar** is not in the JWT; it's seeded by the server and kept in sync via a
   cross-tab broadcast, never derived from auth events.

---

## 10. Login & "Keep me signed in"

`src/app/[locale]/auth/login/_actions/login.ts`:

- Validates input, then rate-limits with Redis: **5 attempts**, **15-minute
  lockout** per email (`src/services/rate-limit/auth.ts`).
- Calls `supabase.auth.signInWithPassword({ email, password })`.
- Blocks unverified accounts (`users.verified_at` unset; an accepted account claim
  counts as verified, #968): signs out locally, re-sends a
  verification code, and routes into the verify step.
- On success, redirects to a sanitized `redirectTo` (defaults to `/`, the tournament list).

**"Keep me signed in"** controls cookie persistence:
- Unchecked → `createClient({ sessionOnly: true })` writes the `sb-*` cookies
  **without** `maxAge`/`expires`, so they're **session cookies** (cleared when the
  browser closes). The marker `mct_session_only` (`SESSION_ONLY_COOKIE`), a session
  cookie itself, is set with them.
- Checked → persistent cookies; the marker is deleted.
- **A refresh keeps the choice**, wherever it happens (#1280). `@supabase/ssr` always
  saves a login for 400 days, so everything that saves one checks the marker
  (`isSessionOnly`) and removes the expiry (`stripPersistence`, both in
  `src/lib/auth/session-cookie.ts`): the middleware, `createClient()` on the server
  and `createClient()` in the browser, which refreshes in the background while a page
  is open. The marker isn't `httpOnly`, because the browser has to read it. It holds no
  secret.
- Logins without the checkbox (signing up, an email link) are persistent, unless the
  marker is still there from an earlier login in the same browser session.

**Changing the password in Settings** (#1319), `src/app/[locale]/settings/_actions/changePassword.ts`:
- The current password is checked first (`checkCurrentPassword`), by signing in with a
  client that has no cookies, and ending that session at once. So the check never touches
  this browser's session, and a "session only" login stays one.
- A wrong one counts towards the same 5 attempts and 15-minute lock as the login page.
- The change itself goes through the user's own session, which stays signed in. Every
  other session is ended, within the revocation window of §4.
- The user gets an email, with a link to the reset page in case it wasn't them.

---

## 11. Cheat sheet for new code

**Server component / route handler / server action — read the user:**
```ts
import { getAuthClaims } from "@/services/supabase/permission";

const claims = await getAuthClaims();
if (!claims) { /* redirect("/auth/login") OR 401 */ }
const userId = claims.id;
```

**Need an RLS-scoped query or an RPC?** Keep the server client:
```ts
import { createClient } from "@/services/supabase/server";
const supabase = await createClient();
await supabase.rpc("has_global_permission", { p_permission: "platform.payout.read" });
```

**Do / Don't**
- ✅ Default to `getAuthClaims()` server-side. ❌ Don't add `getUser()` "just to be safe".
- ✅ Use `claims.id`. ❌ Don't read `claims.sub` directly.
- ✅ Read through the server or anon client. ❌ Don't reach for `supabaseAdmin` because a policy is missing: add the policy.
- ✅ Use `supabaseAdmin` only *after* an explicit permission check. ❌ Never to authenticate.
- ✅ Reserve `getUser()` for payment / takeover-sensitive immediate-revocation needs.
- ✅ Trust that middleware already refreshed/verified the session for matched routes.

**Key files**
- `src/proxy.ts` — middleware: session refresh + route protection
- `src/services/supabase/permission.ts` — `getAuthClaims`, `getNavUser`, RBAC helpers
- `src/services/supabase/{server,client,anon,admin}.ts` — the four clients
- `src/lib/auth/session-cookie.ts` — "Keep me signed in" persistence
- `src/lib/auth/auth-user.ts` — claims/session → store identity
- `src/components/AuthProvider.tsx` — client auth state
- `src/app/[locale]/auth/login/_actions/login.ts` — login + rate limiting
