# Media Manager

Media Manager organizes the existing Kujo CMS media library. It adds private ordered collections, metadata editing, read-only usage review and detection of byte-identical CMS-managed files. Uploads, assets and entry revisions remain in CMS.

## Install

Use CMS 1.2.1 and a supported Node release. Run `npm run package` with `zip` available and compare `dist/release.json` with the expected release digest. Upload the archive through CMS Extensions using the expected SHA-256. Configure the plugin's `service_url` to reach this connector and activate it. Run the service with `npm start`.

Set `MEDIA_MANAGER_CMS_ORIGIN` to the CMS API origin and `MEDIA_MANAGER_PUBLIC_ORIGIN` to the public site origin used for relative media links. The service listens on loopback by default. Set a fresh `MEDIA_MANAGER_STATUS_BEARER` of at least 32 characters and configure the same value in CMS as `CMS_PLUGIN_MEDIA_MANAGER_BEARER`. Keep the status bearer on the server. The connector stores only collection records and CMS media IDs in SQLite. Back up that database along with CMS if collection recovery is needed.

## Operations

Send the current `Authorization: Bearer <CMS session token>` from a trusted server or use `CMS_SESSION_TOKEN` with the CLI. CMS controls session status and permissions. Reads allow `media.read`, `media.manage`, or `cms.write`. Changes require `media.manage` or `cms.write` and native CMS media authorization still applies. Collection access is scoped to the CMS user who created it. `admin.settings` can administer other owners' collections. `GET /v1/status` has a separate service bearer and reports only the aggregate collection count.

| Method and path | Input and result |
| --- | --- |
| `GET /v1/media?q=cover&mime=image/png&offset=0` | List the current page of 100 native records and filter that page. Follow `next_offset` even when no records on the current page match. A null offset with `truncated: true` indicates the scan reached its supported ceiling. |
| `GET /v1/media/42` | Inspect the filename, alt text, label, public URL and last update. |
| `GET /v1/usage/42?limit=100` | Inspect references before changing metadata or collections. The scan covers up to 200 visible CMS entries and reports how many were read, the CMS total and whether the result is truncated. The `coverage` booleans show whether entry paging, the model list and supported reference extraction completed. |
| `PATCH /v1/media/42` | Send `expected_updated_at` from the detail response and optionally `filename`, `alt_text` or `title`. The connector preserves existing metadata keys when setting the title. |
| `POST /v1/duplicates` | Send `{"media_ids":[42,43]}` to compare between two and 20 records. |
| `GET /v1/collections?offset=0` | List visible collections in pages of 100 with ordered media IDs. |
| `POST /v1/collections` | Send `{"key":"campaign","name":"Campaign","media_ids":[42],"expected_version":0}`. A new collection starts at version zero. Use the current version for edits. |

Usage covers Markdown and quoted HTML URLs in the current entry body, cover and SEO metadata, Media IDs and URLs in Content Blocks, and model-declared Custom Fields media IDs. CMS permissions determine whether drafts are visible. References in arbitrary templates, earlier revisions, external files and opaque metadata require separate review. The usage and duplicate operations leave assets, entries and collections untouched. Collection edits only change references. The connector exposes no media deletion or file replacement.

Duplicate checks hash bytes returned by the native filesystem media endpoint, up to 8 MiB per file and 64 MiB per scan. External and unavailable files appear as unverified. Duplicate results compare content bytes and retain each record's own metadata. Metadata writes in this connector are serialized per media ID and check the reviewed timestamp. The native CMS media PATCH does not provide a transactional compare-and-swap across independent writers. Route coordinated metadata changes through one connector instance when concurrent edits matter.

Run `npm test` for package checks. Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` for an isolated real CMS ZIP, connector and operations smoke test.

Read a collection at `GET /v1/collections/KEY`, rename it with
`PATCH /v1/collections/KEY` and `{name,expected_version}`, or remove the
collection with `DELETE /v1/collections/KEY?expected_version=N`. Removal
deletes collection membership only and retires the old key. List queries accept `media_id` and
`limit`. Submitting the same collection content keeps its version.
