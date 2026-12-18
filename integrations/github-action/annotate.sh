#!/bin/sh
# Marks a deploy on an IsItDown instance's charts (roadmap 7.5): one
# POST /annotations per provider named, or one fleet-wide marker when none is.
# Shared by the GitHub Action beside it and the GitLab CI example in the docs,
# so the two cannot disagree about what a deploy marker looks like.
#
# Needs curl and jq. Reads its input from the environment:
#   ISITDOWN_URL                 the instance, e.g. https://isitdown.example.com (required)
#   ISITDOWN_TOKEN               an API token with the annotations:write scope
#   ISITDOWN_ANNOTATION_TEXT     the marker's label; cut to the API's 120 characters (required)
#   ISITDOWN_ANNOTATION_PROVIDERS  provider ids, comma- or space-separated; empty is the whole fleet
#   ISITDOWN_ANNOTATION_COLOUR   accent (default), warn, danger or neutral
#   ISITDOWN_ANNOTATION_AT       ISO timestamp; default now
set -eu

url="${ISITDOWN_URL:-}"
text="${ISITDOWN_ANNOTATION_TEXT:-}"
colour="${ISITDOWN_ANNOTATION_COLOUR:-accent}"
at="${ISITDOWN_ANNOTATION_AT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
providers="$(printf '%s' "${ISITDOWN_ANNOTATION_PROVIDERS:-}" | tr ',' ' ')"

[ -n "$url" ] || { echo "isitdown-annotate: the instance URL is required" >&2; exit 2; }
[ -n "$text" ] || { echo "isitdown-annotate: the annotation text is required" >&2; exit 2; }
for tool in curl jq; do
  command -v "$tool" >/dev/null 2>&1 || { echo "isitdown-annotate: $tool is required" >&2; exit 2; }
done

endpoint="${url%/}/annotations"
response="$(mktemp)"
trap 'rm -f "$response"' EXIT

# One marker. The body goes through jq so a quote or a newline in a commit
# message can never break the JSON; the label is cut rather than refused.
post() {
  body="$(jq -n --arg at "$at" --arg label "$text" --arg colour "$colour" --arg provider "$1" '
    { at: $at,
      label: (if ($label | length) > 120 then $label[0:119] + "…" else $label end),
      colour: $colour }
    + (if $provider == "" then {} else { providerId: $provider } end)')"
  # The token travels in a header read from stdin, so it never shows in the
  # process list of a shared runner.
  status="$(printf 'Authorization: Bearer %s\n' "${ISITDOWN_TOKEN:-}" |
    curl -sS -o "$response" -w '%{http_code}' -X POST "$endpoint" \
      -H 'content-type: application/json' -H @- --data "$body")" || status=000
  if [ "$status" != 201 ]; then
    reason="$(jq -r '.error.message // empty' "$response" 2>/dev/null || true)"
    echo "isitdown-annotate: ${1:-fleet}: HTTP $status${reason:+ ($reason)}" >&2
    return 1
  fi
  echo "isitdown-annotate: marked ${1:-the whole fleet} at $at: $(jq -r .label "$response")"
}

failed=0
if [ -z "$(printf '%s' "$providers" | tr -d ' ')" ]; then
  post "" || failed=1
else
  for provider in $providers; do post "$provider" || failed=1; done
fi
exit "$failed"
