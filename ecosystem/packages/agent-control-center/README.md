# Agent Control Center

Agent Control Center provides a protected operator dashboard and API for agent registrations, scoped content assignments, versioned CMS capabilities, execution evidence and linked approvals. Configured identities describe agents that already run through Kujo Agents SDK, Dispatch or a CMS-compatible MCP host.

## Setup

Copy `.env.example` to `.env`. Set the CMS origin and the public connector origin to their exact HTTPS origins, or loopback for development. Set a dedicated status bearer and run `node --env-file=.env src/server.mjs` on a supported Node runtime. Open `/control` and use an existing CMS operator session. The dashboard uses the session only for the open view.

Use `fixtures/registry.json` as the operator-managed registration and assignment format. A registration identifies an agent, its host type, and its allowed CMS Ability route names. Assignments bind a registration and subset of its capabilities to one CMS entry ID, explicitly authorized CMS operator IDs and exact evidence IDs. Change the versioned configuration and restart to modify registrations or assignment scope. Operators need `admin.plugins` in CMS and must also be named on the assignment. Registration records do not issue CMS entitlements or credentials.

Map `AGENT_CONTROL_DISPATCH_ROOT` to a trusted read-only Dispatch output volume, and `AGENT_CONTROL_RUNLEDGER_ROOT` to a trusted read-only RunLedger volume. The connector reads only linked IDs from these directories and returns status, bounded identity/timestamp fields, the SHA-256 of the source file and correlations that stay within that assignment. It never serves the source artifacts, prompts, inputs, logs, outputs, commands or filesystem paths. Missing, malformed, unsupported, oversized or linked-outside artifacts appear unavailable. Keep each deployment scoped to its own site's evidence.

## CMS integration

Run `npm run package`, upload the ZIP in CMS Extensions, configure `service_url` and activate Agent Control Center. Set `CMS_PLUGIN_AGENT_CONTROL_CENTER_BEARER` to the dedicated status bearer for the secured `plugin-agent_control_center/agents-summary` Ability.

CMS deactivation hides assignment data and pauses operator actions in the connector. Reactivation restores access to the same configured assignments and linked evidence. The service health probe stays available.

Agent host credentials and execution remain in their existing runtimes. Capability discovery reads the native CMS definition and presents its canonical identity, version, digest and availability. If scoped Automation is active, the operator can read its aggregate status through the existing CMS Ability and see the canonical CMS receipt. This optional companion does not prevent independent installation.

An existing native `seo/update-entry` approval request can be linked by an operator who has independently verified its original input and entry. Add its exact invocation ID and a short review note to the trusted assignment configuration. An assigned operator with `admin.settings` can explicitly issue it through the existing CMS approvals endpoint. CMS owns the approval binding, audit, expiry, replay rejection and subsequent exact-input execution. The caller supplies the returned approval to the original CMS host. There is no route here to start agents, run shell commands, issue approvals for unlinked requests, execute writes or publish content.

| Request | Result |
| --- | --- |
| `GET /v1/admin/assignments` | Assignments and agent registrations visible to this CMS session |
| `GET /v1/admin/assignments/<key>` | Scoped native capabilities and reviewed approval links |
| `GET /v1/admin/assignments/<key>/evidence` | Projected Dispatch and RunLedger evidence |
| `GET /v1/admin/assignments/<key>/automation` | Existing Automation status and projected native receipt |
| `POST /v1/admin/assignments/<key>/approvals` | Issue a native approval with `{"invocation_id":"<linked ID>","decision":"approve"}` |

Run `npm test` for registry, permission, artifact confinement and native delegation coverage. Set `DISPATCH_REPO` for `npm run test:evidence` to verify real offline Dispatch output and RunLedger receipts. After packaging, set `CMS_REPO` and `AUTOMATION_PACKAGE` for `npm run test:cms` to verify actual CMS installation, distinct assignments, a native one-time approval and the optional Automation pairing.

## Check assignment readiness

Use `GET /v1/admin/assignments/:key/readiness` with an assigned CMS operator session to distinguish disabled and unavailable linked capabilities, count readable evidence, and check the operator's approval permission. The response includes counts and configured capability names and performs no approval action.

## Review a smaller, current assignment scope

Filter authorized assignment lists by `agent`, `entry_id`, or a literal label fragment `q`. Query evidence by source and page before files are inspected. Add `max_age_hours` to readiness for separate current, stale, and unknown evidence counts. The response lists capabilities eligible for the caller to ask the CMS to approve. Issuance and receipt of approval remain separate.
