# 0035. Client IP comes from `cf-connecting-ip`

- Status: Accepted; supersedes the client-IP source in [0006](0006-rate-limiting.md)
- Date: 2026-12-10
- Issue: #934

## Context

[0006](0006-rate-limiting.md) took the client IP for per-IP rate limits only
from `x-nf-client-connection-ip`, Netlify's own record of the connection,
because on Netlify every other IP header was whatever the client sent. Since
#800 the app runs on Cloudflare Workers ([0030](0030-host-on-cloudflare-workers-with-vinext.md)),
which never send that header. `getClientIp` returned `null` on every
production request, so every per-IP limit was skipped and only the per-user
ones applied.

On Workers the roles flip. Cloudflare sets `cf-connecting-ip` on every request
that reaches the Worker, overwriting anything the client sent under that
name, so it is the trustworthy header now. `x-forwarded-for` and `x-real-ip`
are still client-controlled, and so is `x-nf-client-connection-ip`.

## Decision

`getClientIp` (`src/lib/http/request-ip.ts`) reads only `cf-connecting-ip`
(`PLATFORM_IP_HEADER`). Everything else in 0006 stands: without the header in
production it returns `null`, callers skip per-IP limits rather than share one
bucket, and it logs once per isolate. Outside production it still falls back
to `x-forwarded-for`, then `"local"`.

## Consequences

- Per-IP limits apply in production again.
- The header is only trustworthy because the Worker is reached through
  Cloudflare. Serving the app any other way (another host, or a proxy in front
  of the Worker that forwards client headers) means choosing that platform's
  trusted header and superseding this record.
- The once-per-isolate "no `cf-connecting-ip` header" error should never fire
  on real traffic. If it does, requests are reaching the Worker by a path that
  bypasses Cloudflare's edge, and per-IP limits are off until that's fixed.
