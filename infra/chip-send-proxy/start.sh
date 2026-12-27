#!/bin/sh
# An empty or malformed token would weaken the match in the Caddyfile, so the
# proxy doesn't start without two different 64-digit hex tokens.
set -eu

for name in STAGING_TOKEN PRODUCTION_TOKEN; do
	eval "value=\${$name:-}"
	case $value in *[!0-9a-f]*) value= ;; esac
	if [ ${#value} -ne 64 ]; then
		echo "$name must be 64 hex digits (openssl rand -hex 32)" >&2
		exit 1
	fi
done

if [ "$STAGING_TOKEN" = "$PRODUCTION_TOKEN" ]; then
	echo "STAGING_TOKEN and PRODUCTION_TOKEN must differ" >&2
	exit 1
fi

exec caddy run --config "${CADDYFILE:-/etc/caddy/Caddyfile}" --adapter caddyfile
