# 0031. Send email through Cloudflare Email Service

- Status: Proposed. It becomes Accepted once staging has sent every template
  through Cloudflare and they land in the inbox (#243).
- Date: 2026-12-04
- Issue: #243
- Update (2026-12-10): shipped in PR #837. Resend is no longer used and its
  DNS records are deleted; #934 covers its account and secrets. The inbox
  check for every template is on the beta run sheet (#673).

## Context

Every email the app sends went through Resend, including the auth emails (the
app builds the links with `auth.admin.generateLink` and sends them itself).
Resend's free plan has a low daily and monthly limit that launch traffic would
pass, and our Resend domain sat in Tokyo, away from everything else.

The app now runs on Cloudflare Workers (ADR 0030), and the `mychesstour.com`
zone is on Cloudflare DNS (#797), which Cloudflare Email Service requires.
Email Sending is in public beta on Workers Paid, which we already pay for:
3,000 emails a month are included, then $0.35 per 1,000. New accounts start on
a conservative daily quota that Cloudflare raises as the sending reputation
builds. It can be sent three ways:

- **A `send_email` Workers binding** (`env.EMAIL.send()`). No secret, but it
  only exists inside the Worker. `next dev`, `vitest` and any non-Workers host
  have no `cloudflare:workers` module, so every caller would need a second
  path for local development and tests.
- **The REST API** (`POST /accounts/{account_id}/email/sending/send`), with an
  API token that has the account's **Email Sending: Edit** permission. Plain
  `fetch`, so it works anywhere.
- **Authenticated SMTP** on `smtp.mx.cloudflare.net:465`, with the same kind
  of token as the password. Workers can't open raw SMTP connections, so it
  isn't for the app, but it is what Supabase Auth's custom SMTP setting (#299)
  can use.

## Decision

Send through the **REST API**.

- `src/services/email/transport.ts` exports `deliverEmail({ to, subject,
  html })`. It posts to the account's Email Sending endpoint with a 10-second
  timeout and resolves to `{ error }` rather than throwing, the shape the
  Resend client returned, so the senders in `email.ts` kept their structure
  and their exported signatures.
- Mail comes from `EMAIL_FROM_ADDRESS` under the display name "MY Chess Tour".
  Resend sent a bare address.
- A response counts as sent when Cloudflare reports `success: true` and the
  recipient isn't in `permanent_bounces` or `suppressed_recipients`. A queued
  recipient counts as sent. Anything else becomes an `error` with Cloudflare's
  error codes in its message, which the sender logs or throws as before.
- Configuration: `CLOUDFLARE_EMAIL_ACCOUNT_ID` and `EMAIL_FROM_ADDRESS` are
  plain values in `cloudflare.config.ts`; `CLOUDFLARE_EMAIL_API_TOKEN` is a
  Worker secret. The names avoid `CLOUDFLARE_ACCOUNT_ID` and
  `CLOUDFLARE_API_TOKEN`, which Wrangler and the `cf` CLI read from the
  environment, so a developer's `.env.local` can't redirect a deploy.
- Without all three values `deliverEmail` fails without calling Cloudflare,
  as a missing Resend key did.

## Consequences

- Local development sends real email when `.env.local` has a token, from the
  same code path as production. Leave the token empty to send nothing (each
  send then fails with a "isn't configured" error, which the senders log).
- The token is a credential that can send as `mychesstour.com`. Scope it to
  Email Sending on this account only, and rotate it like the other secrets.
- Delivery problems after acceptance (a soft bounce that later fails, a spam
  complaint) aren't reported back to the app. They show in the dashboard's
  Email Sending logs; Cloudflare's event subscriptions could feed them to us
  later.
- Moving to the binding later means changing `transport.ts` only, as long as
  local development and tests get a stand-in for it.
- Cloudflare doesn't say where it processes outbound email, so
  `docs/wiki/infrastructure.md` lists the region as unconfirmed.
