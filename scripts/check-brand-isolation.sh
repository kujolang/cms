#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
FORBIDDEN_TERM="word""press"
FORMAT_REFERENCE_FILES=(
  ecosystem/mission.json
  ecosystem/packages/content-importer/README.md
  ecosystem/packages/content-importer/scripts/normalize.py
  ecosystem/packages/content-importer/test/importer.test.mjs
  ecosystem/scripts/verify-content-importer.test.mjs
)
# The importer's already-pushed fix names the supported source format.
FORMAT_REFERENCE_COMMIT="a2cc473ae41f0c54e98836335f45d68a40c44ee1"

cd "${REPO_DIR}"

working_exclusions=()
history_exclusions=()
for file in "${FORMAT_REFERENCE_FILES[@]}"; do
  working_exclusions+=(--glob "!${file}")
  history_exclusions+=(":(exclude)${file}")
done

if rg -ni --hidden --glob '!.git/**' --glob '!node_modules/**' --glob '!results/**' "${working_exclusions[@]}" "${FORBIDDEN_TERM}" .; then
  printf '%s\n' 'Brand isolation check failed: forbidden external product reference found in the working tree.' >&2
  exit 1
fi

for commit in $(git log --all --regexp-ignore-case --grep="${FORBIDDEN_TERM}" --format='%H'); do
  if [[ "${commit}" != "${FORMAT_REFERENCE_COMMIT}" ]]; then
    printf '%s\n' "Brand isolation check failed: forbidden external product reference in commit message ${commit}." >&2
    exit 1
  fi
done

for commit in $(git rev-list --all); do
  if git grep -Iin "${FORBIDDEN_TERM}" "${commit}" -- . "${history_exclusions[@]}" >/dev/null 2>&1; then
    printf '%s\n' "Brand isolation check failed: forbidden external product reference found in reachable commit ${commit}." >&2
    exit 1
  fi
done

printf '%s\n' 'Brand isolation check passed.'
