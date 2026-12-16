# Launch Plan — Open Issues by Phase

> Snapshot: 2026-12-15 morning, the 35 open issues on `mychesstour/mychesstour`
> (moved from `nzmksk/my-chess-tour`).
> Previous snapshot: 2026-12-13 evening (39 open). Since then 6 issues from the plan have closed,
> 2 follow-ups are new, and four betas have shipped:
> - `v0.18.2-beta`: the first round of #861 schema fixes (#951–#968) and the flatten (PR #985).
> - `v0.18.3-beta`: the second review (#988–#992, PRs #993–#997), flattened again (PR #999).
> - `v0.18.4-beta`: the third review, of the functions (#1000–#1005, PRs #1008–#1014), flattened
>   again (PR #1017). `users` now holds only accounts. A player is a `player_profiles` row
>   (ADR 0036), and ratings are stored by month in `fide_ratings` / `mcf_ratings`.
> - `v0.18.5-beta`: Sentry Session Replay (errors only, fully masked), Tracing and Application
>   Metrics (#943–#945, PRs #1018–#1020). The Terms and Privacy Policy are re-dated 15 December
>   2026 for it. Nobody is asked to accept them again.
> - Merged to `staging` after `v0.18.5-beta` and not released yet: #757 (PostHog through `/relay`,
>   PR #1023), #946 (console errors titled `ConsoleError: <message>`, PR #1024) and #647 (Search
>   Console runbook, PR #1022). All three issues are closed, but #647's setup and #946's
>   source-map item are still open (see the by-hand list in [phase 2](#still-to-do-by-hand-1)).
> - **Staging was reset after #1017:** checked on 2026-12-15. Its migration history is exactly
>   `001`–`007`, `fide_ratings` exists and `users.account_type` is gone.
> - New: #1006 (refund a registration paid twice, phase 2) and #1007 (import MCF national ratings,
>   phase 3). Both are follow-ups from the third review.
> - **All four open PRs now conflict with `staging`:** #986 (#947), #987 (#632), #941 (#901) and
>   #770 (#753). #941's migration was written before #1000, so its trigger has to be rewritten for
>   player ids, not only rebased.
> - PR #1016 (deploy staging only on release) was closed unmerged. The preview limit it was about
>   (100 Durable Object namespaces on Workers Free) was fixed instead by letting the CI token delete
>   previews. Staging still deploys and migrates on every push.
> - Still unconfirmed: production's `waitlist` has RLS on and the client roles hold INSERT only
>   (#949, PR #950). It couldn't be read from here.
> Earlier, on 2026-12-09, the **refund policy** was decided: a player is refunded only when
> the organizer cancels the tournament or changes its date after players have paid (#592).
> There are no refunds for player withdrawal, an organizer can't remove a paid player, and a
> venue change is not a refund trigger. #592 offers each paid player the choice: keep their
> place, or take a full refund within 7 days. No answer means they keep it.
> Grouping basis: issue milestones and labels, the launch blockers (money out, cancellation,
> error monitoring and emails, all now built), and one rule. **Staging** public
> testing runs on CHIP sandbox, so no real money moves. **Production** takes real money.

| Phase | Open issues |
|---|---|
| [0. Server migration](#0-server-migration) | 0 (done) |
| [1. Staging pre-launch](#1-staging-pre-launch) | 4 |
| [2. Production pre-launch](#2-production-pre-launch) | 18 |
| [3. Production post-launch](#3-production-post-launch) | 13 |
| **Total** | **35** |

---

## 0. Server migration

The app ran on Netlify's free plan, whose functions only run in **us-east-2 (Ohio)**, while the
production database was in **Sydney** and staging's in **Singapore**. Staging and production now
run on **Cloudflare Workers**, and production Supabase is in **Singapore** (ap-southeast-1), the
same region as staging. Regions and providers are listed in
[docs/wiki/infrastructure.md](docs/wiki/infrastructure.md).

Nothing is left in this phase.

### Still to do by hand

- Set `CLOUDFLARE_EMAIL_API_TOKEN` on the staging Worker, its Previews Base and the production
  Worker. PR #837 needs it to send. #846 (a helper invitation on staging at v0.12.4, after #837,
  that saved but didn't send) suggests staging doesn't have it yet. PR #859 closed #846 by
  renaming the button, which doesn't fix sending. Sentry issue MY-CHESS-TOUR-Q (`Failed to send
  helper invitation email: [object Object]`, listed in #946) is more evidence that sending fails
  on staging. Since PR #1024 that event is titled with Cloudflare's actual refusal, so the next
  failed send says why. Check the Worker's secrets and that event before treating it as a code
  bug. The commission-change emails (#858) need it too.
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
  Worker Previews. Each preview holds one of Workers Free's 100 Durable Object namespaces. CI
  couldn't delete them (403) until its token was given the rights to, on 2026-12-14. PR #1016
  closed unmerged.
- #821 (production Worker deploys when a full release is published, PR #824)
- #822 (production serves the waitlist page until launch, PRs #823 and #825)
- #793 (production Supabase moved to Singapore)
- #794 (Redis keys namespaced by environment, PR #807)

---

## 1. Staging pre-launch

Needed before staging opens for public testing. The server migration, the guardian and helper
feature (#705), multi-participant checkout (#506) and the 8% organizer-borne commission (#850)
are done, and so are tournament winners (#831–#833), Bahasa Malaysia (#452), the theme fix
(#936) and the Netlify cleanup that turned per-IP rate limits back on (#934). What's left:
- the smoke test (#673)
- CHIP Send refusing every request on staging (#947), which blocks the money-out part of the
  smoke test
- two tester reports: the profile edit button (#753) and duplicate winners (#901)

All three #861 reviews have landed and staging has been reset onto the flattened `001`–`007`, so
the smoke test now runs on the schema production will get. Every phase 1 PR conflicts with
`staging` after those releases: rebase #986, #941 and #770 first.

The waitlist was invited to the limited beta on `v0.14.0-beta` (#290). Staging is now at
`v0.18.5-beta`, plus #757 and #946 merged but not released. Cut the next beta once #986 and #941
merge. Then run the smoke test against it, in both languages, before the testers find what it
would have caught.

#673's run sheet was last updated on 2026-12-10 for `v0.18.0-beta`. It covers the sitemap and
archived legal versions, the three-month claim window and prize returns, unfunded tournaments,
CHIP dashboard refunds, payout top-ups, chargebacks, the low-balance alert and
`/admin/bank-accounts`. It also covers reschedules (the player's keep-or-refund choice, with the
reschedule refund as a 🔴 gate), schedules and the archive page.
**It doesn't cover `v0.18.2`–`v0.18.5` yet.** Add steps for:
- the account claim with no email code (#968)
- organization invitations matched by mailbox (#961)
- the single owner, who can't be demoted or deleted (#960)
- nationality asked again when it was cleared, and `+`-prefixed organization phones (#954, #953)
- draft fields left blank ("Dates not set yet") and publishing refused without a maximum (#988)
- a deadline before the venue's first day (#988)
- a checkout refused as registration closes (#1003)
- a late payment after a cancellation, refunded with no confirmation email (#1003)
- a late payment after a reschedule, which gets the keep-or-refund choice (#1003)
- the registration date kept across payment retries (#1003)
- a full payout refused before the end (#1004)
- FIDE ratings by month (#1005)
- a dependent's whole flow, now that dependents are player profiles (#1000)

For error monitoring, check `docs/wiki/error-monitoring.md` steps 9.4 and 9.5: a masked replay, and
one trace with browser and Worker spans. `api.action` should show under **Explore → Metrics** for
`environment:staging`, and a server `console.error` should open an issue titled
`ConsoleError: <message>`. For PostHog, with an ad blocker on, requests go to `/relay` and events
carry the visitor's country (`analytics.md` step 6).

### Must

| # | Issue | Why it gates opening |
|---|---|---|
| #673 | Smoke test staging before opening the first beta release | Add the `v0.18.2`–`v0.18.5` steps listed above first. The run sheet, updated on 2026-12-10 for `v0.18.0-beta`. It covers the guardian, helper, account-claim, turning-18, screen-reader and multi-participant checkout flows, and the commission flows (#852, #853, #857, #858). Now it also covers the winners flow (enter, remind, public tab) and Bahasa Malaysia (language switcher, `/en` and `/ms` URLs, a remembered locale, emails and API errors in the recipient's language, BM legal pages). Organization owners re-accept the Organizer Agreement, now dated 2026-12-09. Every email template has to go out once in each language. Since `v0.17.0-beta` and `v0.18.0-beta` it also checks the money-out flows, reschedules, schedules and the archive, and the cron duties they added. |
| #947 | Sign CHIP Send requests with checksum version 2 | Since 2026-12-10 CHIP Send answers 401 on staging, both from the daily payout run's balance check (Sentry, `balance: null`) and from `chip_send.sh` by hand. We sign with version 1, which CHIP keeps only during migration. Bank-account verification, payouts and prize transfers can't work until it's fixed. PR #986 is open but conflicts with `staging` (19 commits behind), so rebase it. If version 2 still gets 401, the staging key and secret don't match: copy the pair from the sandbox portal again. `chip_send.sh` has uncommitted local changes. |

### Should, since testers will hit them in the first session

| # | Issue | Why |
|---|---|---|
| #753 | [User report] User has to click `Edit Profile` twice to update their info | PR #770 is still open from before the i18n move. It's 119 commits behind and conflicts, so it needs a rebase onto the `[locale]` routes, or a fresh branch. |
| #901 | [User report] Same player can be entered as winner more than once | Reported on the manage page at `v0.14.0-beta` (`BR-45D7A8B9`). Decided: one prize per player per tournament, not cumulative, across both `tournament_winners` and `prize_awards`. PR #941 is open: a trigger refuses a second prize (23505), the error message says why, and the Winners section greys out players who already won. Its timestamped migration was written before #1000, so rework the trigger against `player_id` when you rebase. Add it to #673's winners steps. |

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
Then, in `v0.18.2`–`v0.18.4`, the three #861 review rounds (see [database schema](#database-schema-from-861)).
Then, in `v0.18.5-beta`, Sentry Session Replay (#943), Tracing (#944) and Application Metrics (#945).
Then, merged and not released yet: #757 (PostHog relay, PR #1023) and #946 (console-error titles,
PR #1024).

---

## 2. Production pre-launch

Needed before real money and real users. Staging testing covers some of these along the way.

### Go-live operations

| # | Issue | Notes |
|---|---|---|
| #861 | Review the staging database schema before production launch | All three reviews are done (tables, columns, functions), and every fix has merged and been released: #949, #951–#968, #988–#992 and #1000–#1005. What's left is filed separately: #959, #966, #967 and #1007 in phase 3, and #1006 in [money-out hardening](#money-out-hardening). Close it. |
| #632 | Automate db migrations for production | PR #987 (open) migrates production on a push to `master`, as staging does. It conflicts with `staging` and touches `docs/wiki/database-migrations.md`, which #1017 also changed, so rebase it. The first-push steps are in `docs/wiki/database-migrations.md`: `db push` leaves the waitlist alone, then one `GRANT INSERT ON public.waitlist TO anon, authenticated` restores what `004_rls.sql`'s blanket revoke takes from master's form. Production has never had a CLI push, so the first one is by hand. |
| #790 | Update site metadata and tagline when staging is merged into master | Part of the `staging` → `master` merge. Turning off the pre-launch waitlist page (#822) is part of the same step. Since #452 the metadata exists in both languages, under `/en` and `/ms`. |
| #928 | Review and update CHIP Collect and Send webhooks for staging and production | Dashboard and secrets work after the money-out stack. Collect needs the purchase, refund and chargeback events (`payment.charged_back`, `payment.chargeback_reversed`). Send needs `bank_account_status`, `send_instruction_status` and `budget_allocation_status`. Check each public key against its Worker secret, remove stale Netlify or preview hosts, and send a test delivery. A bad signature on the Send route returns 200 and is only logged, so check Workers Logs afterwards. |
| #123 | Switch CHIP from sandbox to production | Blocked by the CHIP Send review, where only section 7 (#383) is still open. The legal update it was waiting for (#854) has shipped. |
| #127 | Create the admin account | |
| #572 | Set up uptime monitoring for production | A launch blocker, together with production Sentry. Staging Sentry is on, with errors, masked replays on error, traces (20% in production) and metrics since `v0.18.5-beta`. Worker source maps upload since #798, and Workers Logs, Traces and Issues are on since #836. Send alerts to `ops@mychesstour.com` (#679). |
| #917 | Align the Terms, Privacy Policy and Organizer Agreement with the app before launch | `v0.18.5-beta` re-dated the Terms and Privacy Policy to 2026-12-15 so the Privacy Policy covers Sentry replays and traces, but nothing below has changed. The documents still describe an earlier app. Main gaps: (1) the refund policy (refunds only on cancellation or a date change); (2) processors missing from Privacy §7 (Supabase in Singapore, Cloudflare, Upstash, Zoho, Lichess, and GitHub for public bug reports); (3) player data shown publicly on starting ranks and the Winners tab, including gender; (4) Agreement §4 payout timing, which promises "final scheduled session"; (5) no termination clause; (6) the prize claim window, now three months from the end date, while Agreement §9, Terms §5 and the summaries in `src/lib/reference/legal.ts` say twelve; (7) chargebacks, which the organizer now bears (§8 claw-back, §12 withholding payouts, PR #923). #592 has shipped: a date change offers each paid player a full refund within 7 days, so the Terms should say that. #914 (#670) has merged, so the edits land in the versioned files under `src/components/legal/versions/`. An Agreement re-date needs a migration, and every organization re-accepts. |
| #129 | Smoke test the full flow with a real (small) payment | Final gate after #123. |
| #128 | Onboard 1–2 organizers: help them list their first real tournament | |

#946 (console errors titled `ConsoleError: <message>` and grouped by message, PR #1024), #757
(PostHog through the site's own `/relay`, PR #1023) and #647 (Search Console runbook
`docs/wiki/search-console.md`, PR #1022) are closed. All three are on `staging` and not released yet.

### Still to do by hand

- **Search Console (#647):** add a **Domain** property for `mychesstour.com` with the shared ops
  Google account, add its `google-site-verification` TXT record in Cloudflare DNS, verify, and
  list the record in `infrastructure.md`. At launch, submit `https://www.mychesstour.com/sitemap.xml`.
- **Sentry source maps (#946 item 4):** frames are still minified. Local builds produce maps that
  match, but the artifact Sentry holds for a debug ID is a different file. Look up debug ID
  `8ccac72b-a14f-441f-a66a-968729a352d6` under **Settings → Projects → my-chess-tour → Source
  Maps → Artifact Bundles** to see which release uploaded it. A local `build:vinext` with the real
  `.env.staging` token is a likely cause.
- **Leaked password protection (#952):** turn it on in Supabase Auth on both projects. It needs the
  Pro plan.
- **Production `waitlist` (#949):** confirm RLS is on and `anon` / `authenticated` hold INSERT only.
- **Native speaker and lawyer review of the BM text** (see [compliance](#compliance)).

### Database schema (from #861)

Done in three rounds on 2026-12-13 and 2026-12-14. Each round was released and then flattened into
`001`–`007` (PRs #985, #999, #1017). The schema rules they apply are in `docs/wiki/database-migrations.md` (#953):
- two-way status CHECKs
- enums for codes
- ids sized to their table, and no surrogate key where a natural one exists
- `created_at` immutable
- admin RLS SELECT only
- ISO country and currency codes, and E.164 phone numbers
- fixed-shape jsonb becomes columns
- reads through the session client

Round 1, tables (`v0.18.2-beta`):
- #949 (production waitlist insert-only, PR #950 on `master`)
- #951 (client writes revoked on every public table, PR #971)
- #952 (function privileges, PR #972). **Still by hand:** turn on leaked password protection in Supabase Auth, which needs the Pro plan.
- #953 (schema constraints, PR #983)
- #954 (ISO country codes, PR #975)
- #955 (sized ids, natural keys, PR #978)
- #956 (typed jsonb columns, PR #976)
- #957 (CHIP ids off the ledger, PR #974)
- #958 (dead columns, PR #973)
- #960 (role scope and single owner, PR #979)
- #961 (invitation `last_sent_at`, mailbox matching, PR #981)
- #962 (audit for names, holds and choices, PR #982)
- #963 (avatar paths, PR #977)
- #964 (age-out email retry, PR #970)
- #965 (guardianship tables in account deletion, PR #984)
- #968 (claimed accounts verified, PR #969)

Round 2, column by column (`v0.18.3-beta`):
- #988 (draft fields NULL until set, dates checked at the venue, PR #996)
- #989 (refund review columns dropped, PR #994)
- #990 (duplicate timestamps on payouts and prize awards dropped, PR #993)
- #991 (organizer repayments as adjustment ledger rows, PR #995)
- #992 (the remaining CHECKs, PR #997)

Round 3, functions (`v0.18.4-beta`):
- #1000 (`users` holds accounts only, and dependents are player profiles, PR #1008, ADR 0036)
- #1001 (generated `users.email_canonical`, PR #1009)
- #1002 (actors checked in the database, shared date and email rules, PR #1010)
- #1003 (seat held until the attempt's `due_at`, late payments settled, PR #1011)
- #1004 (late paid sends booked, full payouts only after the end, PR #1013)
- #1005 (FIDE and MCF ratings by month, PR #1014)

Staging was reset after the last flatten. #959, #966, #967 and #1007 are in phase 3, and #1006 is
in [money-out hardening](#money-out-hardening).

#652 (sitemap, PR #911) is closed: `/sitemap.xml` lists the static pages and listed tournaments
in `/en` and `/ms` with `hreflang` alternates.
#290 (waitlist email) is closed. It went out for the beta, not at launch, so the `waitlist`
table still has its rows. Decide at launch whether to email the list again for production, then
drop the table. Since PR #985 the migrations no longer create it, so dropping it is a by-hand step
in production.
#696 (reset and flatten migrations) is closed. PostHog analytics (#126) replaced the Umami item and
has shipped; production still needs its key set. #299 (Supabase SMTP) is closed as not planned.
#836 (Workers Logs, Traces and Issues, PR #843) and #679 (infra alerts to
`ops@mychesstour.com`) are closed.

### Platform commission (shipped)

#850 and all its sub-issues are closed and released in `v0.14.0-beta`. Players now pay
exactly the entry fee. MCT deducts 8% from the organizer's revenue, rounded down to the sen
(RM25.01 gives RM2.00). Rates can have up to 2 decimal places, and only one change can be pending
at a time. Increases take effect at least 4 weeks after they're scheduled, reductions can take
effect at any time, and organizers are emailed about every change. A tournament's rate is fixed
when it's published, including into `pending_funding`. On an approved cancellation, MCT gives up
its commission along with the organizer's revenue.

- #851 (database: 8%, always borne by the organizer, PR #870) and #852 (checkout without the
  Processing Fee line, PR #871)
- #856 (commission schedule with the rate fixed at publish, PR #872), #857 (admin dashboard, PR
  #873) and #858 (rate-change emails, PR #874)
- #853 (the wizard shows the 8% deducted, PR #875)
- #854 (Organizer Agreement and legal summaries, PR #880). The Agreement was re-dated 2026-12-07
  as its first version. #893 then bumped it to 2026-12-09 for the BM version and the
  English-prevails clause, so every organization re-accepts it.
- #855 (payment, refund and editing wiki pages, PR #881)

### Tournament results (shipped)

All three closed and released in `v0.15.0-beta`. Every tournament with declared prizes, money or
not, has a Winners section on its manage page from the last day of play, editable for 30 days.
Organizer-paid and non-money prizes go to `tournament_winners` with no admin review. Platform
money prizes keep their winners in `prize_awards` (admin review → CHIP Send). The daily payout
cron emails owners and admins the day after the last day of play, then again a week later if
winners are still missing, and the dashboard lists them under "Winners to enter". The public
Winners tab shows platform money prizes only once approved.

- #831 (enter the winners, PR #885), #832 (reminders, PR #886) and #833 (public Winners tab,
  PR #887)
- Tester report #901 (duplicate winner, PR #941 open) is in [phase 1](#1-staging-pre-launch).

### Marketing and branding

| # | Issue | Notes |
|---|---|---|
| #884 | Show the MY Chess Tour logo as the sender avatar on Zoho email | Recipients see initials. A BIMI record exists, but its logo URL redirects, the SVG isn't Tiny PS and it's the old logo. Gmail and Apple also need a VMC or CMC certificate. Quick wins: Zoho and Google profile photos for each address. #882 (new logo) has shipped, so the artwork is ready. |

#882 (new logo with a dark-mode variant; staging PR #889, production favicon PR #910) and #883
(company name and SSM number in the footer, PR #890) are closed. The `master` waitlist page has
no footer, so #883 only changed `staging`. #764 (production landing page), #792 (profile picture
graphic), #782 (Facebook), #783 (Instagram), #784 (LinkedIn) and #801 (footer Instagram link)
are closed.

### Compliance

| # | Issue | Notes |
|---|---|---|
| #383 | Compliance: CHIP Send Review — 7. Supporting Documents / Materials | The last open section of the CHIP Send review, which gates production payouts and prizes, and #123. Flows for onboarding, KYB, payment collection and payouts, screenshots or recordings, and the Terms and Organizer Agreement. Most of it can come from `docs/wiki/` (payment, payout and prize flows) and the legal pages. |

#670 (every published legal version readable at its own URL, PR #914, ADR 0034) is closed. Each
version's text is kept under `src/components/legal/versions/`. Superseded versions are served at
`/terms/<version>` and the like, `noindex`, with an in-force banner, and a test fails if a
history entry has no text. The accepted version links to its text from AgreementGate,
organization settings and admin payout review. Before launch, a re-date still renames the
version folder; nothing is archived.
#668 (prize claim deadline, PR #912) and #669 (verification-document retention, PR #913) are
closed. PR #919 then shortened the window from 12 months to three, dated from the tournament's
end date in the venue's timezone. Awards unclaimed by then are forfeited by the daily payout
run, and the money goes back to the funders automatically with the leftover pool (#610).
Verification documents are purged 51 weeks after the partnership ends (daily job at 03:30 UTC,
runbook `docs/wiki/organization-offboarding.md`). Until there's a termination feature, ops
records an approved organizer's end with `end_organization_partnership()`.
#377–#382 (CHIP Send review sections 1–6) are answered and closed. #551 (what CHIP Send
verification checks) is closed: it checks the number only, and #374 added holder-name matching.

#452 (dual language) has shipped in `v0.16.0-beta` (#892–#899). Every public, player and
organizer page is under `/en` or `/ms`, while `/api/*` and `/admin/*` have no prefix and admin
stays English. Signed-in users keep their language in `users.locale`. API errors follow the
request's locale, and emails follow the recipient's. **Still to do by hand before production:**
a native speaker reviews the BM UI and email text, and a lawyer reviews the BM Privacy Policy,
Terms and Organizer Agreement. Neither has an issue yet.

### Money-out hardening

| # | Issue | Notes |
|---|---|---|
| #687 | Update CHIP interfaces and document the rate limits | #685 did most of the webhook and status work. What's left is the interfaces and rate limits. PR #925 added `getChipBankAccount` and its row in `chip-api.md`. |
| #1006 | Design refunds for a registration paid twice | A registration can be paid on a superseded checkout attempt and again on the newer one. Since #1003, `settle_checkout_attempt` reports it as `duplicate_payment` and alerts the admins, but `uniq_refund_per_registration` leaves no way to book a refund of the extra line. Decide between a refund keyed by payment line and a separate duplicate-refund path through the refund sweep, then record it in `payment-flow.md`. Until it's built, an admin refunds the extra line in the CHIP dashboard. Check how #498's dashboard-refund matching books that refund before real money moves. |

The money-out stack shipped in `v0.17.0-beta` (PRs #919–#926):
- #610 (PR #919): unawarded prize pool money goes back to its funders pro rata, as CHIP partial
  refunds on their purchases. Returns are queued on an approved cancellation and by the daily
  payout run, and sent by the 5-minute refund sweep. `/admin/prize-returns` can retry or record a
  return made another way. The same PR set the prize claim window to three months from the end
  date.
- #612 (PR #920): a tournament awaiting prize funding emails its organization once, 7 days before
  the registration deadline, and shows a banner. On its start date at the venue it's
  auto-cancelled, and anything paid in goes back through #610.
- #498 (PR #921): a refund made in the CHIP dashboard is booked automatically when it matches whole
  registration lines (`reason = 'chip_dashboard'`), and admins are emailed. A partial refund books
  nothing and alerts the admins. The registration stays confirmed.
- #915 (PR #922): a tournament can have any number of automatic payouts, never two in progress, so
  the rest of a balance is paid by the next daily run or by an admin.
- #916 (PR #923): the organizer bears chargebacks. One is booked like a refund, an open chargeback
  blocks payouts, and after a payout it shows as a repayable shortfall. The registration stays
  confirmed and is flagged. Admins close a lost one at `/admin/chargebacks`.
- #552 (PR #924): the daily payout run emails admins when the CHIP Send balance is below 20
  verifications plus everything waiting to be sent. Who watches the production balance is still
  an ops decision.
- #553 (PR #925): a pending bank account CHIP already has is looked up with
  `GET /send/bank_accounts/{id}` instead of being registered again.
- #554 (PR #926): `/admin/bank-accounts` lists every approved organization whose account isn't
  verified, with a Register / Check with CHIP button.

#611 (withdrawing a prize award awaiting review, PR #743) and #495 (CHIP `payment.refunded`
shapes confirmed in the sandbox, PR #866) are closed. #509 and #510 are closed as not planned
under the refund policy.

### Integrity, security & quality

| # | Issue | Notes |
|---|---|---|
| #471 | Add end-to-end tests on critical and high risk flows | |
| #918 | Add integration tests that run routes and services against a real local database | The layer between the mocked unit tests and the SQL tests: route handlers and services run against a local Supabase stack, outside services (CHIP, email, Sentry, PostHog, GitHub, Lichess) are faked, and each test checks the rows, `audit_logs` and the payments ledger. Bugs like #756's ambiguous embed get past both existing layers. Checkout and cancellation refunds come first, so it's worth having before real money moves. A new CI job runs it on every PR to `staging`. |

#470 (audit attribution), #286 (plus signs in email addresses) and #781 (unique FIDE and MCF IDs,
PR #806) are closed.

### UX polish

| # | Issue | Notes |
|---|---|---|
| #358 | Add info tooltip to Pending card in organiser tournament view | |
| #847 | [User report] Invitations to existing accounts are only reachable by email | Reported on `/helper-invitations/[token]` at v0.12.4 (`BR-2C5CAF0D`). Show pending helper and organization-member invitations to the signed-in invitee in the app, so a lost or unsent email (#846) doesn't strand them. Not a staging gate while the email link and the Send again button work. |

#791 (email template review, PR #837), #191 (name field examples), #780 (gender icon colours, PR
#804), #671 (deferred bank details on the organization application), #672 (organization name
checked as it's typed), #361 (Manage button feedback) and #849 (payer, date and venue on the CHIP
receipt, PR #863) are closed.

---

## 3. Production post-launch

Each of these has a workable interim (manual process, Supabase dashboard, or simply not needed yet).

### Features

| # | Issue | Interim / notes |
|---|---|---|
| #91 | Registration stats tab with stats row and breakdown by fee tier | |
| #110 | Admin transactions page: list + stats API, search, and CHIP references | Use the Supabase and CHIP dashboards. |
| #584 | Let a nominee withdraw an accepted payout nomination | |
| #676 | Allow organizer to delete organization | Support handles it. |
| #467 | Cron job for MCF ratings | Overlaps #1007, and its description is empty. Fold it into #1007 or close it as a duplicate. |
| #1007 | Import MCF national ratings | `mcf_ratings` (#1005) starts empty. Pick a source and a writer: an admin upload of MCF's monthly list (CSV, upserting `(mcf_id, month)`) or a monthly sync. Match on `player_profiles.mcf_id`, and decide whether it needs a name check as FIDE has. Until then, the national rating is blank. |
| #929 | Show release notes in Bahasa Malaysia on /ms | `/ms/changelogs` and the What's New dialog show the English release body; only their labels are translated. |
| #959 | Let an organization owner transfer ownership | Support edits the memberships by hand. #960's one-owner trigger is in, so an owner's account can't be deleted until ownership moves. The deletion runbook needs this flow or a by-hand swap in one transaction. |
| #967 | Admin page to view account claims | Read `account_claims` in the Supabase dashboard (server-only after #955). |

#592 (reschedule after players have paid, PR #931), #524 (tournament schedules, PR #932) and #620
(archived tournaments page at `/tournaments/archived`, `noindex`, PR #933) shipped in
`v0.18.0-beta`. #582 (re-apply after rejection) has shipped as amend-and-resubmit. #504 and #505 are closed as
duplicates of #705 (phase 1). #506 moved to phase 1 and has shipped (PR #860). #509
(player-initiated refunds) and #510 (organizer refund and cancel-registration actions) are
closed as not planned under the refund policy (snapshot note above), and #590 (registration
waiting list) is closed as not planned. #581 (tournament reminder emails) and #117 (empty-state
illustrations) are closed as not planned too.

### Infrastructure & compliance

| # | Issue | Interim / notes |
|---|---|---|
| #525 | LHDN MyInvois e-invoicing for commission and payouts | Check that revenue stays under the exemption threshold, and revisit as volume grows. |
| #648 | Integrate Microsoft Clarity for UX research and analysis | Sentry Session Replay (#943) now records sessions that hit an error, fully masked. Decide whether Clarity's all-session UX recording is still wanted. If it is, it needs its own privacy-policy wording and masking. |

#943 (Sentry Session Replay, errors only and fully masked, PR #1018), #944 (Sentry Tracing, PR
#1019) and #945 (Sentry Application Metrics, PR #1020) shipped in `v0.18.5-beta`, with the Privacy
Policy re-dated to cover them. #507 (audit log retention) has shipped. #342 (Redis cache for participant counts) is closed as
not planned. #243 (email provider) shipped in the [server migration](#0-server-migration) on
Cloudflare Email Service.

### Refactoring / housekeeping

| # | Issue | Interim / notes |
|---|---|---|
| #279 | Refactor UI using shadcn | |
| #966 | Read user-scoped data through the session client | Move user-scoped reads off `supabaseAdmin` (guardianship, organization bank accounts, my invitations). The public Winners tab gets a narrow `public_tournament_winners` RPC. RLS already guards the tables, so the admin-client reads are safe in the meantime, just broader than needed. |

#930 (docs refresh, PR #937) is closed: the README, runbooks and wiki now match the Workers
and the code, ADRs have dated update notes, and `mvp.md` and `launch-readiness.md` are deleted.
#482 (permission keys) is closed as not planned. #678 (unused getCurrentUser accessor), #677
(Supabase clients typed with the generated database types, PR #879) and #766 (the FIDE lookup's user agent names the release, PR #876) have shipped.
