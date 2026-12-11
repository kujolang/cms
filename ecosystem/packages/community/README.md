# Community

Group discussions, replies and optional member profiles stay private to eligible readers. The connector verifies a CMS user session and forwards that exact session to a trusted Memberships connector before reading or creating discussion content. It stores profiles, posts, reports and moderation events in a private SQLite database.

## Install

Run `npm test` and `npm run package`. Verify the versioned ZIP and detached digest with `node ecosystem/scripts/package-release.mjs verify <archive> <release.json>` in the CMS repository. Upload the ZIP in Studio or through `scripts/cms-extensions.sh plugin:install-zip`. Install and activate the compatible Memberships package on the same CMS instance.

Set `COMMUNITY_CMS_ORIGIN` and `COMMUNITY_MEMBERSHIPS_ORIGIN` to fixed trusted origins. Use HTTPS in production and restrict ingress. Loopback HTTP is supported locally. Set a dedicated `COMMUNITY_STATUS_BEARER` of at least 32 characters and run `npm start`. The service defaults to loopback port 4332. Configure the installed plugin's `settings.service_url` and set `CMS_PLUGIN_COMMUNITY_BEARER` to the matching status bearer. Activate the plugin after checking readiness. The aggregate CMS Ability `plugin-community/community-status` requires `admin.settings`.

The connector has no provider or credential fallback if Memberships is unavailable. Use the same CMS identity origin for both services. Keep both operator APIs private, the SQLite file protected, and the CMS session server-side. Configure ingress rate limits for your deployment.

## Create a group and participate

Use a CMS user session in `CMS_SESSION_TOKEN` and set `COMMUNITY_URL` if the service uses a different origin. An operator with `community.manage` creates groups. `tiers:[]` allows any current membership entitlement. A list of active tier keys permits those specific tiers. A change in membership expiry or revocation affects the next access. A disabled group cannot be read or posted to.

```sh
npm run --silent cli -- POST /v1/admin/groups examples/group.json
npm run --silent cli -- GET /v1/groups
npm run --silent cli -- POST /v1/groups/member-lounge/threads discussion.json
npm run --silent cli -- GET /v1/threads/THREAD_ID
```

Create a discussion with `{title,body}` and a reply with `{body}`. Bodies are plain text. A trusted frontend adapter must escape text before placing it into HTML and serve protected responses uncached. This release provides a JSON API and CLI. It has no public forum pages or Studio workspace.

| Method and path | Operation |
| --- | --- |
| GET or POST `/v1/profile` | Read or update the signed-in account's own profile |
| GET `/v1/groups` | List groups allowed by the user's current membership |
| GET or POST `/v1/groups/:key/threads` | List or create discussions in an eligible group |
| GET `/v1/threads/:id` | Read a discussion and visible replies |
| POST `/v1/threads/:id/replies` | Reply to an eligible unlocked discussion |
| POST `/v1/threads/:id/reports` | Report a visible post using `{post_id,reason}` |
| GET or POST `/v1/admin/groups` | Read or version group configuration |
| GET `/v1/admin/reports` | View the protected report queue |
| POST `/v1/admin/threads/:id` | Lock, unlock, hide or restore a discussion |
| POST `/v1/admin/posts/:id` | Hide or restore a post |
| POST `/v1/admin/reports/:id` | Resolve or dismiss a report |
| GET `/v1/admin/audit` | Read operational audit records |

Save a profile with `name`, `bio`, `shared` and `expected_version`. Profiles are private by default. A current member can explicitly share the profile on their visible posts in eligible members' discussion views. The profile projects only plain-text name and biography, and the application has no member directory or account lookup. A signed-in author can withdraw sharing even after membership expires. A profile update does not change the CMS identity label recorded on older posts. Use the current version when editing and clear both text fields with `shared:false` to remove the stored text.

Users can report a visible post once per account. Supported reasons are spam, harassment, unsafe, off topic and other, using keys `spam`, `harassment`, `unsafe`, `off_topic` and `other`. Operator moderation routes require `community.moderate` or `community.manage`. Send `{action,expected_version}` using version information from the protected report queue. Operators can handle reports without a member entitlement. That permission does not bypass member-facing routes.

Back up the dedicated SQLite database using SQLite's backup facility. Keep operational audit data protected. Deactivation stops member discussions while retaining operator access and stored records. Community records are a separate data store and are outside any other connector's erasure scope.

Run `npm run package` in this package and in Memberships, then `CMS_REPO=/path/to/cms npm run test:cms` to verify the two pinned ZIPs and genuine CMS sessions against a disposable instance.

Add `q=TITLE_TEXT` to a group's thread list before paging. Search matches literal title text, folds ASCII case and respects the same membership, group availability and moderation rules as the unfiltered list.

Eligible members can use `state=open|locked`, `order=created`, bounded page sizes and `counts=true` when browsing a group's discussions. Visible post counts exclude hidden posts. Moderators can focus their report queue with `group`, `reason` or report `state`, including resolved and dismissed work.

A paged operator response includes `truncated: true` when matches remain beyond the supported offset and `next_offset` is null. Narrow the filters to continue.
