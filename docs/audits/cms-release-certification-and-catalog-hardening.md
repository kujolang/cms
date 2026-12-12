# CMS release certification and catalog hardening

## Scope and baseline

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. The clean starting commit was `d476d5af489e7c86812e67f43acfb9337dd9ce86`. The ending source commit was `c73a17dc5232eb9a46205653ce5c9ab8ee4d1634`.

This pass followed the archive from the detached receipt through the acceptance workflow and into the local catalog. It covers the Node.js inspector and release tools, all 90 candidate archives, the blueprint manifest validator and the exact theme deployment receipt. The earlier delivery pass covered plugin worker and provider paths. [Earlier audit](cms-plugin-delivery-retry-hardening.md)

The previous hosted run passed both jobs. Local baseline artifact verification found 99 certified missions, and 336 tests passed across the 50 ZIPs. The catalog test baseline passed seven checks. A local Node 26 starter test process aborted when Kujo was missing from PATH. With the actual binary available as `KUJO_BIN` and on PATH, the catalog and starter suites passed all 11 checks. [Baseline acceptance run](https://github.com/kujolang/cms/actions/runs/49016842176)

## Findings and fixes

| ID | Priority | Area | Finding and evidence | Action | Status |
| --- | --- | --- | --- | --- | --- |
| 01 | P0 | Themes | Certification matched the detached digest and size while leaving the packed theme identity and counts unchecked. | Check the packed schema, key and version, file count, and expanded bytes. The regression substitutes an existing theme under another candidate's receipt and verifies rejection even when its hash matches the bytes. | Fixed |
| 02 | P0 | Blueprints | The ZIP digest could match a receipt with the wrong packed blueprint identity or file count. | Validate the root manifest with the public blueprint validator and match its ID, version and archive count to the receipt. Tests cover another valid blueprint and an incorrect count. | Fixed |
| 03 | P0 | Hosted acceptance | The final step used the artifact-only checker and could pass with open mission blockers. | Run strict certification after the acceptance checks. A blocked fixture proves the strict command fails while the artifact-only command succeeds on valid packages. | Fixed |
| 04 | P0 | Local catalog | Blueprint display data and required dependencies came from mutable source and could describe an older ZIP. | Check the source manifest against the packed manifest before preparing the registry. Test that source drift fails and preserves the existing catalog. | Fixed |
| 05 | P0 | Catalog writes | The builder copied archive paths after calculating their digest and wrote the live catalog directly. A rebuild between reads could change the published bytes. | Verify the copied bytes again before atomically renaming each staged asset. Publish the catalog JSON last with a rename. The test checks a published archive against its catalog digest. | Fixed |
| 06 | P1 | Archive inspection | The package CLI read a file in full before applying the size and regular-file limits. Release and catalog scripts also spawned Node to pass validated metadata as JSON. | Check the open file before allocating and share the in-process inspector. Tests cover an oversized sparse file and a directory. | Fixed |

[Certification](../../ecosystem/scripts/certify.mjs) · [Inspector](../../scripts/read-extension-package.mjs) · [Catalog builder](../../ecosystem/scripts/prepare-local-catalog.mjs) · [Regression tests](../../ecosystem/scripts/verify-release-certification.test.mjs)

## Measurements

The full local catalog command inspected 80 extension descriptors and 10 blueprints. Both variants produced the same 92-row catalog, byte for byte. The baseline launched one Node inspector for each extension. The updated builder launches zero inspector subprocesses.

| Metric | Before | After |
| --- | --- | --- |
| Elapsed time | Median 40.70 s, range 40.17–45.35 s | Median 1.59 s, range 1.42–1.65 s |
| User CPU time | Median 17.58 s, range 16.90–18.04 s | Median 0.62 s, range 0.60–0.62 s |

Each variant ran once to warm up and four times for measurement using Node 26.12.1, the same inputs and scratch catalog directory, and `/usr/bin/time -p`. The runs were sequential on an interactive machine. No production latency, peak memory or model-token measurements were made.

## Compatibility and boundaries

CMS routes, public schemas, environment variables, package bytes and detached receipt formats are unchanged. Valid CLI inputs retain their output. Invalid inputs that disagree with a packed manifest now fail before certification or catalog publication. The artifact-only command retains its workflow during release preparation. The final gate requires the mission graph to close.

The release tools process local files and invoke no live providers. They check package size and type before reading, compare artifact digests and use reviewed blueprint validation. Existing CMS intake and deployment gates remain the runtime security boundaries. This pass adds no dependencies. No mandatory sibling-repository changes or release blockers were identified. Existing [theme package build follow-ups](cms-expansion-package-hardening.md) remain separate from the consumer-side release checks.

## Checklist coverage

| Phase | Evidence |
| --- | --- |
| 0. Ground truth | Reviewed the mission ledger, detached receipts, inspector, package tool, blueprint validator, catalog, fixtures and hosted gate. |
| 1. Baseline | Preserved initial artifact and exact ZIP counts, prior hosted evidence and full local catalog timings. |
| 2. Complexity | Removed the inspector subprocess and JSON handoff in both callers. |
| 3. Runtime | Measured the catalog using the same 80 descriptors and ten blueprints. |
| 4. Resources | Bounded archive reads before allocation and cleaned staged output on success and handled failure. |
| 5. Agent context | The release CLI already offers summary and detail. The tool takes local files and has no model prompts or MCP registration. |
| 6. Output | Kept the existing summary schema and mission-specific diagnostic entries. |
| 7. Errors | Exercised source drift, receipt disagreement, open blockers and file admission failures. |
| 8. Security | Reviewed the release-tool path and file admission boundaries and digest-bound publication. Native runtime authorization was outside this pass. |
| 9. State | Checked the builder's read-to-copy boundary and made manifest publication atomic. |
| 10. Contracts | Compared packed identities, receipt counts and CLI exit modes. |
| 11. Supply chain | Kept dependencies and package pins stable while strengthening their checks. |
| 12. Tests | Added three cases to hosted acceptance and verified the existing local release suites. |
| 13. CI | Promoted the final check to strict certification and preserved artifact-only verification for its documented purpose. |
| 14. Documentation | Updated the release and catalog rebuild instructions. |
| 15. Agent workflow | Retained machine-readable receipts and the concise certification summary. |
| 16. Dead weight | Kept public verification commands and independent package sources. Removed the redundant process boundary. |

## Verification

- `node --test ecosystem/scripts/catalog.test.mjs ecosystem/scripts/verify-release-certification.test.mjs` passed 10 tests.
- `node --test ecosystem/deployment/{deploy,engine}.test.mjs` passed eight tests with the local Kujo binary configured.
- `node --test ecosystem/scripts/catalog.test.mjs ecosystem/scripts/verify-starters.test.mjs` passed 11 tests with the local Kujo binary configured.
- `node ecosystem/scripts/certify.mjs --summary` passed with 99 certified missions, 90 verified artifacts and zero invalid artifacts.
- `node ecosystem/scripts/package-release.mjs verify ecosystem/packages/journal-theme/dist/cms-journal-theme-1.0.0.zip ecosystem/evidence/journal-theme.json` passed.
- `node ecosystem/scripts/prepare-local-catalog.mjs ecosystem/packages/*/catalog-entry.json --blueprints` produced the same catalog as the baseline. `git diff --check` passed.
- The three new regressions passed on Node 24.22.1 and Node 26.12.1. Modified JavaScript passed `node --check`.
- The final local exact ZIP run stopped at Backup and Restore when its scratch volume returned `ENOSPC`. Its reported package assertions before that point passed. Hosted acceptance reruns the full 50 ZIP suites independently.
- Hosted acceptance passed both jobs at the ending source SHA. It ran all 336 exact ZIP tests, 163 compatibility and composition checks, and 30 native lifecycle cases. Catalog generation and strict certification passed with all 99 missions and zero invalid artifacts. [Hosted acceptance run](https://github.com/kujolang/cms/actions/runs/49027613843)
