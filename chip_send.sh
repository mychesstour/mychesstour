# Usage: source chip_send.sh   (not `bash chip_send.sh` — the function and
# exports must land in your current shell), then e.g. `chip_send GET /send/accounts`.
export CHIP_SEND_API_URL=https://staging-api.chip-in.asia/api   # prod: https://api.chip-in.asia/api
read -rp  'CHIP Send API key: '    CHIP_SEND_API_KEY;    export CHIP_SEND_API_KEY
read -rsp 'CHIP Send API secret: ' CHIP_SEND_API_SECRET; export CHIP_SEND_API_SECRET; echo
# CHIP refuses IP addresses that aren't on its allowlist, so calls go through
# our proxy: docs/wiki/chip-send-proxy.md.
CHIP_SEND_PROXY_URL=https://mychesstour-chip-send.fly.dev
read -rsp 'Proxy token (empty to call CHIP directly): ' CHIP_SEND_PROXY_TOKEN; echo

# chip_send METHOD PATH [JSON_BODY]
# Signs with checksum version 2, like src/services/chip/send.ts: the signing
# string is v2, METHOD, path+query after the host, SHA-256 of the body, epoch,
# nonce and API key, one per line. The body is sent exactly as it was signed.
chip_send() {
  local epoch nonce checksum target=$CHIP_SEND_API_URL$2
  if [[ -n $CHIP_SEND_PROXY_TOKEN ]]; then
    target=$CHIP_SEND_PROXY_URL/${target#https://*/}
  fi
  epoch=$(date +%s)
  # `command node` bypasses Git Bash's `node` -> `winpty node.exe` alias, which
  # fails inside $( ) with "stdout is not a tty" and leaves the checksum empty.
  read -r nonce checksum < <(METHOD=$1 URL="$CHIP_SEND_API_URL$2" BODY=${3-} EPOCH=$epoch command node -e '
    const c = require("crypto"), e = process.env, u = new URL(e.URL);
    const nonce = c.randomBytes(16).toString("hex");
    const signing = ["v2", e.METHOD.toUpperCase(), u.pathname + u.search,
      c.createHash("sha256").update(e.BODY).digest("hex"), e.EPOCH, nonce,
      e.CHIP_SEND_API_KEY].join("\n");
    process.stdout.write(nonce + " " + c.createHmac("sha512", e.CHIP_SEND_API_SECRET).update(signing).digest("hex"));')
  [[ $checksum =~ ^[0-9a-f]{128}$ ]] || { echo "checksum not computed: '$checksum'" >&2; return 1; }
  curl -sS -X "$1" "$target" \
    ${CHIP_SEND_PROXY_TOKEN:+-H "X-Proxy-Token: $CHIP_SEND_PROXY_TOKEN"} \
    -H "Authorization: Bearer $CHIP_SEND_API_KEY" -H "epoch: $epoch" \
    -H "checksum-version: 2" -H "nonce: $nonce" -H "checksum: $checksum" \
    -H 'Content-Type: application/json' ${3:+--data-raw "$3"} -w '\nHTTP %{http_code}\n'
}

read -rp 'PR number: ' PR_NUMBER;
export PR_NUMBER;
: "${WORKERS_DEV_SUBDOMAIN:=$(gh variable get WORKERS_DEV_SUBDOMAIN 2>/dev/null)}"
[[ -n $WORKERS_DEV_SUBDOMAIN ]] || read -rp 'workers.dev subdomain (WORKERS_DEV_SUBDOMAIN): ' WORKERS_DEV_SUBDOMAIN;
export WORKERS_DEV_SUBDOMAIN;
chip_send POST /webhooks '{"name": "MCT Staging - Preview #'$PR_NUMBER'", "callback_url": "https://pr-'$PR_NUMBER'-staging.'$WORKERS_DEV_SUBDOMAIN'.workers.dev/api/v1/webhooks/chip/send", "email": "admin@mychesstour.com", "event_hooks": ["bank_account_status","send_instruction_status","budget_allocation_status"]}'
