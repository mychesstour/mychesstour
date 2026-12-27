---
name: chip-send
description: Use this skill whenever the user wants to integrate the CHIP Send (chip-in.asia) payouts API into their application. Trigger this skill for tasks involving listing accounts, registering recipient bank accounts, requesting budget allocations, creating send instructions, configuring webhooks, or troubleshooting the signed-header auth scheme (Authorization, epoch, nonce and an HMAC-SHA512 checksum version 2). This skill covers backend API integration in a language-agnostic way.
---

# CHIP Send — Backend Integration Skill

CHIP Send (chip-in.asia) is the payouts arm of the CHIP platform: it lets
a registered merchant send MYR funds to recipient bank accounts
programmatically, with a four-step flow (check balance → allocate budget
→ register recipient → send).

> **Always integrate from the server side.** CHIP Send, like CHIP Collect,
> does not enable CORS. Never expose your API Secret to the
> browser/client — the secret is used to compute per-request checksums
> and must stay on your server.

---

## 📐 API Schema — Fetch, Don't Remember

The authoritative source of truth for every endpoint is the CHIP Send
OpenAPI spec:

- **OpenAPI YAML:** https://docs.chip-in.asia/openapi/chip-send.yaml
- **Rendered reference:** https://docs.chip-in.asia/chip-send/api-reference/introduction

**Do not hardcode endpoint paths in your integration code.** When you
need an endpoint:

1. Fetch the spec (or the rendered reference) and copy the path
   verbatim.
2. If a path you "remember" isn't in the spec, the spec wins —
   your memory is wrong.
3. If you build a client library, generate it from the spec rather
   than writing paths by hand.

The endpoints referenced in this file (Accounts, Send Limits, Bank
Accounts, Send Instructions) are kept here as **worked examples**,
not as the canonical list. Always cross-check the spec.

---

## Quick Reference

| Item | Value |
|---|---|
| Base URL (sandbox) | `https://staging-api.chip-in.asia/api` |
| Base URL (production) | `https://api.chip-in.asia/api` |
| Auth header 1 | `Authorization: Bearer <API Key>` |
| Auth header 2 | `epoch: <unix seconds, at most 120 s old or 60 s ahead>` |
| Auth header 3 | `checksum-version: 2` |
| Auth header 4 | `nonce: <16–64 of A-Z a-z 0-9 _ -, new on every request>` |
| Auth header 5 | `checksum: HEX( HMAC_SHA512( api_secret, signing string ) )`, see **How to compute the checksum** |
| Content-Type | `application/json` |
| OpenAPI spec | https://docs.chip-in.asia/openapi/chip-send.yaml |
| Docs | https://docs.chip-in.asia/chip-send/api-reference/introduction |
| Portal | https://portal.chip-in.asia/control/settings/applications |

---

## Prerequisites

Unlike CHIP Collect (self-serve in the portal), CHIP Send requires
**admin setup** before any integration can begin. The merchant's CHIP
Account Manager must be contacted with:

1. A **primary email address** for the Send account.
2. The **email addresses of every required approver**. If two
   approvals are required for budget allocations, both email
   addresses must be provided.

Two credentials are issued to the merchant:

| Credential | Where it goes | What it does |
|---|---|---|
| **API Key** | `Authorization: Bearer <API Key>` header | Identifies the merchant. Sent on every request. |
| **API Secret** | Never sent over the network. Used only for signing. | Computes the per-request checksum. Must be stored securely, like a password. |

The API Key and the `api_key` value used inside the checksum string
are the **same value**. The API Secret is **never** transmitted — it
only lives on the merchant's server.

