# Launch Plan — Open Issues by Phase

> Snapshot: 2026-12-31, morning (MYT), the 60 open issues on `mychesstour/mychesstour`.
> Previous snapshot: 2026-12-30, evening (65 open). Since then 10 issues from the plan have closed and
> 5 new ones are open.
> - **`v1.3.0-beta` is on staging.** It brings #1038, #1044, #1057, #1062, #1181, #1257 and #1260, with
>   migrations `518`, `521` and `524`. `v1.2.1-beta` (#1050 with #1041, #1248, #1261 and #1264) shipped
>   on 2026-12-30.
> - **The smoke test (#673) still has 8 of its 21 release gates left.** It now lists what the two
>   releases changed. See [Now](#now-finish-the-smoke-test).
> - **Three PRs are close to merging:** #1276 (#1247, migration `525`) and #1272 (#1051,
>   migration `522`) pass CI. #1274 (#1258, migration `523`) fails the database tests on dates that PR
>   #1278 has since fixed, so rebase it on `staging`.
> - **Refunds start hours late.** GitHub runs the 5-minute refund sweep about every 8 hours, so an
>   approved cancellation leaves players waiting. #1252–#1255, #1258 and #1259 fix this and the
>   separate refund per player. See [Refunds](#refunds).
> - **CHIP Send still doesn't work on staging.** The payout run failed again on 2026-12-30, as it has
>   every day since 2026-12-10. It blocks the payout gates of the smoke test. See #1054.
> - **[business-rules.md](docs/wiki/business-rules.md)** lists every rule in plain words. Rules marked
>   **Planned** there are decided but not built, and are among the open issues below.
> - Closed from the plan: #1038, #1039 (not planned), #1044, #1057, #1062, #1181, #1257, #1260, #1261 and #1264.
> - New: #1277, #1280, #1281 and #1283 in phase 2, and #1282 in phase 3.
> - Other open PRs: #987 (#632) and #770 (#753), both in conflict with `staging`, and three Dependabot
>   PRs (#534, #578, #811).
>
> **Refund policy:** a player is refunded only when the tournament is cancelled, when they turn down
> new dates, or when an entry was paid for twice. There are no refunds for withdrawing or for a venue
> change. For new dates, each paid player has 3 days (or until the new start, if sooner) to keep their
> place or take a full refund. No answer keeps the place.
> Grouping basis: issue milestones and labels, the launch blockers, and one rule. **Staging** public
> testing runs on CHIP sandbox, so no real money moves. **Production** takes real money. New issues
> without a milestone are in phase 3, unless they affect money, private data or who can enter.

| Phase | Open issues |
|---|---|
| [0. Server migration](#0-server-migration) | 0 (done) |
| [1. Staging pre-launch](#1-staging-pre-launch) | 3 |
| [2. Production pre-launch](#2-production-pre-launch) | 34 |
| [3. Production post-launch](#3-production-post-launch) | 23 |
| **Total** | **60** |

---

## 0. Server migration

The app ran on Netlify's free plan, whose functions only run in **us-east-2 (Ohio)**, while the
production database was in **Sydney** and staging's in **Singapore**. Staging and production now
run on **Cloudflare Workers**, and production Supabase is in **Singapore** (ap-southeast-1), the
same region as staging. Regions and providers are listed in
[docs/wiki/infrastructure.md](docs/wiki/infrastructure.md).

Nothing is left in this phase.

### Still to do by hand

- Set `CLOUDFLARE_EMAIL_API_TOKEN` on the production Worker, and check that the staging Worker's
  Previews Base has it. Staging itself sends: signup and registration emails arrived in the smoke
  test (#673). A helper invitation, which failed to send at v0.12.4 (#846), isn't ticked there
  yet. If it fails again, Sentry titles the event with Cloudflare's refusal since PR #1024.
- Finish #934 by hand. The build-hook secret, the Netlify sites and team, the `RESEND_*`
  secrets and the Resend account are deleted (ticked in PR #940). Left: check that the CHIP
  Collect and Send webhooks don't still point at `*.netlify.app` (part of #928), then drop the
  "#934" pointers in `docs/wiki/infrastructure.md`, `docs/wiki/account-deletion.md` and ADR 0031.
- Add each beta tester under Email Routing → Destination Addresses, so Cloudflare sends them a
  verification email. On Workers Free, Cloudflare Email Service only sends to verified addresses
  (others fail with `E_RECIPIENT_PLAN_RESTRICTED`), and an account holds at most 200. Move to
  Workers Paid before production launch, so mail reaches any address.
- Paste the four Supabase dashboard templates (`change-email-address`, `invite-user`,
  `magic-link`, `reauthentication`) into both Supabase projects again. #791 changed their footers.
  They're English only: #899 translated the templates the app sends, and these four have no
  `ms` copy.

### Shipped

- #243 (email sent through Cloudflare Email Service's REST API, PR #837, ADR 0031) and #791 (all
  templates reviewed, same PR). The `resend` package is gone.
- #299 closed as not planned. The app sends every auth email itself (`generateLink` and
  `createUser` with `email_confirm`), so Supabase's own mailer sends nothing in a normal flow.
  If it's ever needed, the Cloudflare SMTP settings are in
  [infrastructure.md](docs/wiki/infrastructure.md#email-sending).
- #835 (scheduled jobs run against staging until launch, PRs #838 and #839)
- #795 (build for Workers with vinext, PR #796) and #800 (switch staging and production from
  Netlify to Workers, on 2026-12-04)
- #797 (DNS zone moved from Netlify to Cloudflare, PR #802). Zoho MX and the email SPF/DKIM
  records came along.
- #798 (Sentry source maps from the Worker build, PR #809)
- #799 (Workers deployed from CI, PRs #810, #813 and #814). Pull requests against `staging` get
  Worker Previews. Each preview holds one of Workers Free's 100 Durable Object namespaces, so CI
  deletes it when the PR closes. Since PR #1016 staging deploys only when a release is published.
- #821 (production Worker deploys when a full release is published, PR #824)
- #822 (production serves the waitlist page until launch, PRs #823 and #825)
- #793 (production Supabase moved to Singapore)
- #794 (Redis keys namespaced by environment, PR #807)

---

## 1. Staging pre-launch

Needed before staging opens for public testing. Every feature planned for the beta is built and on
staging. What's left is getting CHIP Send to answer, and finishing the smoke test.

### Now: finish the smoke test

The reset is done: migrated, seeded, and the QA role applied. Next:

1. Check the account purge (#1050). It first runs on 1 January at 12 noon (MYT), and its route is on
   staging since `v1.2.1-beta`.
2. Get CHIP Send to answer (#1054). The payout, early payout and bank account gates wait for it.
3. Run **Refresh FIDE ratings** by hand. It hasn't run since `v1.1.2-beta`. Its last
   monthly runs, up to December, all failed. It also confirms unlisted FIDE IDs (#1193) and fills in the
   federations for the participant export (#1234). The next scheduled run is on 2 January, along with
   the MCF import.
4. Test again what `v1.2.1-beta` and `v1.3.0-beta` changed, listed in #673. The test organizations have
   to accept the Organizer Agreement again (version 2026-12-30), or their payouts are refused.
5. Work through the 8 gates left in #673. For the cancellation and new-dates gates, run **Cancellation
   refund sweep** by hand after each approval or refund choice, or the refund can take hours (#1253).

**Tournament requests**, the daily job from #1186, works: it succeeded on 29 and 30 December.

### Must

| # | Issue | Why it gates opening |
|---|---|---|
| #1054 | Send CHIP Send API calls through a static-IP proxy | The proxy runs on Fly.io (PRs #1179, #1184, #1185) and requests are signed with version 2 (#947), but the payout run still gets no balance. The proxy itself is up (checked on 2026-12-30), so the cause is the token, CHIP's allowlist or the CHIP keys. To find out which, run `chip_send GET /send/accounts` through the proxy with the sandbox key. An empty 403 means CHIP hasn't allowed `209.198.245.223` yet, an empty 401 means the proxy refused the token, and a 401 with a message means CHIP refused the key or signature ([answers](docs/wiki/chip-send-proxy.md#check-it)). Then test a bank account registration, a balance top-up and a payout from the deployed Worker. The production half is in [phase 2](#go-live-operations). |
| #673 | Smoke test staging before opening the first beta release | **13 of 21 gates passed.** None since the last snapshot. **Left:** cancellation, new dates, organizer onboarding, the Organizer Agreement, create and publish, payout, early payout and winners. Of the rest of the checklist, 4 of 51 items are done, all for visitors. Most environment checks haven't been started. |

### Should, since testers will hit it in the first session

| # | Issue | Why |
|---|---|---|
| #753 | [User report] User has to click `Edit Profile` twice to update their info | PR #770 is from before the i18n move and the new schema, and conflicts. A fresh branch on the `[locale]` routes is probably quicker than a rebase. |

Known issues to fix first or name in the release notes: #753, #847, #917, #1026, #1253 (refunds can take
hours), #1277 (no minimum age for a tournament) and #1280 ("Keep me signed in").

The waitlist was invited to the limited beta on `v0.14.0-beta` (#290). The reset deleted every
account, so tell those testers to sign up again.

### Shipped

From the first plan: #615 (open app, keep waitlist rows), #616 (bug reports), #617 (footer), #618
(support email), #619 (/my bucketing), #613 (rate limits), #614 (origin policy), #38 (staging email
sender), #468 (QA database access), #451 (sensitive-data consent), #621 (release version), #622
(changelog). Then #114 (layout fixes), #691 (decline email) and #694 (name mismatches on the
organizer dashboard).
Then #696 (database reset and flattened migrations, PR #749), #513 (array-shaped checkout
response), #703 (back button to the admin dashboard) and #706–#715 (guardian and helper
sub-issues). Then #779 (same-name dependents in the picker, PR #786) and #758 (sidebar on the
Settings pages, PR #787).
Then #722 (screen readers, PR #808), #773 (Dependents in the dashboard sidebar, PR #805), #704
(one bank-account review per organizer, PR #728) and #716 (dependents' emails to their guardian,
PR #738).
Then #705 with #717 (consent for a dependent, PR #739), #718 (dependents' prizes, PR #746), #719
(inviting a helper, PR #733), #720 (account claiming, PR #741) and #721 (turning 18, PR #748).
#828 (payment links redirecting to `*.workers.dev`) was fixed by setting `NEXT_PUBLIC_SITE_URL`
in the GitHub environments, with no code change.
Then #830 (guardians upload OKU cards for dependents, PR #840), #834 (a player who acts for
others can't appoint a helper, PR #841), #829 (the participant named on the CHIP receipt, PR
#842) and #653 (non-content pages and non-production deploys kept out of search, PR #844). PR
#848 then changed the receipt line to `<tournament> · Player: <name> · <tier> entry`. CHIP adds
`@ <price>` after it, so the price now reads as that tier's.
Then #506 (one payment for several players, PR #860, ADR 0032) and #846 (the Resend button
renamed to "Send again", PR #859). #778 and #785 closed as not planned, because the #506 checkout
replaced the dropdown they were about.
Then, all in `v0.13.1-alpha`: #862 (same-name dependents told apart at
checkout, PR #864), #777 (loading skeleton after clicking Register, PR #868) and #867 (one active
helper per player, PR #869).
Then #290 (waitlist invited to the beta on staging, by hand through Zoho Mail Merge).
Then, in `v0.18.1-beta`: #936 (light theme kept across a language switch, PR
#939) and #934 (Netlify and Resend leftovers removed, PR #940). The client IP now comes from
`cf-connecting-ip` only (ADR 0035), so per-IP rate limits work on the Workers again, and Sentry's
`flush-after-response.ts` stays.
Then, in `v0.18.2`–`v0.18.4`, the three #861 review rounds (see [database schema](#database-schema-from-861-and-1072)).
Then, in `v0.18.5-beta`, Sentry Session Replay (#943), Tracing (#944) and Application Metrics (#945).
Then, in `v0.18.6-beta`: #757 (PostHog relay, PR #1023), #946 (console-error titles, PR #1024), #647
(Search Console runbook, PR #1022) and #929 (release notes in Malay, PR #1025).
Then, in `v0.18.7-beta`: #947 (CHIP Send checksum version 2, PR #986) and #1071 (the deprecated
`duitnow_qr` code removed, PR #1178).
Then, in `v1.0.0-beta`: the revised schema (#1072, PR #1187), which also closes #901 (a player can
win only one prize per tournament). PR #941 is superseded.
Then, in `v1.0.1-beta`: #966 (user-scoped reads go through the session client, PR #1189, ADR 0039).
Then, in `v1.0.2-beta`: the signup fix (PR #1190), #1007 (MCF ratings, PR #1194, ADR 0040), #1192 (an
MCF ID that isn't listed yet, PR #1195, ADR 0041) and English and Malay legal texts with equal effect
(PR #1197).
Then, in `v1.1.0-beta`: #1037 (identity documents, PR #1200, ADR 0042), #1199 (a complete profile
before registering, PR #1201), #1186 (registration paused while a cancellation waits, PR #1207),
#1174 (one organization per registration number, PR #1206), #1053 (OKU review tied to the card the
admin saw, PR #1205), #1070 (time control delay, PR #1204), #1191 (password checklist, PR #1202) and
#1198 (flags on Windows, PR #1203).
Then, in `v1.1.1-beta`: #1210, #1212, #1214, #1215, #1216 and #1218 (PRs #1217 and #1219–#1223),
all found while testing.
Then, in `v1.1.2-beta`: #1193 (a FIDE ID that isn't listed yet, PR #1208), #1213 (jump to the first form
error, PR #1224) and #1225 (schedule items can't overlap, PR #1226).
Then, in `v1.2.0-beta`: #1228 (one confirmation email per checkout, PR #1240), #1232 (one fee form and
one details form for several players, PR #1242), #1234 (participant export for Swiss-Manager, PR #1241),
#1180 (OKU status private, and OKU prizes, PR #1243), #1063 (admins can change an organization's plan, PR
#1244), #1233 (guardians see the starting rank, PR #1237), #1229 (MCF columns only where they apply, PR
#1239), #1227 (schedule titles first, PR #1238), #1230 (no What's new dialog on the 404 page, PR #1236)
and #1055 (at most 10 application documents, PR #1235).
Then, in `v1.2.1-beta`: #1050 with #1041 (accounts deleted after 30 days, PR #1246), #1248 (order of the
venue fields, PR #1249), #1261 (footer, PR #1262) and #1264 (format and schedule step, PR #1265).
Then, in `v1.3.0-beta`: #1038 (claiming an old profile, PR #1245), #1257 (MCF ID optional, PR #1271),
#1260 (MCT ID, PR #1275), #1181 (participant export closes on the 3rd day, PR #1273), #1044 (country
names in the page's language, PR #1270), #1057 (document guidance, PR #1268) and #1062 (pricing plan in
the approval email, PR #1269).

---

## 2. Production pre-launch

Needed before real money and real users. Staging testing covers some of these along the way.

### Decide first

- **How production migrates (#632).** `release-deploy.yml` already migrates production and then
  deploys it when a full release is published, the same way staging works since PR #1016. PR #987
  would change production to migrate on a push to `master`, which staging no longer does.
  Suggestion: close #987 and keep #632 for the by-hand setup.
- **How `staging` gets into `master`.** The two branches share no history, and `master` accepts only
  squash merges, while `docs/wiki/releases.md` says to use a merge commit. Production deploys from
  release tags, so this doesn't block the launch, but the docs and the rule have to agree (#790).
- **When the launch promotion ends (#1058).** At least 90 days after launch.
- **Questions for a lawyer and an accountant:** see [compliance](#compliance).

### Go-live operations

| # | Issue | Notes |
|---|---|---|
| #632 | Automate db migrations for production | See above. Left by hand: the first push, then `GRANT INSERT ON public.waitlist TO anon, authenticated` straight after it, because `010_privileges.sql` revokes what `master`'s form needs ([steps](docs/wiki/database-migrations.md#first-push-once)). Then add `PRODUCTION_DATABASE_URL` to the `production` environment, and let that environment admit `v*` tags as well as `master`. On 2026-12-30 neither was done: the environment has no secrets and admits only `master`. |
| #790 | Update the site metadata at launch | The old tagline is already gone. At launch, remove the "Coming Soon" text with the waitlist page (#822), decide on the site description, and check the link preview on the production domain. |
| #928 | Review and update CHIP Collect and Send webhooks for staging and production | Dashboard and secrets work. Collect needs the purchase, refund and chargeback events. Send needs `bank_account_status`, `send_instruction_status` and `budget_allocation_status`. Check each public key against its Worker secret, remove stale Netlify or preview hosts, and send a test delivery. A bad signature on the Send route returns 200 and is only logged. |
| #1054 | CHIP Send proxy, production half *(counted in phase 1)* | Get `209.198.245.223` on CHIP's production allowlist, set production's `CHIP_SEND_PROXY_TOKEN`, and add a second machine at launch. |
| #123 | Switch CHIP from sandbox to production | Blocked by the CHIP Send review (#383). |
| #1058 | Pricing plans: 7% standard, 5% for sports bodies and the launch promotion | The plans are built. At launch, an admin schedules two changes to the standard plan at `/admin/commission`: 5% now, then back to 7% on the promotion's end date. Nothing sets this up automatically. #1068 has to ship before real money. #1062 and #1063 have shipped. #1067 and #1069 are in phase 3. |
| #127 | Create the admin account | |
| #572 | Set up uptime monitoring for production | Check the site and the CHIP Send proxy (`https://mychesstour.fly.dev/healthz`, expecting 204). While the proxy is down, no payout goes out. Send alerts to the same place as Sentry's. |
| #129 | Smoke test the full flow with a real (small) payment | Final gate after #123. |
| #128 | Onboard 1–2 organizers: help them list their first real tournament | |

### Still to do by hand

- **`IDENTITY_HASH_KEY` (#1037):** give the production Worker its own value, and keep a copy somewhere
  safe **before the first player signs up**. It can never change: a new key means asking every player
  for their document again.
- **Scheduled jobs (#835):** at launch, point `cron-call.yml` at production, and the refund sweep's new
  scheduler too if #1253 is done. It needs an environment of
  its own that admits `staging` and holds production's `CRON_SECRET` and `NEXT_PUBLIC_SITE_URL`.
- **MCF ratings (#1007):** once the jobs call production, run **Import MCF ratings** by hand. Until
  then its list is empty, and every MCF ID is saved as unconfirmed.
- **Organizer page promises:** `/organizations` advertises registration trends (#1209), and
  announcements and schedule updates to players (#1211, #1173). None are built. Take out what isn't
  ready by launch.
- **Search Console (#647):** add a **Domain** property for `mychesstour.com` with the shared ops
  Google account, add its `google-site-verification` TXT record in Cloudflare DNS, verify, and
  list the record in `infrastructure.md`. At launch, submit `https://www.mychesstour.com/sitemap.xml`.
- **Sentry source maps (#946 item 4):** on 2026-12-15 frames were still minified. Look up debug ID
  `8ccac72b-a14f-441f-a66a-968729a352d6` under **Settings → Projects → my-chess-tour → Source
  Maps → Artifact Bundles** to see which release uploaded it. A local `build:vinext` with the real
  `.env.staging` token is a likely cause.
- **Leaked password protection (#952):** turn it on in Supabase Auth on both projects. It needs the
  Pro plan.
- **Database backups:** business-rules.md says there are none yet. Have them before real money moves.
  There's no issue for this.
- **Production Redis region:** still unconfirmed, and the Privacy Policy has to name it (#917).

### Accounts and personal data

The rules were decided in the #861 review and on 2026-12-26. The database part of several is already
in place. They're listed roughly in build order; the notes say which ones need another first.
#1037 (identity documents) shipped in `v1.1.0-beta`, before any real player signed up, and #1180 (OKU
status private) in `v1.2.0-beta`. Age stays public on purpose. #1050 shipped in `v1.2.1-beta`, with #1041
("Deleted player" for a deleted winner): the job runs on the 1st and the 15th, so an account goes 30 to 47 days
after the request. One that has paid is closed instead, and its payment records are kept.
#1038 (claiming an old profile) and #1181 shipped in `v1.3.0-beta`. #1181 closes only the export on the
3rd day; the organizer keeps the list.
#1039 (purging removed dependents after 30 days) is closed as not planned: their profiles are kept so they
can be claimed. The Privacy Policy has to say so (#917).

| # | Issue | Notes |
|---|---|---|
| #1051 | Cancel a pending account deletion by signing in within 30 days | Built in PR #1272, passing CI. It signs the user out everywhere when the deletion starts. Telling them that signing in cancelled it is left to #1052. |
| #1052 | Email the user when account deletion starts, is cancelled, and completes | After #1051 (PR #1272). |
| #1263 | Alert admins to new profile claims, and show players that their request was sent | Do this next: #1038 is on staging. The claim page tells players to contact support after 7 days without an answer, but nobody is told a claim is waiting. Also closes a leak: a signed-in user can read their own claim rows through the API, which shows whether a profile matched. |
| #1172 | Purge ended invitations after 30 days | Settle what happens to the address in the audit log first. |
| #1231 | Link players in the starting rank to their public profile, at `/players/[playerId]` | No longer blocked: #1180 has shipped. |

### Database schema (from #861 and #1072)

Done. #861 was reviewed in three rounds on 2026-12-13 and 2026-12-14 (`v0.18.2`–`v0.18.4`). The
schema was then written again from the result, one table per PR (#1122–#1170), and shipped on 2026-12-27 in
`v1.0.0-beta` (PR #1187). The rules every table follows are in
[database-migrations.md](docs/wiki/database-migrations.md#schema-rules), and the tables themselves in
[database-schema-revised.md](docs/wiki/database-schema-revised.md).

- **Round 1, tables:** #949, #951–#958, #960–#965 and #968. **Round 2, columns:** #988–#992.
  **Round 3, functions:** #1000–#1005 (ADR 0036).
- **Closed by #1187:** #901, #1006 (an entry paid for twice is refunded automatically), #1028–#1034,
  #1036, #1040, #1042, #1043, #1045, #1048, #1049, #1059–#1061 and #1064.
- **Dropped as not planned:** #1046, #1047, #1065 and #1066. The last two covered prizes paid through
  the platform.
- **Money:** every movement is now an entry in one `ledger`.
- **Permissions** are split per operation (ADR 0037).
- **Follow-ups:** #966, #1053 and #1055 have shipped. #959, #967 and #1056 are in phase 3.
- **New migrations** are numbered from `501`. Staging has them up to
  `524`, without `522` (PR #1272) and `523` (PR #1274). `525` is in PR #1276.

The migrations don't create the `waitlist` table, which exists only in production. Decide at launch
whether to email the list again (#290), then drop the table by hand.

### Marketing and branding

| # | Issue | Notes |
|---|---|---|
| #884 | Show the MY Chess Tour logo as the sender avatar on Zoho email | Recipients see initials. A BIMI record exists, but its logo URL redirects, the SVG isn't Tiny PS and it's the old logo. Gmail and Apple also need a VMC or CMC certificate. Quick wins: Zoho and Google profile photos for each address. #882 (new logo) has shipped, so the artwork is ready. |

#882 (new logo with a dark-mode variant; staging PR #889, production favicon PR #910) and #883
(company name and SSM number in the footer, PR #890) are closed. The `master` waitlist page has
no footer, so #883 only changed `staging`. #764 (production landing page), #792 (profile picture
graphic), #782 (Facebook), #783 (Instagram), #784 (LinkedIn) and #801 (footer Instagram link)
are closed.

### Refunds

Found while testing cancellations with several players. None of these loses money, but players wait for
hours, get one email per player, and see several refunds for one payment. In build order:

| # | Issue | Notes |
|---|---|---|
| #1253 | Run the refund sweep on a reliable scheduler instead of GitHub Actions | Independent of the others, so it can go first. GitHub runs the 5-minute sweep about 8 hours apart, and once 26. Payouts and tournament requests also start 5 to 7 hours late. |
| #1258 | Refund a checkout with several players in one CHIP refund, instead of one per player | Built in PR #1274. Rebase it on `staging` to get its database tests passing, and try it against CHIP's sandbox. Build before the issues below. CHIP's events don't say which player a refund is for, so with equal fees we can only guess. |
| #1259 | After a date change, choose keep or refund once for the whole checkout, with no changes afterwards | After #1258. |
| #1255 | Send refunds through a QStash queue as soon as they are queued | After #1258. Covers what #1252 and #1254 do, so **decide between them**: this one, or those two. Production's QStash plan has to be chosen before launch. |
| #1252 | Start refunds as soon as a tournament cancellation is approved | Not needed if #1255 is built. |
| #1254 | Send date-change, duplicate-payment and late-payment refunds as soon as they are queued | Not needed if #1255 is built. |
| #1281 | Allow partial refunds, and more than one refund per payment | After #1258. For example, when an organizer set the fee too high by mistake. Today a refund is always the whole entry fee, and a partial one made in the CHIP dashboard isn't recorded. |

The emails that go with them, #1250 and #1251, are in [phase 3](#ux-polish-1).

### Compliance

| # | Issue | Notes |
|---|---|---|
| #917 | Align the Terms, Privacy Policy and Organizer Agreement with the app before launch | #1187 took out platform prizes and players' bank accounts, and set 90 days' notice for a commission increase. The Terms, the Privacy Policy and the Agreement are now dated 2026-12-30. They cover identity documents, account deletion and players' personal data. Main gaps left: (1) the refund policy; (2) service providers missing from Privacy §7 (Supabase, Cloudflare, Upstash, Fly.io, Zoho, Lichess, GitHub); (3) what is shown publicly, dependents under 18 included, and that a removed dependent's profile is kept (#1039); (4) payout timing, chargebacks and venue changes in the Agreement; (5) no clause on ending the partnership; (6) the promise of 14 days' notice of changes, which the app can't send. |
| #1068 | Legal: Organizer Agreement for pricing plans, the RM2 minimum and the RM5 minimum entry fee | **Before real money.** Left: what each plan is, the launch promotion, no charge for payouts or refunds, and the RM5 minimum fee. Do it with #917, so organizers accept a new version once. |
| #1026 | Review the Bahasa Melayu text with a native speaker before launch | About 2,000 UI strings, 110 email strings, the legal pages and the release notes. Also rename "Bahasa Malaysia" to "Bahasa Melayu" everywhere (decided 2026-12-15). The English and Malay legal texts now have equal effect (PR #1197), so the Malay has to mean exactly the same. Do it after the text above has settled. |
| #383 | Compliance: CHIP Send Review — 7. Supporting Documents / Materials | The last open section of the review, which gates #123. The payment, payout and refund flows are ready. Left: one page on organizer onboarding and checks, a player onboarding page, and screenshots from staging, which can be taken now that it is reset. Send the legal pages after #917. Tell CHIP that Send only pays organizers their net entry fees. |

**For a lawyer:** the English and Malay legal pages, whether they can have equal effect with no rule
for settling a difference, the personal data rules in
[business-rules.md](docs/wiki/business-rules.md#personal-data), and whether 60 months of inactivity
is allowed (#1182). **For an accountant:** how the 7 years for payment records are counted.

#670 (every published legal version readable at its own URL, PR #914, ADR 0034) is closed. Before
launch, a text change re-dates the document and every organization accepts the Agreement again.
#669 (verification-document retention, PR #913) is closed. The documents are now removed 6 months
after an organization is deleted, or after 30 days if it never published a tournament.
#377–#382 (CHIP Send review sections 1–6) and #551 (CHIP Send checks the account number only) are
closed. #668 (prize claim deadline) no longer applies.
#452 (dual language) shipped in `v0.16.0-beta`. Admin pages stay in English.

### Money and organizers

| # | Issue | Notes |
|---|---|---|
| #687 | Update the CHIP interfaces | The rate limits are documented. Left: the Collect, Send and webhook types. |
| #1283 | Record the payment gateway's fees in the ledger | Nothing writes the `gateway_fee` entry, so the ledger doesn't match the CHIP balance. After #1258, and not at the same time as #1282. |
| #1277 | [User report] No option for setting senior tournament | The form only has a maximum age. The database and the checks already support a minimum age, so what's left is the form. |

#1007, #1174 and #1186 shipped in `v1.0.2-beta` and `v1.1.0-beta`.

Shipped in `v0.17.0-beta` and still in use, some of it changed by #1187:
- #498 (PR #921): a refund made in the CHIP dashboard is booked automatically.
- #915 (PR #922): early payouts, now at most 2 per tournament and up to 50% of net revenue.
- #916 (PR #923): the organizer bears chargebacks. The player isn't eligible while one is open, and
  admins are reminded of open ones every Monday.
- #552 (PR #924): when the CHIP Send balance is too low, payouts wait and one top-up is requested. An
  approver has to approve it in CHIP before 12 noon. **Decide who that is in production.**
- #553 and #554 (PRs #925, #926): bank account checks and `/admin/bank-accounts`.

#610, #612 and #611 (prize pool returns, unfunded tournaments, withdrawing an award) were removed with
platform prizes. #509 and #510 are closed as not planned under the refund policy.

### Platform commission (shipped)

#850 (`v0.14.0-beta`) made the organizer bear the commission, so players pay exactly the entry fee.
#1187 replaced its flat 8% with the plans in #1058:
- The commission is the plan's percentage or its minimum, whichever is higher. Free entries pay none.
- A tournament's rate and minimum are fixed when it's published.
- An increase needs 90 days' notice. A reduction can start at any time. Each plan has one pending
  change at a time, and only that plan's organizations are emailed.
- On a cancellation, the platform gives up its commission along with the organizer's share.

### Tournament results (shipped)

#831, #832 and #833 shipped in `v0.15.0-beta`. Since #1187, every prize works the same way: the
organizer enters the winners, with no admin step, on the last day and the 2 days after it. From the
3rd day the results are final. The organizer is reminded the day after the tournament ends and again
the next day.

### Integrity, security & quality

| # | Issue | Notes |
|---|---|---|
| #918 | Add integration tests that run routes and services against a real local database | The layer between the mocked unit tests and the SQL tests. The signup failure in `v1.0.0-beta` passed both of those. Signup, checkout and cancellation refunds come first. |
| #471 | Add end-to-end tests on critical and high risk flows | |
| #1280 | "Keep me signed in" left unticked can still keep you signed in after closing the browser | Matters on shared computers. Found by reading the code, so reproduce it first. |

#1053 (OKU review), #470 (audit attribution), #286 (plus signs in email addresses) and #781 (unique
FIDE and MCF IDs, PR #806) are closed.

### UX polish

| # | Issue | Notes |
|---|---|---|
| #847 | [User report] Invitations to existing accounts are only reachable by email | Organization invitations now show on `/my`. Left: helper invitations, in the same panel. |
| #358 | Add info tooltip to Pending card in organiser tournament view | |

#1070 (time control delay) is closed, and so are the older ones:
#791 (email template review, PR #837), #191 (name field examples), #780 (gender icon colours, PR
#804), #671 (deferred bank details on the organization application), #672 (organization name
checked as it's typed), #361 (Manage button feedback) and #849 (payer, date and venue on the CHIP
receipt, PR #863).

---

## 3. Production post-launch

Each of these has a workable interim (manual process, Supabase dashboard, or simply not needed yet).

### Pricing (from #1058)

| # | Issue | Interim / notes |
|---|---|---|
| #1069 | Pricing page for organizers | Last, after #1068 and once the promotion's end date is set. Until then, the wizard shows the rate. Move it up if organizers are to be recruited with the promotion. |
| #1067 | Tournament wizard and manage page: show the minimum commission and the organization's plan | Both already use the right rate and minimum. Left: labels, the break-even amount and the plan's name. |

### Features

| # | Issue | Interim / notes |
|---|---|---|
| #1177 | Settle the payout nomination before a tournament is published | Today the choice locks at the first payment or the start date, and a nomination not accepted by then lapses. |
| #1173 | Email registered players when an organizer changes a published tournament | The tournament page shows the new values. Cancellations and new dates already send emails. Also promised on the organizer page. |
| #1211 | Let organizers send announcements to a tournament's registered players | Organizers have no way to reach their players. The organizer page promises this, so build it or take the text out by launch. Still to decide: the limit, when sending closes and where replies go. |
| #1209 | Show registration trends on the organizer dashboard | The dashboard shows totals only. Also promised on the organizer page. |
| #1176 | Let organizers delete tournament drafts, and delete drafts left unedited for 90 days | Drafts just stay. |
| #959 | Let an organization owner transfer ownership | Support swaps the two roles by hand, in one transaction. #1050 refuses to delete an owner's account, so owners need this or #676 to leave. |
| #676 | Allow organizer to delete organization | Support handles it. The rules were decided on 2026-12-25. |
| #110 | Admin transactions page: list + stats API, search, and CHIP references | Use the Supabase and CHIP dashboards. |
| #91 | Registration stats tab with stats row and breakdown by fee tier | |
| #967 | Admin page to view account handovers | Read `account_handover` in the Supabase dashboard. |
| #1247 | Let players have a national rating ID per country, and say "national" instead of "MCF" | Built in PR #1276, passing CI. It moves the IDs to a new table, so merge it before real players sign up. |

#1044, #1057, #1062 and #1260 shipped in `v1.3.0-beta`. Left from #1260: nobody has confirmed that
Swiss-Manager accepts letters in an ID, so import a real file before organizers rely on it.

#592 (new dates after players have paid, PR #931), #524 (tournament schedules, PR #932) and #620
(archived tournaments page, PR #933) shipped in `v0.18.0-beta`. #582 (re-apply after rejection) has
shipped as amend-and-resubmit. #504, #505 and #506 shipped with phase 1. #509, #510, #581, #584, #590
and #117 are closed as not planned.

### UX polish

| # | Issue | Interim / notes |
|---|---|---|
| #1250 | Send one email per person when a tournament is cancelled or rescheduled, listing all their players | The payer gets one email per player. Goes with #1259. |
| #1251 | Send the payer one summary email for a tournament's refunds, instead of one per player | The payer gets one email per player. Simpler after #1258. |

### Infrastructure & compliance

| # | Issue | Interim / notes |
|---|---|---|
| #1182 | Delete accounts after 60 months of inactivity | No account is that old yet. #1050, which it needs, has shipped. |
| #1183 | Delete bug reports after 1 year, and remove personal details from them on request | The first reports turn 1 year old in late 2027. Until then, support removes personal details by hand, from the public GitHub issue too. |
| #1056 | Sweep orphaned files from the organization-documents bucket | Files from failed or abandoned applications stay in the bucket. They can be identity documents, so do this soon after launch. |
| #525 | LHDN MyInvois e-invoicing for commission and payouts | Check that revenue stays under the exemption threshold, and revisit as volume grows. |
| #648 | Integrate Microsoft Clarity for UX research and analysis | Sentry Session Replay (#943) records sessions that hit an error, fully masked. Decide whether Clarity is still wanted. If it is, it needs its own privacy-policy wording and masking. |

#943, #944 and #945 (Sentry Session Replay, Tracing and Application Metrics) shipped in
`v0.18.5-beta`. #507 (audit log retention) has shipped, and logs are now kept for 1 year. #342 (Redis
cache for participant counts) is closed as not planned.

### Refactoring / housekeeping

| # | Issue | Interim / notes |
|---|---|---|
| #279 | Refactor UI using shadcn | |
| #1282 | Call the payment gateway `gateway` instead of `chip` outside the CHIP client | Renames columns and functions, so it's easier before real payments. After PRs #1274 and #1276. |
| #1035 | Review Claude memory | No description. Not part of the launch. |

#930 (docs refresh, PR #937) is closed: the README, runbooks and wiki now match the Workers
and the code, ADRs have dated update notes, and `mvp.md` and `launch-readiness.md` are deleted.
#482 (permission keys) is closed as not planned. #678 (unused getCurrentUser accessor), #677
(Supabase clients typed with the generated database types, PR #879) and #766 (the FIDE lookup's user agent names the release, PR #876) have shipped.
