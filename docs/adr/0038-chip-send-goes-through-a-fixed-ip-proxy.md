# 0038. CHIP Send goes through a fixed-IP proxy

- Status: Accepted
- Date: 2026-12-25
- Issue: #1054

## Context

CHIP Send only answers IP addresses on its allowlist, in the sandbox as well
as production. Anything else gets a 403 with an empty body. The app runs on
Cloudflare Workers, which have no fixed outbound IP. Cloudflare's dedicated
egress IPs for Zero Trust are an add-on to its Enterprise plans.

Since #947 each request is signed with a secret over its method, path, query
and body, so whoever relays a request can read it but can't change it or make
a new one.

## Decision

Every CHIP Send request goes through a Caddy reverse proxy that we run on
Fly.io in Singapore, configured in `infra/chip-send-proxy`. `chipSendRequest`
(`src/services/chip/send.ts`) uses it when `CHIP_SEND_PROXY_URL` is set.

- **A reverse proxy, not a CONNECT proxy.** `fetch` on Workers can't use a
  forward proxy, so CONNECT would mean writing HTTP/1.1 by hand over
  `cloudflare:sockets` for every payout. TLS ends at our proxy instead, so it
  sees the API key and payout details, but not the signing secret.
- **Fly.io, not a VPS.** It gives an app a fixed outbound IP and leaves no
  operating system for us to patch.
- **One proxy for staging and production.** Each has its own token, and the
  token alone picks the CHIP host, so staging's can't reach production.
- **The proxy refuses with a 401.** The app reads that as "nothing was sent"
  and releases the claim. Most other 4xx fail a payout for good.
- **It connects over IPv4 only**, because that is the address CHIP lists.

## Consequences

- The proxy is a single point of failure for money going out, and a bad deploy
  of it stops staging and production together. Splitting them is a second
  deploy of the same folder.
- The proxy must pass on the path, query and body unchanged, or every
  signature fails.
- `CHIP_SEND_PROXY_URL` must stay an `https://` address: requests carry the API
  key.
- Fly.io handles recipients' bank details in transit, so the privacy policy has
  to name it (#917).
- Setup, checks and token changes are in
  [chip-send-proxy](../wiki/chip-send-proxy.md).
