#!/usr/bin/env bash
set -euo pipefail

theme_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cms_root="${CMS_REPO:-$(cd "$theme_root/../../.." && pwd)}"
archive="$theme_root/dist/cms-journal-theme-1.0.0.zip"
[[ -f "$archive" ]] || { echo "Run npm run package before the live check." >&2; exit 1; }
scratch="$(mktemp -d)"
api_port="${JOURNAL_TEST_API_PORT:-45325}"
site_port="${JOURNAL_TEST_SITE_PORT:-45326}"
cms_url="http://127.0.0.1:$api_port"
site_url="http://127.0.0.1:$site_port"
token="$(openssl rand -hex 24)"
cms_pid=""
site_pid=""
cleanup() {
  if [[ -n "$site_pid" ]]; then kill "$site_pid" 2>/dev/null || true; wait "$site_pid" 2>/dev/null || true; fi
  if [[ -n "$cms_pid" ]]; then kill "$cms_pid" 2>/dev/null || true; wait "$cms_pid" 2>/dev/null || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$api_port" == "$site_port" ]] || curl -fsS --max-time 1 "$cms_url/health" >/dev/null 2>&1 || curl -fsS --max-time 1 "$site_url/" >/dev/null 2>&1; then
  echo "Choose two unused loopback test ports." >&2
  exit 1
fi

(
  cd "$cms_root"
  exec env -i PATH="$PATH" CMS_API_HOST=127.0.0.1 CMS_API_PORT="$api_port" CMS_SITE_URL="$site_url" \
    CMS_DB_PATH="$scratch/cms.db" CMS_API_TOKEN="$token" CMS_EXTENSION_INBOX_DIR="$scratch/inbox" \
    CMS_EXTENSION_STORE_DIR="$scratch/packages" CMS_MEDIA_INBOX_DIR="$scratch/media-inbox" \
    CMS_MEDIA_STORE_DIR="$scratch/media" "${KUJO_BIN:-kujo}" run --interpreter backend/runtime/main.kujo
) > "$scratch/cms.log" 2>&1 &
cms_pid=$!

(
  cd "$theme_root"
  exec env -i PATH="$PATH" JOURNAL_PORT="$site_port" JOURNAL_SITE_URL="$site_url" \
    CMS_BASE_URL="$cms_url" node server.mjs
) > "$scratch/journal.log" 2>&1 &
site_pid=$!

healthy=false
for _ in $(seq 1 100); do
  kill -0 "$cms_pid" && kill -0 "$site_pid" || break
  if curl -fsS --max-time 1 "$cms_url/health" | jq -e '.data.db == "connected"' >/dev/null &&
     curl -fsS --max-time 1 "$site_url/robots.txt" >/dev/null; then
    healthy=true
    break
  fi
  sleep .2
done
if [[ "$healthy" != true ]]; then
  tail -20 "$scratch/cms.log" "$scratch/journal.log" >&2
  exit 1
fi

export CMS_BASE_URL="$cms_url" CMS_API_TOKEN="$token"
export CMS_EXTENSION_EXPECTED_SHA256="$(awk '{print $1}' "$archive.sha256")"
bash "$cms_root/scripts/cms-extensions.sh" theme:validate "$theme_root/kujo-theme.json" | jq -e '.ok' >/dev/null
bash "$cms_root/scripts/cms-extensions.sh" theme:install-zip "$archive" > "$scratch/receipt.json"
jq -e --arg sha "$CMS_EXTENSION_EXPECTED_SHA256" '
  .data.kind == "theme" and .data.package.sha256 == $sha and .data.extension.status == "inactive"
' "$scratch/receipt.json" >/dev/null
theme_id="$(jq -er '.data.extension.id' "$scratch/receipt.json")"
starter_id="$(curl -fsS "$cms_url/v1/themes/active" | jq -er '.data.id')"

(cd "$theme_root"; npm run --silent seed -- --apply > "$scratch/seed.log")
(cd "$theme_root"; npm run --silent seed -- --apply > "$scratch/seed-repeat.log")
[[ "$(grep -c '^Preserved ' "$scratch/seed-repeat.log")" == 10 ]]

settings="$(jq -c '{manifest:. ,activate:true,settings:{site_title:"Fixture Journal", articles_per_page:2}}' "$theme_root/kujo-theme.json")"
curl -fsS -H "Authorization: Bearer $token" -H "Content-Type: application/json" \
  --data-binary "$settings" "$cms_url/v1/themes/install" | jq -e '.ok' >/dev/null
curl -fsS -H "Authorization: Bearer $token" "$cms_url/v1/themes/$theme_id/export" | jq -e '.ok' >/dev/null
curl -fsS -H "Authorization: Bearer $token" -H "Content-Type: application/json" --data-binary \
  '{"content_type_key":"article","title":"Fixture confidential","slug":"journal-fixture-draft","status":"draft","body":"Draft-private marker"}' \
  "$cms_url/v1/entries" | jq -e '.ok' >/dev/null

check() {
  curl -fsS "$site_url$1" > "$scratch/page"
  grep -Fq "$2" "$scratch/page"
}
check / "Fixture Journal"
check / "When the tide goes out"
check '/archive?q=the+tide' "When the tide goes out"
check /category/journal-places "Places"
check /tag/journal-walking "Walking"
check /author/mara-ellison "Mara Ellison"
check /article/journal-when-the-tide-goes-out "$site_url/article/journal-when-the-tide-goes-out"
check /page/journal-about "About this journal"
check /sitemaps/content-type/article "$site_url/article/journal-when-the-tide-goes-out"
check /rss.xml "$site_url/article/journal-when-the-tide-goes-out"
check /.well-known/kujo-webmcp.json kujo-cms-webmcp/v1
[[ "$(curl -s -o "$scratch/page" -w '%{http_code}' "$site_url/article/journal-fixture-draft")" == 404 ]]
! grep -Fq "Draft-private marker" "$scratch/page"

bash "$cms_root/scripts/cms-extensions.sh" theme:activate "$starter_id" | jq -e '.ok' >/dev/null
check / "When the tide goes out"
! grep -Fq "Fixture Journal" "$scratch/page"
bash "$cms_root/scripts/cms-extensions.sh" theme:activate "$theme_id" | jq -e '.ok' >/dev/null
check / "Fixture Journal"
check /article/journal-when-the-tide-goes-out "When the tide goes out"
echo "Journal passed pinned ZIP install, settings, CMS switching, repeat import, routes, feeds, discovery and draft privacy."
