# The CHIP Send proxy

CHIP Send only answers IP addresses on its allowlist, in the sandbox and in production. Cloudflare Workers have no fixed outbound IP, so every CHIP Send call goes through a small proxy on Fly.io that has one (#1054). Why it's built this way is in [ADR 0038](../adr/0038-chip-send-goes-through-a-fixed-ip-proxy.md).

Only CHIP Send uses it. CHIP Collect and every other outbound call go out directly, and CHIP's webhooks come straight to the app.

## How it works

The proxy is Caddy, configured in [`infra/chip-send-proxy`](../../infra/chip-send-proxy). Staging and production share one app, one machine and one IP address. The `X-Proxy-Token` header decides where a request goes:

| Token            | Forwarded to               |
| ---------------- | -------------------------- |
| Staging's        | `staging-api.chip-in.asia` |
| Production's     | `api.chip-in.asia`         |
| Missing or wrong | Nowhere: 401               |

- **Paths:** only `/api/send/*` and `/api/webhooks` (which registers our Send webhook) are forwarded. Any other path gets a 401.
- **What CHIP receives:** the method, path, query, body and CHIP's own headers as the app sent them, because the request's signature covers them. The proxy token and the headers that name the caller's IP are removed.
- **`GET /healthz`** answers 204 without a token.
- **Logs:** no access log. The error log leaves out request headers.

In the app, `chipSendRequest` (`src/services/chip/send.ts`) uses the proxy when `CHIP_SEND_PROXY_URL` is set, and then needs `CHIP_SEND_PROXY_TOKEN`. Without a proxy URL it calls CHIP directly.

## Set up

Needs a Fly.io account with a card, and [flyctl](https://fly.io/docs/flyctl/install/). Run everything from `infra/chip-send-proxy`.

1. **Create the app.** The name is public and unique across Fly.io. If it's taken, choose another and change it in `fly.toml`, `CHIP_SEND_PROXY_URL` in `cloudflare.config.ts`, `.env.example` and `chip_send.sh`.

   ```sh
   fly auth login
   fly apps create mychesstour-chip-send
   ```

2. **Make two tokens,** one per environment, with `openssl rand -hex 32`. The proxy refuses to start unless both are 64 hex digits and they differ.

   ```sh
   fly secrets set --stage STAGING_TOKEN=<staging token> PRODUCTION_TOKEN=<production token>
   ```

3. **Deploy one machine, and give the app its outbound IP.** The IP can take up to 10 minutes to apply.

   ```sh
   fly deploy --ha=false
   fly ips allocate-egress --region sin
   fly ips list
   ```

4. **Check the outbound IP.** This must print the egress IPv4 from `fly ips list`:

   ```sh
   fly ssh console -C "wget -qO- https://api.ipify.org"
   ```

5. **Send CHIP that IPv4** for the sandbox and for production. Not the IPv6: the proxy only connects over IPv4.
6. **Set `CHIP_SEND_PROXY_TOKEN`** with `npx cf workers secrets update` or in the dashboard: staging's token on the staging Worker and its **Previews Base**, production's on the production Worker. Do this before merging a change that declares the secret, or the next deploy fails ([releases.md](./releases.md)).
7. **Record the IP** in [infrastructure.md](./infrastructure.md).

## Check it

```sh
P=https://mychesstour-chip-send.fly.dev
curl -s -o /dev/null -w '%{http_code}\n' $P/healthz                      # 204
curl -s -o /dev/null -w '%{http_code}\n' $P/api/send/accounts            # 401: no token
```

Then `source chip_send.sh`, enter the sandbox key, secret and staging's proxy token, and run `chip_send GET /send/accounts`:

| Answer                    | Meaning                                   |
| ------------------------- | ----------------------------------------- |
| 200                       | Working                                   |
| 401, empty body           | The proxy refused the token               |
| 401 or 400 with a message | CHIP refused the key or the signature     |
| 403, empty body           | CHIP doesn't allow the proxy's IP address |
| 502                       | The proxy couldn't reach CHIP             |

## Run it

- **Uptime:** point a monitor at `/healthz` (#572). While the proxy is down no money goes out. Payouts and prizes whose balance check fails stay pending for the next daily run.
- **Changes** reach staging and production together, so deploy them outside the daily payout run (09:00 MYT), then repeat the checks above. The IP address survives deploys and restarts.
- **Changing a token:** set the new one with `fly secrets set`, which restarts the proxy, then on the Worker. That environment's calls get a 401 in between, which the app retries later.
- **At launch,** add a second machine so that one failing doesn't stop payouts: `fly scale count 2 --region sin`. It shares the IP address.
- **To give production its own proxy,** deploy the same folder under a second app name, send CHIP its IP address, and set `CHIP_SEND_PROXY_URL` per target in `cloudflare.config.ts`.

## Local development

The sandbox refuses your own IP address too. Set `CHIP_SEND_PROXY_URL` and staging's `CHIP_SEND_PROXY_TOKEN` in `.env.local`.
