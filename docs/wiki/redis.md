# Redis

Upstash Redis holds short-lived state: signup verification codes, the login lockout and the API rate-limit windows. Staging and production share **one database** for now, because the free plan limits how many we can have (#794). Two things keep them apart: every key starts with the environment, and each environment connects as its own ACL user that can only touch its own keys.

## Keys

Every key is built by `redisKey()` in `src/services/redis/redis.ts`, which puts `NEXT_PUBLIC_ENVIRONMENT` (`development`, `staging` or `production`) in front. Any other value, or none, stops the server at startup, so an unset environment can't quietly share keys with another one.

| Key                                                                   | Set in                               | Holds                               | Expires                                              |
| --------------------------------------------------------------------- | ------------------------------------ | ----------------------------------- | ---------------------------------------------------- |
| `<env>:verify:<email>`                                                | `src/services/redis/redis.ts`        | Signup verification code            | 15 minutes                                           |
| `<env>:resend-cooldown:<email>`                                       | `src/services/rate-limit/auth.ts`    | Code resend cooldown                | 15 minutes                                           |
| `<env>:verify-attempts:<email>`                                       | `src/services/rate-limit/auth.ts`    | Wrong-code counter                  | 15 minutes                                           |
| `<env>:login:attempts:<email>`, `<env>:login:lock:<email>`            | `src/services/rate-limit/auth.ts`    | Failed-login counter and lockout    | 15 minutes                                           |
| `<env>:ratelimit:<name>:user:<id>`, `:ip:<ip>`, `:signed-out-ip:<ip>` | `src/services/rate-limit/limiter.ts` | Per-user and per-IP request windows | The rule's window ([api-design.md](./api-design.md)) |

Emails are lowercased first. A new key goes through `redisKey()` too; a key built by hand would be shared between environments and refused by the ACL user.

## ACL users

ACL is enabled on the database. Each environment has its own user, limited to its own prefix, and dangerous commands (`FLUSHDB`, `FLUSHALL`, `KEYS`, `CONFIG`, …) are refused:

```text
ACL SETUSER staging on >STAGING_PASSWORD ~staging:* +@all -@dangerous
ACL SETUSER production on >PRODUCTION_PASSWORD ~production:* +@all -@dangerous
```

The app talks to Upstash over REST, so each user also needs a REST token:

```text
ACL RESTTOKEN staging STAGING_PASSWORD
ACL RESTTOKEN production PRODUCTION_PASSWORD
```

Put each token in that site's `UPSTASH_REDIS_REST_TOKEN` (a secret on each Worker, see the README's [Deployed values](../../README.md#deployed-values)). `UPSTASH_REDIS_REST_URL` is the same database URL on both. Local development uses the `staging` user's token with `NEXT_PUBLIC_ENVIRONMENT=development`. The default user's token is for the console only: no site, `.env` file or QA machine should hold it.

Run the commands in the Upstash console (database → CLI) as the default user. To check a user, connect with its token and try a key outside its prefix: the command should fail with `NOPERM`.

## What sharing still costs

- **One quota.** Both environments draw on the same 500K requests a month. If staging uses it up, production signup stops working (`signup` fails closed when Redis can't be reached). Watch usage in the Upstash console.
- **One region**, `ap-southeast-1`.
- The proper fix is a separate production database, on a paid plan or a separate account, once that's worth the cost. Then the prefix stays and the ACL users become optional.

## Changing the prefix

Keys under an old prefix are left behind and expire on their own, within the longest rate-limit window. Signup codes issued just before the deploy stop working, so those users have to ask for a new one. Deploy at a quiet time.
