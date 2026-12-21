#!/bin/zsh
# Script Filter for the `isd` keyword. Alfred exports the workflow variables
# (isitdown_url, isitdown_token) as environment variables.
url="${isitdown_url:-http://localhost:3000}"
url="${url%/}"
query="$1"

tmp="$(mktemp -t isitdown)"
trap 'rm -f "$tmp"' EXIT

# The token goes to curl on stdin as a config line, never on the command line
# (where `ps` would show it). Without a token there is nothing to send.
if [[ -n "$isitdown_token" ]]; then
  code=$(printf 'header = "Authorization: Bearer %s"\n' "$isitdown_token" |
    curl -sS -m 8 -K - -H 'Accept: application/json' -o "$tmp" -w '%{http_code}' "$url/status" 2>/dev/null)
else
  code=$(curl -sS -m 8 -H 'Accept: application/json' -o "$tmp" -w '%{http_code}' "$url/status" 2>/dev/null)
fi
rc=$?

/usr/bin/osascript -l JavaScript ./filter.js "$rc" "${code:-0}" "$tmp" "$url" "$query"
