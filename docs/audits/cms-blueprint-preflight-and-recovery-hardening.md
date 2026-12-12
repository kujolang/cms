# CMS blueprint preflight and recovery hardening

## Scope and baseline

Repository `kujolang/cms`, branch `codex/cms-extension-ecosystem`. The clean starting commit was `d18bb0c3d6ea6ab99d513ab5d3e2126b4c3b68b2`. Ending source commit `a4bb3bab383a5a616d60f4ed34e5c2275f134935`.

This pass covers the create-only installer shipped in ten blueprint ZIPs, the authenticated CMS listings and create receipts it consumes, and the operator's preview, apply and recovery flow. The preceding pass covered artifact certification and catalog publication. The prior hosted gate and all seven local baseline installer and certification tests passed. [Previous audit](cms-release-certification-and-catalog-hardening.md) · [Baseline acceptance run](https://github.com/kujolang/cms/actions/runs/49027613843)

## Findings

| ID | Priority | Area | Finding and evidence | Action | Status |
| --- | --- | --- | --- | --- | --- |
| 01 | P0 | Pagination | Duplicate rows or a changing total could make a listing appear complete. A negative total could also end the scan successfully. | Require a consistent total, complete pages and distinct positive resource IDs. Reject collections above the existing 5,000-row budget before scanning additional pages. Tests show that malformed or changing pages trigger no creates. | Fixed |
| 02 | P0 | Entry identity | A detail response with another entry ID could pass the preview when its remaining content happened to match. | Bind the response to the ID, type and slug from the lookup. Verify that the detail contains its terms. A regression makes content equal while changing the resource ID. | Fixed |
| 03 | P0 | Final verification | When a post-write inspection found drift, the returned rows still described the initial preview. | Return the fresh observed rows and preserve acknowledged writes. If the inspection cannot complete, report a verification error alongside the earlier write receipts. | Fixed |
| 04 | P0 | Partial apply | An acknowledged media create could disappear from the receipt when its returned URL was unusable. A write failure also lacked a resource reference. | Record validated IDs, identify the failed resource with `failedRef`, and stop before dependent writes when the receipt is invalid. The live recovery test loses a create acknowledgement and resumes without creating that resource again. | Fixed |
| 05 | P1 | Read latency | Preview and post-apply verification read every entry in sequence, and equality checks repeatedly sorted object keys. | Use groups of four entry reads with the original output order. Compare JSON values directly. Keep stable key ordering in the existing idempotency digest. | Fixed |
| 06 | P1 | Test readiness | Fast failed health checks consumed the fixed retry count before a legitimate 12.56 s cold start. A missing Kujo executable could also leave teardown waiting for a process that never started. | Use a 20 s elapsed deadline, release all health response bodies, surface launch errors, and clean up only a running child. Confirmed the missing-executable error and local teardown. | Fixed |

[Installer](../../ecosystem/blueprints/installer.mjs) · [Regression tests](../../ecosystem/blueprints/installer.test.mjs) · [Operator guide](../../ecosystem/blueprints/README.md)

## Measured change

| Measure | Before | After |
| --- | --- | --- |
| Preview of 60 missing entries with 3 ms simulated latency per lookup | Median 244.78 ms, range 221.65–259.38 ms | Median 56.92 ms, range 53.94–60.69 ms |
| Peak outstanding entry requests | 1 | 4 |
| Combined size of ten candidate ZIPs | 346,467 bytes | 350,047 bytes |

The benchmark ran on Node 26.12.1 using an in-process CMS request fixture, one warm-up pair and seven alternating timed pairs. Both variants made 60 entry requests and returned identical ordered preview summaries in every pair. Production latency, memory and model token usage were unmeasured.

## Compatibility and coverage

The installer still submits create-only operations in order with the same replay keys. It keeps the published blueprint manifest schema, CLI commands, environment names and CMS API routes. The failure receipt gains the optional `failedRef` and can carry newer rows or an ID acknowledged before a receipt validation failure. The import remains a sequence of CMS operations. The consistency checks can reject visibly changing lists. They do not provide a database snapshot across multiple requests. Ten archives were rebuilt and repinned with no dependency changes.

| Phases | Evidence |
| --- | --- |
| 0–2. Scope, baseline and complexity | Matched the packed runtime to the installer calls and native routes. Preserved baseline checks. Removed repeated sorting during equality checks. |
| 3–4. Runtime and resources | Measured request fan-out and timing. Preserved read bounds and stopped oversized listings early. |
| 5–6. Context and output | Reviewed preview and apply receipts for callers. Added the failed resource reference without expanding the success receipt or returning content payloads. The installer has no prompt or model interface. |
| 7–9. Errors, security and state | Proved fail-closed checks using normal local responses and exercised a dropped acknowledgement through native CMS. The client retains same-origin request handling and existing authorization. |
| 10–13. Contracts, dependencies, testing and CI | Verified CLI and request compatibility, rebuilt exact receipts, and added regressions to the existing hosted acceptance path. Native API schemas and package dependencies did not change. |
| 14–16. Documentation, agent workflows and cleanup | Documented partial receipts and recovery. Retained stable idempotency digests, existing commands and package fixtures. |

No sibling repository changes or release blockers were identified.

## Verification

- Baseline `node --test ecosystem/blueprints/installer.test.mjs ecosystem/scripts/verify-release-certification.test.mjs` passed seven cases with `KUJO_BIN` set to the local runtime.
- `node --check ecosystem/blueprints/installer.mjs` and `node --check ecosystem/blueprints/installer.test.mjs` passed. The five focused, non-native installer regressions passed on Node 24.22.1 and Node 26.12.1.
- `python3 ecosystem/blueprints/package.py` rebuilt all ten blueprint ZIPs. `node ecosystem/scripts/certify.mjs --summary` certified 99 missions with zero invalid artifacts. `git diff --check` passed.
- The installer and certification suites passed all 12 local tests with `--test-concurrency=1`, including the live recovery and replay cases. Earlier runs reached the original health-attempt limit on the replay fixture. A standalone cold-start probe confirmed the CMS became healthy at 12.56 seconds. The final run used the elapsed readiness deadline.
- Hosted acceptance passed both jobs at the ending source SHA. The run passed 336 tests across 50 exact plugin ZIPs, 168 compatibility and composition checks, and 30 native lifecycle cases. Strict certification passed all 99 missions and all 90 artifacts. [Hosted acceptance run](https://github.com/kujolang/cms/actions/runs/49031698890)
