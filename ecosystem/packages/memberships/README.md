# Memberships

Give CMS accounts access to private text resources using explicit membership entitlements. Resource text and grant records live in the connector's protected SQLite database. Keep restricted material in this store so the ordinary CMS delivery API, public search and WebMCP cannot publish it.

## Install and connect

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached release receipt from the CMS repository with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>`. Upload in Studio or use `bash scripts/cms-extensions.sh plugin:install-zip <archive>`.

Set `MEMBERSHIPS_CMS_ORIGIN` to your CMS backend and configure a dedicated `MEMBERSHIPS_STATUS_BEARER` of at least 32 characters. Start with `npm start`. The connector defaults to loopback port 4331. Restricted routes belong on protected ingress with TLS. Use a private database file and one service per CMS site. Configure plugin `settings.service_url` and provide the same status credential to CMS as `CMS_PLUGIN_MEMBERSHIPS_BEARER`. Activate the plugin after checking readiness. CMS exposes only aggregate counts at `plugin-memberships/memberships-status` with `admin.settings` permission.

## Define access

Membership managers use real CMS user sessions and `memberships.manage`. Granting an entitlement also requires access to verify the target user in the CMS user directory. Users without an enabled grant cannot read restricted resources, including those who have administration permissions. Managers use the separate operator API when inspecting a configured resource.

1. Create tiers using each row from [the Bronze, Silver, Gold and Platinum example](examples/tiers.json), or define your own keys and ranks. `expected_version:0` creates a tier. Provide its current version for updates.
2. Define a private text resource. A rule of `{"mode":"minimum_rank","rank":3}` permits any active grant at rank 3 or above. A rule of `{"mode":"tiers","keys":["silver","gold"]}` permits those exact tiers. The rules apply at read time, including tier changes and grant revocations.
3. Grant a tier to an active CMS user with a stable request UUID, optional `starts_at`, and required `expires_at`. Use ISO-8601 instants that include a time zone. The same request UUID and payload replay the existing receipt. Attempts to reuse it with a different grant are rejected. A grant expires at the specified instant. Revocation takes effect on the next request. If a user has a second qualifying grant, access continues through that grant.

Grant creation is an explicit management operation. The package takes no payments and does not accept checkout redirects, browser claims, or payment receipts as proof of membership. A separately verified subscription connector can sync only its own entitlement sources using the restricted interface below.

## Subscription connector

Configure a distinct `MEMBERSHIPS_SUBSCRIPTIONS_BEARER` of at least 32 characters and an explicit comma-separated `MEMBERSHIPS_SUBSCRIPTION_TIERS` allowlist. Without the separate credential the bridge is disabled and persisted subscription grants confer no access. Keep the service private and give this credential only to the verified subscription connector. The connector is responsible for verifying authoritative provider state before projecting its entitlement. Memberships does not inspect checkout or payment data.

Send `PUT /v1/integrations/subscriptions/:subscription_id` with the subscription bearer and `{subject,tier,active_until,revision}`. Use the verified CMS user ID, one allowed tier, an explicit ISO-8601 deadline (or null to revoke), and a positive monotonically increasing revision. A subscription ID is bound to one CMS subject. Exact retries and older revisions return successfully without mutating state. Same-revision conflicts and subject changes are rejected. Tier changes require a higher revision and affect only that subscription. The server's response reports `applied`, `stale`, `revision` and `active`. A null or expired deadline never removes an operator grant or any other subscription's access.

## Private delivery

Use `GET /v1/admin/resources?offset=0` with a membership manager session
to find resource keys, rules and edit versions. This inventory omits
resource bodies and returns a continuation offset when another page exists.

Trusted server adapters can import `createMembershipClient` from `@kujolang/cms-memberships`. Set the connector origin in protected server configuration. Forward only the visiting user's current CMS session. The client uses a fixed HTTPS origin (or loopback HTTP for development), refuses redirects and requests uncached data.

```js
import { createMembershipClient } from "@kujolang/cms-memberships";

const membership = createMembershipClient(process.env.MEMBERSHIPS_PRIVATE_ORIGIN);
const resource = await membership.resource("member-handbook", currentUserCmsSession);
```

An unauthorized, expired or disabled resource returns no content. Transport uncertainty throws an error and must be treated as a closed access decision. Escape the plain-text body for HTML and send private no-store responses from your adapter. Keep the CMS user session server-side. Do not cache member content, fall back to CMS public content or trust a tier sent by the browser.

| Method and path | Purpose |
| --- | --- |
| GET `/v1/tiers` | Read public active tier definitions |
| GET `/v1/account` | Read own active tiers and recent grant history |
| GET `/v1/resources` | List resources allowed by current active grants |
| GET `/v1/resources/:key` | Read one authorized private resource |
| GET or POST `/v1/admin/tiers` | Read and version tier definitions |
| GET or POST `/v1/admin/grants` | Read subject grant history or create an explicit entitlement |
| POST `/v1/admin/grants/:id/revoke` | Revoke using the current version |
| POST `/v1/admin/resources` | Create or update a private resource and its access rule |
| GET `/v1/admin/resources/:key` | Inspect one private resource as a manager |
| GET `/v1/admin/audit` | Read protected grant and configuration history |
| GET `/health`, GET `/v1/status` | Public connector readiness and protected aggregate status |

Set `MEMBERSHIPS_URL` and `CMS_SESSION_TOKEN` for CLI access. Deactivation stops all member delivery immediately while preserving the private store and authorized management. Store SQLite backups and logs privately. Preserve the database when rolling back the application. A browser operator workspace is outside this release.

Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` to verify a pinned archive and private access flow with fictitious identities.

Membership managers can filter the body-free resource inventory by
`active`, rule `mode`, an exact `tier`, `maximum_rank` for minimum-rank
rules, or a ASCII case-insensitive title substring `q`.

## Explain a membership decision

Call GET /v1/admin/resources/{key}/access?subject={CMS user ID} with a manager session and CMS directory access. The read-only result reports whether the account qualifies now, the reason, matched tiers and the latest expiry among current qualifying grants. No private text is returned. Revocation or a rule change can end access sooner. Always use the protected resource endpoint at delivery time.