Both credentials are available in the merchant portal at
[CHIP Control → Settings → Applications](https://portal.chip-in.asia/control/settings/applications).

---

## How Authentication Works

Every request must include five headers and be signed with **checksum
version 2**. CHIP still accepts the legacy version 1 checksum
(`HMAC_SHA512(secret, "<epoch><api_key>")`, no `checksum-version`
header) while existing integrations migrate, but it must not be used
for anything new: it signs neither the request nor a nonce, so a
captured checksum can be replayed on a different request.

| Header | Value |
|---|---|
| `Authorization` | `Bearer <API Key>` |
| `epoch` | Current Unix timestamp in seconds (e.g. `1796223638`) |
| `checksum-version` | `2` |
| `nonce` | 16–64 characters from `A-Z a-z 0-9 _ -`, new on every request |
| `checksum` | Lowercase hex HMAC-SHA512 of the signing string, keyed with the API Secret |

**Clock skew:** the `epoch` value must be close to the server's clock.
A request is rejected as `401 Epoch Timeout` when `epoch` is more than
**120 seconds in the past**, and as `400 Invalid Epoch` when it is more
than **60 seconds in the future**. The merchant's server clock must be
synchronised (NTP, chrony, or your cloud provider's time service).

**Nonce:** a nonce can be used once per API Key inside the epoch
window. A repeated one gets `400 Checksum already used`, so generate a
new nonce (and epoch) for every attempt, including retries.

### How to compute the checksum

The signing string is **seven lines joined with `\n`, with no trailing
newline**:

```
v2
<METHOD, upper case>
<path and query after the host, including /api>
<SHA-256 of the exact body bytes, lowercase hex>
<epoch>
<nonce>
<API Key>
```

- The path is everything after the host, so it includes the `/api`
  prefix from the base URL and any query string, e.g.
  `/api/send/send_instructions?limit=10`.
- The body hash is over the **exact bytes sent**. Serialise the body
  once, sign that string, and send the same string; never re-serialise
  or reformat after signing. An empty body (every `GET`) hashes to
  `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
- The epoch, nonce and API Key are the same values as in the headers.

```
checksum = HEX( HMAC_SHA512( key = API Secret, message = signing_string ) )
```

**Worked example** from CHIP's docs. Use it as a unit-test fixture
before sending any real request:

| Input | Value |
|---|---|
| API Key | `e0645c9e-fcf2-4f29-a327-202f7ed3d969` |
| API Secret | `a118729e-4243-4145-83b3-0b8cb213fe8e` |
| epoch | `1796223638` |
| nonce | `abcdefghijklmnop1234` |
| Request | `POST /api/send/send_instructions` |
| Body | `{"amount":10,"reference":"INV-001"}` |
| Body SHA-256 | `6700d0446005f2f58beddd93d760a5b2ea68694068bf6fdedfdab4aa501260df` |

Expected checksum:

```
1f0a633e903160a1c50b277a7f6cdcabcda0286dfbe2be19c71fc0b1a108cb3cc7d286f89d043c34d270763b5e75c52370d2b1c26e438f73358eeb94d8dc07f3
```

### Language examples

**Node.js**:
```js
const crypto = require('crypto');

const apiKey = process.env.CHIP_API_KEY;
const apiSecret = process.env.CHIP_API_SECRET;

function signedHeaders(method, url, body) {
  const epoch = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(16).toString('hex');
  const { pathname, search } = new URL(url);
  const signingString = [
    'v2',
    method.toUpperCase(),
    pathname + search,
    crypto.createHash('sha256').update(body).digest('hex'),
    epoch,
    nonce,
    apiKey,
  ].join('\n');
  const checksum = crypto
    .createHmac('sha512', apiSecret)
    .update(signingString)
    .digest('hex');
  return {
    'Authorization': `Bearer ${apiKey}`,
    'epoch': epoch,
    'checksum-version': '2',
    'nonce': nonce,
    'checksum': checksum,
    'Content-Type': 'application/json',
  };
}

// Serialise once and send exactly what was signed:
//   const body = JSON.stringify(payload);   // '' for GET
//   fetch(url, { method, headers: signedHeaders(method, url, body), body: body || undefined });
```

**Python**:
```python
import hashlib, hmac, os, secrets, time
from urllib.parse import urlsplit

api_key = os.getenv("CHIP_API_KEY")
api_secret = os.getenv("CHIP_API_SECRET")

def signed_headers(method, url, body: bytes):
    epoch = str(int(time.time()))
    nonce = secrets.token_hex(16)
    parts = urlsplit(url)
    path = parts.path + (f"?{parts.query}" if parts.query else "")
    signing_string = "\n".join([
        "v2", method.upper(), path,
        hashlib.sha256(body).hexdigest(), epoch, nonce, api_key,
    ])
    checksum = hmac.new(api_secret.encode(), signing_string.encode(), hashlib.sha512).hexdigest()
    return {
        "Authorization": f"Bearer {api_key}",
        "epoch": epoch,
        "checksum-version": "2",
        "nonce": nonce,
        "checksum": checksum,
        "Content-Type": "application/json",
    }
```

**PHP**:
```php
<?php
function signedHeaders(string $method, string $url, string $body): array {
    $apiKey = getenv('CHIP_API_KEY');
    $apiSecret = getenv('CHIP_API_SECRET');
    $epoch = (string) time();
    $nonce = bin2hex(random_bytes(16));
    $parts = parse_url($url);
    $path = $parts['path'] . (isset($parts['query']) ? '?' . $parts['query'] : '');
    $signingString = implode("\n", [
        'v2', strtoupper($method), $path,
        hash('sha256', $body), $epoch, $nonce, $apiKey,
    ]);
    return [
        "Authorization: Bearer $apiKey",
        "epoch: $epoch",
        'checksum-version: 2',
        "nonce: $nonce",
        'checksum: ' . hash_hmac('sha512', $signingString, $apiSecret),
        'Content-Type: application/json',
    ];
}
```

> ⚠️ **Sign every request afresh.** Each request needs a new `epoch`,
> a new `nonce` and a checksum over its own method, path and body. A
> common integration bug is computing the checksum once and reusing
> it: the server refuses a reused nonce, and a checksum over a
> different path or body fails as `400 Invalid Checksum`.

---

## Step 1 — Generate `.env` and a Test Script

Generate these two files in the project root:

`.env` (must never be committed):
```
# .env
# CHIP Send API credentials
# Get these from https://portal.chip-in.asia/control → Settings → Applications
# ⚠️ Never commit this file. Make sure .env is in your .gitignore.

CHIP_API_KEY=
CHIP_API_SECRET=
```

`.env.example` (safe to commit):
```
# .env.example
# Copy to .env and fill in your credentials from https://portal.chip-in.asia
CHIP_API_KEY=your_api_key_here
CHIP_API_SECRET=your_api_secret_here
```

**Generate a smoke-test script.** This verifies your signed-header
auth works end-to-end before wiring up the full payout flow.

**Node.js** — save as `test-chip-send.js`:
```js
require('dotenv').config();
const crypto = require('crypto');

const apiKey = process.env.CHIP_API_KEY;
const apiSecret = process.env.CHIP_API_SECRET;
const url = 'https://staging-api.chip-in.asia/api/send/accounts';
const epoch = Math.floor(Date.now() / 1000).toString();
const nonce = crypto.randomBytes(16).toString('hex');
const signingString = [
  'v2', 'GET', new URL(url).pathname,
  crypto.createHash('sha256').update('').digest('hex'),
  epoch, nonce, apiKey,
].join('\n');
const checksum = crypto.createHmac('sha512', apiSecret).update(signingString).digest('hex');

fetch(url, {
  headers: {
    'Authorization': `Bearer ${apiKey}`,
    'epoch': epoch,
    'checksum-version': '2',
    'nonce': nonce,
    'checksum': checksum,
  },
})
  .then(async (res) => {
    const text = await res.text();
    console.log(`\nHTTP ${res.status}`);
    if (res.ok) console.log('✅ CHIP Send auth is working!');
    else console.error('❌ Something went wrong:');
    console.log(text);
  })
  .catch((e) => console.error('❌ Request failed:', e.message));
```

**Python** — save as `test_chip_send.py`:
```python
import os, hmac, hashlib, secrets, time, urllib.request
from dotenv import load_dotenv
load_dotenv()

api_key = os.getenv("CHIP_API_KEY")
api_secret = os.getenv("CHIP_API_SECRET")
epoch = str(int(time.time()))
nonce = secrets.token_hex(16)
signing_string = "\n".join([
    "v2", "GET", "/api/send/accounts",
    hashlib.sha256(b"").hexdigest(), epoch, nonce, api_key,
])
checksum = hmac.new(api_secret.encode(), signing_string.encode(), hashlib.sha512).hexdigest()

req = urllib.request.Request(
    "https://staging-api.chip-in.asia/api/send/accounts",
    headers={
        "Authorization": f"Bearer {api_key}",
        "epoch": epoch,
        "checksum-version": "2",
        "nonce": nonce,
        "checksum": checksum,
    }
)
try:
    with urllib.request.urlopen(req) as res:
        print("\n✅ CHIP Send auth is working!")
        print(res.read().decode())
except urllib.error.HTTPError as e:
    print(f"\n❌ HTTP {e.code}: {e.read().decode()}")
```

Run it: `node test-chip-send.js` or `python test_chip_send.py`. A
`200 OK` with an accounts payload confirms the signed-header auth
works. **Delete the test script before deploying to production.**

---

## Step 2 — The Four-Step Payout Flow

A complete payout consists of four steps. **Steps 1-2 happen once per
payout batch; steps 3-4 happen once per recipient.**

### Step 2.1 — Check the convertible balance

```
GET /api/send/accounts
```

Returns one account per currency. The key fields are:

- `current_balance` — the available balance for send instructions.
- `convertible_balance_from_statement` — additional balance unlocked
  from settled funds (resets daily in sandbox; real-time in production).

**Why this matters:** every send instruction reduces `current_balance`.
A `403 Forbidden` on a create-send-instruction call usually means
insufficient balance.

### Step 2.2 — Increase the send limit (allocate budget)

```
POST /api/send/send_limits
Content-Type: application/json

{
  "amount": 5000
}
```

The `amount` is in **MYR × 100** (so `5000` = RM 50.00, mirroring
CHIP Collect's cents convention). This call allocates additional
budget from `convertible_balance_from_statement` into
`current_balance`.

**Approval flow:** if your account requires approval, the request
generates an email to each approver. Once all required approvers
click **Approve** in the email, the new balance is reflected in the
accounts response.

You can re-send the approval email with:

```
POST /api/send/send_limits/{id}/resend_approval_requests
```

### Step 2.3 — Register a recipient bank account

```
POST /api/send/bank_accounts
Content-Type: application/json

{
  "account_number": "157380112229",
  "bank_code": "MBBEMYKL",
  "name": "Ahmad Razali",
  "reference": "VENDOR-EMP-001"
}
```

- `account_number` — the recipient's bank account number (no dashes
  or spaces).
- `bank_code` — the SWIFT/BIC code of the recipient's bank
  (e.g. `MBBEMYKL` for Maybank Malaysia).
- `name` — the recipient's name as it appears on the account.
- `reference` — **unique** value used to prevent duplicate
  submissions. Reuse it across retries.

Successful response returns a `bank_account_id` (an integer) and a
status (`verified` or `unverified`). Use that ID in step 2.4.

### Step 2.4 — Create a send instruction

```
POST /api/send/send_instructions
Content-Type: application/json

{
  "bank_account_id": 1,
  "amount": "100",
  "description": "Vendor payout for invoice INV-2024-0892",
  "email": "recipient@example.com",
  "reference": "INV-2024-0892",
  "send_recipient_receipt": true
}
```

- `bank_account_id` — the ID returned by step 2.3.
- `amount` — **string** in MYR × 100 (so `"100"` = RM 1.00).
  Note this differs from Send Limit's numeric `amount`.
- `description` — 1–140 chars, shown in the recipient receipt.
- `reference` — your internal ID for the payout (1–40 chars).
- `email` — recipient's email; receives the receipt if
  `send_recipient_receipt` is `true`.
- `send_recipient_receipt` — boolean, default `false`.

A `200 OK` with `state: "completed"` confirms the payout cleared.
The `receipt_url` field is the public receipt the recipient sees.

> ⚠️ **`amount` is a string, not a number.** This is the most common
> integration bug for Send. JSON numbers lose precision for large
> values; strings don't. Always send `"100"`, never `100`.

---

## Step 3 — Idempotency and the `reference` Field

The `reference` field on bank accounts, send limits, and send
instructions exists specifically to **prevent duplicate
submissions**. Use a deterministic value (e.g. your internal
invoice ID) so a retried call after a network error doesn't
create a second recipient or send a second payout.

| Resource | `reference` field | Behavior on retry |
|---|---|---|
| Bank Account | Optional, max 65535 chars | A duplicate `reference` returns the existing record. |
| Send Instruction | Required, 1–40 chars | A duplicate `reference` returns the existing payout, no double-spend. |

---

## Step 4 — Webhooks (recommended for production)

Register a webhook with `POST /api/webhooks`. All four fields are
required: `name`, `callback_url`, `email`, and one or more `event_hooks`.

| `event_hooks` value | Emitted when |
|---|---|
| `bank_account_status` | A recipient bank account's status changes (CHIP verifies the account) |
| `send_instruction_status` | A send instruction's status changes (CHIP processes it with the bank) |
| `budget_allocation_status` | A budget allocation's status changes — emitted when the approvers approve the increment |

```json
POST /api/webhooks
{
  "name": "Send Instruction Notifications",
  "callback_url": "https://api.merchant.example/webhooks/chip-send",
  "email": "ops@merchant.example",
  "event_hooks": ["send_instruction_status", "bank_account_status"]
}
```

`email` receives a notice when a delivery keeps failing, so use a mailbox
someone actually reads.

That enum is the complete list — there are no `send_instruction.created`
or `bank_account.verified` event names, and any other value is rejected.

Each delivery POSTs the affected resource (with its current `state`) to
your `callback_url`. The request also carries an `Event-Type` header with
the matching `event_hooks` value — handy for routing, but treat the
payload's own `state` as the source of truth rather than relying on the
header alone.

> Use webhooks as the **source of truth** for state transitions.
> Polling `GET /api/send/send_instructions/{id}` works but is rate-limited
> and stale by design (the list endpoint is cached for an hour).

---

## Step 5 — Webhook Signature Verification

CHIP Send webhook payloads are signed with **RSA PKCS#1 v1.5 over a
SHA-512 digest**, base64-encoded, using a **per-webhook public key**.
It is *not* HMAC, and it does *not* use your `api_secret` — the API
auth `checksum` scheme is a different thing entirely.

**Algorithm:**

| Property | Value |
|---|---|
| Header | `X-Signature` |
| Algorithm | `RSA` PKCS#1 v1.5 over a `SHA-512` digest |
| Encoding | **base64** of the raw signature bytes |
| Key | The `public_key` (PEM string) of **that webhook** — `GET /api/webhooks/{id}` |
| Signed payload | The **raw request body** as bytes (not the parsed JSON) |

Two things bite integrators here:

- **The verification key is per webhook.** `GET /api/webhooks` and
  `GET /api/webhooks/{id}` both return `public_key`; cache it by webhook id
  instead of fetching it per delivery. If a webhook is deleted and created
  again it gets a **new** key pair, so re-fetch rather than reuse the old
  PEM. There is no account-wide webhook key (the `/public_key/` endpoint
  belongs to CHIP Collect's success callbacks).
- **The digest is SHA-512.** Most crypto helpers default to SHA-256, and
  CHIP Collect's documented callback digest is SHA-256 — pass SHA-512
  explicitly or every verification fails.

**Verification logic (pseudocode):**

```
1. Read the raw request body as bytes — do NOT parse JSON first
2. Base64-decode the X-Signature header into signature bytes
3. Verify: RSA_PKCS1v1_5_SHA512_verify(public_key, body, signature)
4. If it fails -> return HTTP 200 but skip processing. Failed deliveries are
   retried (25 attempts over ~3 weeks — see the delivery protocol page), so a
   4xx just buys you retries you don't want.
```

**Node.js example:**

```js
const crypto = require('crypto');

// webhookPublicKeyPem: `public_key` from GET /api/webhooks/{id}
// signatureHeader:     the X-Signature header value
// rawBody:             Buffer of the exact bytes received, before JSON.parse
function verifySignature(rawBody, signatureHeader, webhookPublicKeyPem) {
  if (!signatureHeader) return false;
  return crypto.verify(
    'sha512',
    rawBody,
    { key: webhookPublicKeyPem, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(signatureHeader, 'base64')
  );
}
```

**Python example:**

```python
import base64
import binascii

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding


def chip_send_signature_valid(raw_body: bytes, signature_header: str, webhook_public_key_pem: str) -> bool:
    # A malformed key is a deployment error, not a failed verification: let it raise.
    public_key = serialization.load_pem_public_key(webhook_public_key_pem.encode())

    try:
        signature = base64.b64decode(signature_header, validate=True)
    except (binascii.Error, ValueError):
        return False

    try:
        public_key.verify(signature, raw_body, padding.PKCS1v15(), hashes.SHA512())
    except InvalidSignature:
        return False
    return True
```

> If your framework auto-parses the body (Express, FastAPI, etc.),
> you must capture the raw bytes **before** parsing. In Express,
> use `express.raw({ type: 'application/json' })` and call
> `JSON.parse(rawBody)` after verification. In FastAPI, read
> `await request.body()` before any Pydantic model parsing.

Canonical reference:
[Validating Webhooks](https://docs.chip-in.asia/chip-send/api-reference/webhooks/validation).

---

## Step 6 — Go Live Checklist

> 🧪 **Complete all sandbox testing before switching to live credentials.**

- [ ] `.env` created with sandbox API Key and Secret, added to `.gitignore`
- [ ] Test script returned `200 OK` from `/send/accounts`
- [ ] A full payout completed in sandbox (all four steps, ending
      in `state: "completed"`)
- [ ] Webhook signature verification tested with a test delivery
- [ ] Idempotency tested: re-sending the same `reference` did not
      create a duplicate
- [ ] Test script deleted before production deploy
- [ ] Server clock synchronised (NTP) — verify the `epoch` value
      stays within CHIP's window (120 s behind, 60 s ahead)
- [ ] Switch `.env` values to **production** credentials from
      [CHIP Control → Settings → Applications](https://portal.chip-in.asia/control/settings/applications)
- [ ] Switch base URL from `staging-api.chip-in.asia` to
      `api.chip-in.asia`
- [ ] No sensitive data in logs (especially the API Secret, which
      must never appear anywhere outside the server)

---

## Common Issues & Fixes

| Problem | Likely cause | Fix |
|---|---|---|
| `401 Epoch Timeout` / `400 Invalid Epoch` | `epoch` is more than 120 s old or more than 60 s ahead | NTP-sync the server; verify with `date +%s` against an NTP source |
| `400 Invalid Checksum` | One of the seven signing-string lines is wrong | Verify: (a) lines joined with `\n` and no trailing newline, (b) method upper case, (c) path includes `/api` and the query string, (d) body hash is over the exact bytes sent, (e) output is lowercase **hex** **SHA-512** |
| `400 Missing nonce header` / `400 Invalid nonce format` | `checksum-version: 2` sent without a usable nonce | Send 16–64 characters from `A-Z a-z 0-9 _ -` |
| `400 Checksum already used` | A nonce was sent twice | Generate a new nonce and epoch for every attempt, including retries |
| `401 Unauthorized` with auth error | `Authorization: Bearer <API Key>` header missing/malformed | Confirm header is present and the API Key is correct |
| `400 Bad Request` on a valid-looking payload | `epoch` or `checksum` header missing or has unexpected characters | All five headers required on every request |
| Works in Postman, fails from code | Checksum is being computed once and reused, or the body is re-serialised after signing | Sign every request afresh, and send the exact string that was signed |
| `403` with an empty body, on any call | The caller's IP address isn't on CHIP's allowlist (sandbox included) | Call from an allowed IP address; see `docs/wiki/chip-send-proxy.md` |
| `403 Forbidden` on create-send-instruction | Insufficient balance | Call `POST /send/send_limits` to allocate more, or wait for the existing allocation to be approved |
| Recipient never receives the email | `send_recipient_receipt` is `false`, or email went to spam | Set the field to `true`; verify the recipient's email address |
| `amount` field rejected as "must be string" | Sent a JSON number instead of a string | Send `"100"` (string) — Send requires string amounts to avoid float precision loss |

---

## Available SDKs & Plugins

| Type | Options |
|---|---|
| Libraries | See https://github.com/CHIPAsia for the current list. CHIP Send ships with raw-HTTP examples only at the moment. |
| Plugins | None at the moment. CHIP Send is payouts-only and used directly by merchant backends. |

If a ready-made SDK exists for the user's language, recommend it
over raw HTTP. Otherwise, use the language examples in
**How to compute the checksum** as the starting point.

---

## References

- API Docs: https://docs.chip-in.asia/chip-send/api-reference/introduction
- OpenAPI Spec: https://docs.chip-in.asia/openapi/chip-send.yaml
- Merchant Portal: https://portal.chip-in.asia/control/settings/applications
- GitHub: https://github.com/CHIPAsia
- Related skill (CHIP Collect): `npx -y github:CHIPAsia/skill`
