# Client Portal for Kujo CMS

Client Portal is a private service for client projects, project messages, staff updates, and file attachments. CMS sessions provide the identity. Explicit client account membership and project grants control access. An administrative CMS role does not grant access to the portal's projects.

## Install and run

Run `npm test` and `npm run package` with Node.js 24.22.1+ or 26.12.1+. Verify the detached digest and register the ZIP with its exact SHA-256. Activate Client Portal in CMS.

Start the service with `npm start`. Set `CMS_ORIGIN`, `PORTAL_CONFIG` to the reviewed JSON file, and `PORTAL_DATABASE` to a SQLite file in an operator-owned private directory. The service listens on `127.0.0.1:4346` by default. Configure `PORTAL_FILES` when an account has downloadable resources. Keep both data directories out of any public web root. Keep this service behind a trusted frontend or site gateway.

The included browser workspace mounts at `/portal` in an existing Node
site. It renders assigned projects, private downloads, staff updates and
client messages on the server. The host keeps the CMS session server-side
and connects its current sign-in session to the existing CMS session.

```js
import { createPortalWorkspace } from "./client-portal/src/workspace.mjs";

const portalWorkspace = createPortalWorkspace({
  siteOrigin: "https://clients.example.com",
  portalOrigin: "http://127.0.0.1:4346",
  resolveSession: request => existingSessionStore.cmsSessionFor(request),
});

// In the host's existing request handler, before the fallback router:
if (await portalWorkspace(request, response)) return;
```

`resolveSession` is the host's trusted authentication callback. Return the
current native `cms_session_…` token for the signed-in person, or no value
for anonymous or expired sessions. Use your site's existing sign-in and
account lifecycle. Keep the connector private, and serve the browser
workspace on HTTPS outside loopback. The browser never sees the CMS
bearer. The workspace accepts form submissions only from the configured
site origin, serves attachments as private downloads and forwards the
current user's identity to the native ownership checks on every request.

## Accounts and grants

`examples/config.json` illustrates fictional account and project metadata. Use permanent, unique account and project IDs. Each project grant must identify an active CMS user belonging to its account. The `client` role reads project updates, downloads assigned files, and participates in the project conversation. The `staff` role can also post updates. Restart the service after reviewing changes to the configuration. Existing conversation history is bound to the account and project IDs. Keep those IDs reserved after removing projects.

Add each attachment to its project's `files` array with a unique resource key, user-facing label, private filename, size in bytes, and configured SHA-256. Each private file must be an operator-owned regular file in the private directory, have mode `0600`, and be at most 8 MiB. Use a private directory with mode `0700`. The service checks size and digest before delivery and returns private attachments only to authorized project users.

## Private routes

| Route | Access |
| --- | --- |
| `GET /v1/projects` | Lists only projects explicitly assigned to the signed-in user. |
| `GET /v1/projects/:id` | Returns authorized project information and attachment descriptors. |
| `GET /v1/projects/:id/messages?before=ID` | Lists up to 25 current project messages and a continuation cursor. |
| `POST /v1/projects/:id/messages` | Posts `{request_id, body}` from a project client or staff member. |
| `GET /v1/projects/:id/updates?before=ID` | Lists up to 25 project updates and a continuation cursor. |
| `POST /v1/projects/:id/updates` | Posts `{request_id, title, body}` from project staff only. |
| `GET /v1/projects/:id/files/:key` | Downloads one authorized attachment. |

Use a UUID as `request_id` and reuse it with the original payload on retry. Use unique UUIDs for distinct messages. Unauthorized project and file IDs produce a generic 404. When the extension is deactivated, private routes stop serving portal content. Messages and updates stay in the operator-managed SQLite file. Apply your client's retention and backup schedule to it and the attachment directory.

## Verify against CMS

Run `npm run package` and `npm run test:cms` with a local Kujo CMS repository and installed Kujo runtime. Set `CMS_REPOSITORY` when running from an extracted archive or an alternate directory. Set `KUJO_BIN` if the runtime is outside your PATH. The test starts an isolated CMS, verifies the exact archive pin and exercises genuine CMS sessions.

Set `PORTAL_RUN_BROWSER=1` on that command to exercise the installed
workspace with Python Playwright and Chromium. Set `PORTAL_CHROMIUM` when
using an existing browser executable instead of Playwright's bundled one.

## Read the combined project timeline

`GET /v1/projects/:project/activity` interleaves authorized client messages and staff updates in newest-first posting order. Each record identifies its kind. Follow `next_before` with the existing cursor syntax. The native CMS session and that exact project's grant are required.

## Filter, catch up, and summarize activity

`/activity` accepts optional `kind=message|update`, `role=client|staff`, and a `limit` of 1–50. Use `before` for older pages or `after` to catch up in ascending ID order and continue from `checkpoint`. `/activity-summary` reports per-kind counts and the newest ID without loading posts. These routes require the current project grant.
