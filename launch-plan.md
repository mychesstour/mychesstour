# Launch Plan — Open Issues by Phase

> Snapshot: 2027-01-03, early morning (MYT), the 58 open issues on `mychesstour/mychesstour`.
> Previous snapshot: 2027-01-02, early afternoon (60 open). Since then 4 issues from the plan have closed
> and 2 are new.
> - **Players who pay by DuitNow QR may not be refundable (#1337).** CHIP's sandbox won't refund a DuitNow QR
>   purchase, while FPX refunds work. Ask CHIP whether live payments are the same, together with the questions
>   in #1301. If they are, we need another way to refund before launch. See [Refunds](#refunds).
> - **We launch without CHIP Send.** CHIP hasn't approved it, so an admin pays organizers by bank transfer
>   and records it (#1300, with #1301–#1308). None of it is built yet. See [Manual payouts](#manual-payouts).
> - **Ask CHIP and a lawyer first (#1301).** We would hold organizers' money ourselves. If that isn't
>   allowed, the whole plan for payouts changes.
> - **`v1.5.4-beta` is on staging.** `v1.5.3-beta` brought the sidebar layout for players, organizers and admins.
> - **The smoke test (#673): 16 of its 25 release gates have passed.** Cancellation and new dates are the two
>   new ones. See [Now](#now-finish-the-smoke-test).
> - **The FIDE refresh needs a look.** Its last run finished but failed for 45 of 50 players. Gateway fees,
>   which failed on its first run, has since passed, but hasn't had a fee to record yet.
> - **Refunds start hours late.** GitHub still runs the 5-minute refund sweep 5 to 7 hours apart.
>   #1252–#1255 fix this. See [Refunds](#refunds).
> - **[business-rules.md](docs/wiki/business-rules.md)** lists every rule in plain words. Rules marked
>   **Planned** there are decided but not built, and are among the open issues below.
> - Closed from the plan: #1231, #1315, #1320 and #1321. Opened and closed since: #1332, #1334 and #1338
>   (a duplicate of #1336).
> - New: #1336 and #1337.
> - Open PRs: #987 (#632), #770 (#753) and #1325 (#1319), all in conflict with `staging`, and four Dependabot
>   PRs: #1328, #1329 (TypeScript 7), #1330 (ESLint 10) and #578 (in conflict).
>
> **Refund policy:** a player is refunded only when the tournament is cancelled, when they turn down
> new dates, when an entry was paid for twice, or in part when they were charged too much. There are no
> refunds for withdrawing or for a venue change. For new dates, whoever paid has 3 days (or until the new
> start, if sooner) to choose once, for each player they paid for, to keep the place or take a refund. No
> answer keeps every place.
> Grouping basis: issue milestones and labels, the launch blockers, and one rule. **Staging** public
> testing runs on CHIP sandbox, so no real money moves. **Production** takes real money. New issues
> without a milestone are in phase 3, unless they affect money, private data or who can enter.

| Phase | Open issues |
|---|---|
| [0. Server migration](#0-server-migration) | 0 (done) |
| [1. Staging pre-launch](#1-staging-pre-launch) | 6 |
| [2. Production pre-launch](#2-production-pre-launch) | 29 |
| [3. Production post-launch](#3-production-post-launch) | 23 |
| **Total** | **58** |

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

Needed before staging opens for public testing. What's left is finishing the smoke test, and building
manual payouts, which its payout gates wait for.

**Decide:** open the beta before manual payouts are built, with "organizers can't be paid yet" as a known
issue, or wait for #1302–#1305. #673 lists it both as a known issue and as a release gate.

### Now: finish the smoke test

Staging was reset for `v1.5.1-beta`, and the boxes in #673 have been ticked since then. Next:

1. **Change the passwords of the seeded admin and organizer accounts**, if that isn't done yet. The seed's
   password is in the public repository, and the box in #673 isn't ticked.
2. **Look at the refunds that failed.** The sweeps run by hand on 2 and 3 January made 14 attempts: 3
   refunds went through and 11 attempts ended in an error. One was a DuitNow QR payment, which the sandbox
   won't refund (#1336). The app doesn't save the reason for the others, so look in Sentry or the Worker logs.
   Entries in demo tournaments always fail, because they were never paid on CHIP.
3. Test part of a fee returned (#1281) on CHIP's sandbox. Pay by FPX, on a tournament you create yourself, and
   run **Cancellation refund sweep** by hand afterwards, or the refund can take hours (#1253). Then run
   **Gateway fees** (#1283) by hand. Its run on 2 January passed but had nothing to check, so no fee has been
   recorded yet.
4. Find out why **Refresh FIDE ratings** fails for most players. The run on 2 January
   shows as successful, but of 50 players it updated none: 5 weren't found and 45 failed. The
   demo FIDE IDs are made up, but an unknown ID counts as not found, not failed. Check the Worker logs, then
   try it with a real FIDE ID. The next scheduled run is a month away.
5. Work through the other gates that don't need payouts: CHIP scenarios C-2 to C-6, a price that changes at
   checkout, create and publish, winners, and the account deletion emails.

**Working on staging:** the MCF import (3,689 players on 2 January), the account purge (ran on 1 January with
nothing to delete), account deletion emails (nothing to send so far) and tournament requests.
**Organizer payouts** still fails every day, and will until #1302 is on staging.

### Must

| # | Issue | Why it gates opening |
|---|---|---|
| #673 | Smoke test staging before opening the first beta release | **16 of 25 gates passed** since the reset. **Left:** CHIP scenarios C-2 to C-6, a price that changes at checkout, part of a fee returned, organizer onboarding, create and publish, payout, early payout, winners, and account deletion. Payout, early payout and the bank account step of onboarding wait for #1302–#1305. None of the 55 other checks are ticked, and 1 of the 8 environment checks is. |
| #1302 | Add a manual payout mode that makes no CHIP Send calls | Can start now. A `PAYOUT_MODE` setting, manual unless it says `gateway`. It also stops the daily payout run from failing. |
| #1303 | Database: start and record a manual payout | Can start now. The issue says the next migration is `535`, but since the flatten it's `0204`. |
| #1304 | Let an admin verify an organization's bank account without CHIP Send | Needs #1302. Until then every new bank account stays pending, and payouts only go to verified ones. |
| #1305 | Admin payouts page: make a bank transfer and record it | Needs #1302, #1303 and #1304. |

### Should, since testers will hit it in the first session

| # | Issue | Why |
|---|---|---|
| #753 | [User report] User has to click `Edit Profile` twice to update their info | PR #770 is from before the i18n move, the new schema and the new page layout, and conflicts. A fresh branch on the `[locale]` routes is probably quicker than a rebase. |

Known issues to fix first or name in the release notes: #753, #847, #917, #1026, #1253 (refunds can take
hours), #1336 (the sandbox doesn't refund DuitNow QR payments, so testers should pay by FPX) and #1300
(organizers can't be paid until manual payouts are built).

The waitlist was invited to the limited beta on `v0.14.0-beta` (#290). The resets deleted every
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
Then, in `v1.4.0-beta`: #1051 (signed out everywhere when an account deletion starts, PR #1272), #1258
(one CHIP refund per checkout, PR #1274, ADR 0044), #1247 (a national rating ID per country, PR #1276,
ADR 0045), #1280 ("Keep me signed in", PR #1287) and #1277 (minimum age, PR #1286).
Then, in `v1.5.0-beta`: #1259 (one choice per checkout after new dates, PR #1292), #1250 (one
cancellation or new-dates email per person, PR #1293), #1251 (one refund email per tournament, PR #1294),
#1281 (part of a fee returned, PR #1295, ADR 0046), #1283 (CHIP's fees in the ledger, PR #1296, ADR 0047)
and #1282 (`gateway` names and one gateway service, PR #1297, ADR 0048).
Then, in `v1.5.1-beta`: #1285 (country list loads faster, PR #1289), #1052 (an email at each step of an
account deletion, PR #1290), #1263 (admins told about new profile claims, PR #1291), and the flattened
migrations with a new seed (PR #1309).
Then, in `v1.5.2-beta`: #1310 (unconfirmed rating IDs in the starting rank, PR #1311), #1299 (language switched
in place, PR #1312), #1313 (names saved with normal capitals, PR #1314) and #1318 (admins emailed about
organizer applications, PR #1322).
Then, in `v1.5.3-beta`: #1316 (admin sidebar and a list of every tournament, PR #1317), #1320 (player pages in
the new layout, PR #1326), #1321 (organizer dashboard in the new layout, PR #1327), #1231 (starting rank
linked to public profiles at `/players/[playerId]`, PR #1324) and #1315 (the correct Malaysian flag, PR #1323).
Then, in `v1.5.4-beta`: #1332 (a player refunded after new dates is no longer offered registration, PR #1333)
and #1334 (refunded players named in the refund list, PR #1335). Neither has been tried in a browser.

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
- **Whether we may hold and pay out organizers' money (#1301).** See [Manual payouts](#manual-payouts).
- **What to do about DuitNow QR (#1337),** if CHIP can't refund it: refund those players by bank transfer, or
  take FPX only. See [Refunds](#refunds).
- **When the launch promotion ends (#1058).** At least 90 days after launch.
- **Questions for a lawyer and an accountant:** see [compliance](#compliance).

### Go-live operations

| # | Issue | Notes |
|---|---|---|
| #632 | Automate db migrations for production | See above. Left by hand: the first push, then `GRANT INSERT ON public.waitlist TO anon, authenticated` straight after it, because `0001_privileges.sql` revokes what `master`'s form needs ([steps](docs/wiki/database-migrations.md#first-push-once)). Then add `PRODUCTION_DATABASE_URL` to the `production` environment, and let that environment admit `v*` tags as well as `master`. On 2027-01-03 neither was done: the environment has no secrets and admits only `master`. |
| #790 | Update the site metadata at launch | The old tagline is already gone. At launch, remove the "Coming Soon" text with the waitlist page (#822), decide on the site description, and check the link preview on the production domain. |
| #928 | Review and update CHIP Collect and Send webhooks for staging and production | Dashboard and secrets work. Only Collect is needed for launch: it needs the purchase, refund and chargeback events. The Send half waits for #1308, and needs `bank_account_status`, `send_instruction_status` and `budget_allocation_status`. Check each public key against its Worker secret, remove stale Netlify or preview hosts, and send a test delivery. A bad signature on the Send route returns 200 and is only logged. |
| #123 | Switch CHIP from sandbox to production | Only CHIP Collect is needed now. Settle #1337 first, so DuitNow QR isn't taken without a way to refund it. #1301 asks CHIP whether Collect can go live while the Send review is open. |
| #1058 | Pricing plans: 7% standard, 5% for sports bodies and the launch promotion | The plans are built. At launch, an admin schedules two changes to the standard plan at `/admin/commission`: 5% now, then back to 7% on the promotion's end date. Nothing sets this up automatically. #1068 has to ship before real money. #1062 and #1063 have shipped. #1067 and #1069 are in phase 3. |
| #127 | Create the admin account | |
| #572 | Set up uptime monitoring for production | Check the site, and send alerts to the same place as Sentry's. Once CHIP Send is in use (#1308), check its proxy too (`https://mychesstour.fly.dev/healthz`, expecting 204). |
| #129 | Smoke test the full flow with a real (small) payment | Final gate after #123 and the manual payouts. Includes one real payout by bank transfer. |
| #128 | Onboard 1–2 organizers: help them list their first real tournament | |

### Still to do by hand

- **`IDENTITY_HASH_KEY` (#1037):** give the production Worker its own value, and keep a copy somewhere
  safe **before the first player signs up**. It can never change: a new key means asking every player
  for their document again.
- **Scheduled jobs (#835):** at launch, point `cron-call.yml` at production, and the refund sweep's new
  scheduler too if #1253 is done. It needs an environment of
  its own that admits `staging` and holds production's `CRON_SECRET` and `NEXT_PUBLIC_SITE_URL`.
- **MCF ratings (#1007):** once the jobs call production, run **Import MCF ratings** by hand. Until
  then its list is empty, and every Malaysian national rating ID is saved as unconfirmed.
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

### Manual payouts

CHIP Send isn't available: production access waits for CHIP's review, and sandbox access is paused until
then. So we launch without it (#1300). An admin makes each bank transfer and records it in the app. Players
still pay and get refunds through CHIP Collect. The rules for payouts don't change, and the CHIP Send code stays.

The code (#1302–#1305) is in [phase 1](#must). All four have to ship before launch: payouts don't work with only
some of them. The switch back to CHIP Send (#1308) is in phase 3.

| # | Issue | Notes |
|---|---|---|
| #1300 | Pay organizers by bank transfer until CHIP Send is available | The parent issue. Closes when the rest is done, apart from #1308. |
| #1301 | Confirm with CHIP and a lawyer that we can hold and pay out organizers' money ourselves | **No launch without it, so ask now.** For CHIP: what pays for a refund once the money has been settled to our bank. For a lawyer: whether we need to register with Bank Negara Malaysia, and whether the money must be kept apart from ours. Also open a bank account used only for entry fees. |
| #1306 | Legal: Organizer Agreement and Privacy Policy for manual payouts | Needs the answers from #1301. Do it with #917 and #1068, so organizers accept a new version once. **Decide the promise:** the issue suggests paying within 3 working days after the 3-day wait. |
| #1307 | Manual payouts: write the instructions and test the whole flow on staging | Last, once #1302–#1305 are on staging. |

### Accounts and personal data

The rules were decided in the #861 review and on 2026-12-26. The database part of several is already
in place. One is left.
#1037 (identity documents) shipped in `v1.1.0-beta`, before any real player signed up, and #1180 (OKU
status private) in `v1.2.0-beta`. Age stays public on purpose. #1050 shipped in `v1.2.1-beta`, with #1041
("Deleted player" for a deleted winner): the job runs on the 1st and the 15th, so an account goes 30 to 47 days
after the request. One that has paid is closed instead, and its payment records are kept.
#1038 (claiming an old profile) and #1181 shipped in `v1.3.0-beta`. #1181 closes only the export on the
3rd day; the organizer keeps the list.
#1051 shipped in `v1.4.0-beta`: starting a deletion signs the user out everywhere, and signing in within 30
days cancels it. Since #1052 (`v1.5.1-beta`) each step is emailed, but nobody has tried that with a real mailbox.
#1263, in the same release, tells admins about new profile claims. #1231 (starting rank linked to public
profiles) shipped in `v1.5.3-beta`.
#1039 (purging removed dependents after 30 days) is closed as not planned: their profiles are kept so they
can be claimed. The Privacy Policy has to say so (#917).

| # | Issue | Notes |
|---|---|---|
| #1172 | Purge ended invitations after 30 days | Settle what happens to the address in the audit log first. |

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
- **New migrations** are numbered from `0204`. `v1.5.1-beta` flattened the earlier ones to `0001`–`0203`
  (PR #1309). A database that ran an earlier release has to be reset first. Staging was; production has
  never had a migration.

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

Found while testing cancellations. #1258 shipped in `v1.4.0-beta`, and #1259, #1250, #1251 and #1281 in
`v1.5.0-beta`: one CHIP refund per checkout, one choice per checkout after new dates, one email per person, and
part of a fee returned when a player was charged too much. Cancellation and new dates have now passed on CHIP's
sandbox, with FPX refunds going through. Part of a fee returned hasn't been tried.

**DuitNow QR comes first.** If live payments can't be refunded either, a cancelled tournament leaves those
players without their money:

| # | Issue | Notes |
|---|---|---|
| #1337 | Make sure players who paid by DuitNow QR can be refunded before launch | **Ask CHIP now, with #1301.** If live refunds work, close it. If not, **decide:** an admin refunds by bank transfer and records it (suggested in the issue), or DuitNow QR is switched off and we take FPX only. Refunding by transfer means collecting players' bank details, so #917 would have to cover it. |
| #1336 | Don't send refunds CHIP won't accept, and save why a refund failed | Can start now, whatever CHIP answers. Today a refund CHIP will never accept shows "No answer" with a retry button that always fails. |

Then the speed. Nobody loses money here, but players wait for hours. In build order:

| # | Issue | Notes |
|---|---|---|
| #1253 | Run the refund sweep on a reliable scheduler instead of GitHub Actions | Independent of the others, so it can go first. GitHub has run the 5-minute sweep up to 26 hours apart, and 5 to 7 hours apart on 1 and 2 January. Payouts and tournament requests also start 5 to 7 hours late. |
| #1255 | Send refunds through a QStash queue as soon as they are queued | No longer blocked: #1258 has shipped. Covers what #1252 and #1254 do, so **decide between them**: this one, or those two. Production's QStash plan has to be chosen before launch. |
| #1252 | Start refunds as soon as a tournament cancellation is approved | Not needed if #1255 is built. |
| #1254 | Send date-change, duplicate-payment and late-payment refunds as soon as they are queued | Not needed if #1255 is built. |

### Compliance

| # | Issue | Notes |
|---|---|---|
| #917 | Align the Terms, Privacy Policy and Organizer Agreement with the app before launch | #1187 took out platform prizes and players' bank accounts, and set 90 days' notice for a commission increase. The Terms, the Privacy Policy and the Agreement are now dated 2026-12-30. They cover identity documents, account deletion and players' personal data. Main gaps left: (1) the refund policy; (2) service providers missing from Privacy §7 (Supabase, Cloudflare, Upstash, Zoho, Lichess, GitHub; not Fly.io while payouts are manual); (3) what is shown publicly, dependents under 18 included, and that a removed dependent's profile is kept (#1039); (4) payout timing, chargebacks and venue changes in the Agreement; (5) no clause on ending the partnership; (6) the promise of 14 days' notice of changes, which the app can't send. |
| #1068 | Legal: Organizer Agreement for pricing plans, the RM2 minimum and the RM5 minimum entry fee | **Before real money.** Left: what each plan is, the launch promotion, no charge for payouts or refunds, and the RM5 minimum fee. Do it with #917 and #1306, so organizers accept a new version once. |
| #1026 | Review the Bahasa Melayu text with a native speaker before launch | About 2,000 UI strings, 110 email strings, the legal pages and the release notes. Also rename "Bahasa Malaysia" to "Bahasa Melayu" everywhere (decided 2026-12-15). The English and Malay legal texts now have equal effect (PR #1197), so the Malay has to mean exactly the same. Do it after the text above has settled. |

**For a lawyer:** the English and Malay legal pages, whether they can have equal effect with no rule
for settling a difference, the personal data rules in
[business-rules.md](docs/wiki/business-rules.md#personal-data), and whether 60 months of inactivity
is allowed (#1182), and the questions about holding organizers' money (#1301). **For an accountant:** how the 7
years for payment records are counted, and how to record money held for organizers (#1301).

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

#1007, #1174 and #1186 shipped in `v1.0.2-beta` and `v1.1.0-beta`, and #1277 (minimum age) in `v1.4.0-beta`.
#1283 shipped in `v1.5.0-beta`. Some of it rests on guesses about CHIP's API, listed in PR #1296. The main
one to settle: whether `GET /send/send_limits` names the payout each transfer belongs to. One call on the
sandbox after a completed payout answers it, which has to wait for CHIP Send (#1308). The job has
passed since its first run failed, but hasn't recorded a fee yet (see [phase 1](#now-finish-the-smoke-test)).

Shipped in `v0.17.0-beta` and still in use, some of it changed by #1187:
- #498 (PR #921): a refund made in the CHIP dashboard is booked automatically.
- #915 (PR #922): early payouts, now at most 2 per tournament and up to 50% of net revenue.
- #916 (PR #923): the organizer bears chargebacks. The player isn't eligible while one is open, and
  admins are reminded of open ones every Monday.
- #552 (PR #924): when the CHIP Send balance is too low, payouts wait and one top-up is requested. An
  approver has to approve it in CHIP before 12 noon. **Decide who that is before switching to CHIP Send (#1308).**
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

#1053 (OKU review), #470 (audit attribution), #286 (plus signs in email addresses) and #781 (unique
FIDE and MCF IDs, PR #806) are closed. #1280 ("Keep me signed in") shipped in `v1.4.0-beta`, but hasn't been
tried in a real browser with a page left open for an hour.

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

### CHIP Send

| # | Issue | Interim / notes |
|---|---|---|
| #383 | Compliance: CHIP Send Review — 7. Supporting Documents / Materials | The last open section of the review. The sooner it's sent, the sooner CHIP can approve Send. The payment, payout and refund flows are ready. Left: one page on organizer onboarding and checks, a player onboarding page, and screenshots from staging. Send the legal pages after #917. Tell CHIP that Send only pays organizers their net entry fees. |
| #1054 | Send CHIP Send API calls through a static-IP proxy | The proxy is built and runs on Fly.io (PRs #1179, #1184, #1185). Left, once CHIP gives access: get `209.198.245.223` on its allowlist, test a bank account registration, a top-up and a payout from the deployed Worker ([how to check](docs/wiki/chip-send-proxy.md#check-it)), set production's `CHIP_SEND_PROXY_TOKEN`, and add a second machine. |
| #1308 | Switch organizer payouts back to CHIP Send once it is approved | Needs #383, #1054 and the Send half of #928. Until then, payouts are manual. Accounts an admin verified have to be registered with CHIP, and every started manual payout finished, so that nobody is paid twice. |

### Pricing (from #1058)

| # | Issue | Interim / notes |
|---|---|---|
| #1069 | Pricing page for organizers | Last, after #1068 and once the promotion's end date is set. Until then, the wizard shows the rate. Move it up if organizers are to be recruited with the promotion. |
| #1067 | Tournament wizard and manage page: show the minimum commission and the organization's plan | Both already use the right rate and minimum. Left: labels, the break-even amount and the plan's name. |

### Features

| # | Issue | Interim / notes |
|---|---|---|
| #1319 | Let users change their password in Settings | PR #1325 is written, but conflicts with the new player pages (#1320). Until then, sign out and use "Forgot password". |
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

#1044, #1057, #1062 and #1260 shipped in `v1.3.0-beta`. Left from #1260: nobody has confirmed that
Swiss-Manager accepts letters in an ID, so import a real file before organizers rely on it.
#1247 shipped in `v1.4.0-beta`. Only Malaysia's rating list is imported, so an ID from another country stays
unconfirmed and has no rating.

#592 (new dates after players have paid, PR #931), #524 (tournament schedules, PR #932) and #620
(archived tournaments page, PR #933) shipped in `v0.18.0-beta`. #582 (re-apply after rejection) has
shipped as amend-and-resubmit. #504, #505 and #506 shipped with phase 1. #509, #510, #581, #584, #590
and #117 are closed as not planned.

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
| #279 | Refactor UI using shadcn | The admin, player and organizer pages have the new layout (#1316, #1320, #1321). Check what is still worth doing, or close it. |
| #1035 | Review Claude memory | No description. Not part of the launch. |

#930 (docs refresh, PR #937) is closed: the README, runbooks and wiki now match the Workers
and the code, ADRs have dated update notes, and `mvp.md` and `launch-readiness.md` are deleted.
#482 (permission keys) is closed as not planned. #678 (unused getCurrentUser accessor), #677
(Supabase clients typed with the generated database types, PR #879) and #766 (the FIDE lookup's user agent names the release, PR #876) have shipped.
