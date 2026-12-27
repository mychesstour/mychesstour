# 0033. Locale-prefixed routing with next-intl

- Status: Accepted
- Date: 2026-12-08
- Issue: #892 (part of #452)
- Update (2026-12-15): since #943 the token scrubber lives in
  `src/lib/http/scrub-url.ts`, shared by PostHog and Sentry.
- Update (2026-12-27): the English and BM legal texts now have equal legal
  effect. The English version used to prevail.

## Context

Malaysia's PDPA expects personal-data notices in Bahasa Malaysia as well as English, and many of the players and organisers we want would rather read the site in Bahasa Malaysia. Until now every page was English-only, with copy written inline and `<html lang="en">` hard-coded.

We considered four ways for a URL to carry the language:

- **`/en/...` and `/ms/...` for every page.**
- **English unprefixed, with only Bahasa Malaysia under `/ms/...`.**
- **A `?lang=ms` query parameter.** Layouts can't read query parameters, so `<html lang>` would be wrong. Every link and redirect would also have to carry the parameter.
- **One URL, with the language taken from a cookie.** Bahasa Malaysia pages couldn't be found in search engines or shared as links.

Pages already render per request, because the root layout reads the session. So prefixing costs nothing at render time.

## Decision

- **Every page carries its language:** `/en/...` or `/ms/...` (`localePrefix: "always"` in `src/i18n/routing.ts`). All pages live under `src/app/[locale]/`.
  - That layout is a root layout. It renders `<html lang={locale}>`, sends unknown locales to the not-found page, and wraps the app in `NextIntlClientProvider`.
  - `[locale]/[...rest]` sends unknown paths to the localized not-found page.
- **Some paths are never prefixed:** `/api/*`, `/robots.txt` and the admin console. `isUnlocalizedPath()` in `src/i18n/paths.ts` decides which.
  - **Admin is English only.** `/admin/*` keeps its own root layout (`src/app/admin/layout.tsx`). Moving between the admin console and the site is a full page load.
- **The library is `next-intl`.** vinext finds the request config at `src/i18n/request.ts` by itself, so `next.config.ts` has no `createNextIntlPlugin`.
  - **`request.ts` must not import `next-intl/server` at runtime.** It uses type-only imports and exports the config function directly instead of wrapping it in `getRequestConfig`, which only returns its argument. `next-intl/server` imports `next-intl/config`, which is `request.ts`. Under vinext's module runner that cycle leaves `getRequestConfig` undefined, and every request fails with a 500.
- **`src/proxy.ts` picks the language.** For page requests it runs next-intl's middleware. A bare path is redirected to the saved language (the `NEXT_LOCALE` cookie), then the browser's `Accept-Language`, then English. A prefixed page refreshes the cookie and returns hreflang `Link` headers.
  - The proxy's own redirects work on the path with the locale stripped and keep the locale.
  - `redirectTo` is stored without a locale.
- **Links and redirects:**
  - **Client navigation:** `Link`, `useRouter` and `usePathname` come from `@/i18n/navigation`. ESLint rejects `next/link` and `next/navigation`'s `useRouter`/`usePathname` outside admin, `src/i18n` and tests. This `Link` and router leave unprefixed paths (`/admin/...`) unprefixed.
  - **Server redirects:** `redirect(await localePath(path))` from `@/i18n/server`.
  - **Absolute links** (emails, invitations, CHIP returns): `pageUrl(path, locale)` from `@/i18n/urls`. A route handler reads the caller's language with `requestLocale(request)`.
- **Old URLs get no special handling.** Nothing had been released when this was decided, so there are no compatibility redirects. Every URL the app builds already includes a locale.
- **The English and BM legal texts have equal legal effect**. The legal pages say so in both languages.

## Consequences

- Anything that matches paths must allow for the prefix. One example is the PostHog token scrubber (`src/services/posthog/scrub.ts`), which would otherwise send invitation tokens under `/en/invitations/...` to PostHog.
- Code outside the `[locale]` tree, or with no request locale, has to choose a language for its links explicitly. Emails use English until the recipient's language is stored (#899).
- **Tests:** the global test doubles in `src/test/setup.ts` translate with the English messages and pass `@/i18n/navigation` through to `next/link`/`next/navigation`, so existing assertions on English text and plain paths keep working. Tests for BM wording use the translators in `src/test/intl.ts`.
- **Keys:** a new message key goes into `en.json` and `ms.json` together. `src/i18n/__tests__/messages.test.ts` fails when the key sets or placeholders differ.
