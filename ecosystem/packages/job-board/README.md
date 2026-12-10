# Job Board

Job Board reads published job listings and employer profiles from Kujo CMS and provides a public board, filtering, applications, and a private applicant workflow.

## Install

Run `npm run package`, verify the ZIP against `dist/release.json`, and upload the SHA-256-pinned ZIP through CMS Extensions. Set the plugin's `service_url` and activate it. Set `JOB_BOARD_CMS_ORIGIN`, `JOB_BOARD_PUBLIC_ORIGIN`, and a fresh `JOB_BOARD_STATUS_BEARER` of at least 32 characters. Configure the same status bearer in CMS as `CMS_PLUGIN_JOB_BOARD_BEARER`. Set the plain-text `JOB_BOARD_NOTICE`, its version in `JOB_BOARD_NOTICE_VERSION`, and a retention period between 1 and 365 days. Run `npm start` and route `/jobs/*` and the public API paths to the private connector listener. Keep the service bearer and administrative routes on trusted infrastructure.

## Publish a listing

Create the CMS content types `employer_profile` and `job_listing` via Content Types. The included examples are entry payloads that can be sent through CMS. Set the employer's display name in the entry title and publish it before publishing linked listings. Job listings specify a published employer slug, location, employment type, workplace type and an exact UTC closing timestamp. Allowed employment types are `full-time`, `part-time`, `contract`, `internship` and `temporary`. Allowed workplace types are `remote`, `hybrid` and `on-site`. Listings close automatically on the public board at their closing timestamp. Closing or withdrawing the employer profile also removes its listings from this board. The job record remains in CMS for operators.

| Public operation | Behavior |
| --- | --- |
| `GET /jobs` | Browse listings and apply from the browser. |
| `GET /v1/jobs?q=design&workplace=remote&employment=full-time&offset=0` | Search job titles, locations and employer names. The API returns 25 results per page, sorted by closest expiry. |
| `GET /v1/jobs/:slug` | Read a published open listing, its employer and the current application notice. |
| `GET /v1/employers/:slug` | Read a published employer profile. |
| `POST /v1/jobs/:slug/applications` | Send a version-four `request_id`, `name`, `email`, plain-text `message`, `consent: true` and the current `notice_version`. Success returns a receipt. Retry the same UUID and normalized data for the same receipt while the listing is open. |

## Review and retain applications

Use a current CMS user session as the bearer for operator endpoints. CMS administrators with `admin.settings` can administer all jobs. Reviewers with native `cms.write` or explicit `jobs.review` need an administrator to grant their CMS user ID access to each listing. Applicant data never appears in public responses or in the CMS entry metadata.

| Protected operation | Behavior |
| --- | --- |
| `POST /v1/admin/jobs/:id/scope` | Administrator sends `{"user_id":42,"enabled":true}` to grant access or `false` to revoke it. The job ID is the numeric CMS entry ID. |
| `GET /v1/admin/jobs/:id/applications?offset=0` | List up to 50 unexpired applications for a job. |
| `GET /v1/admin/jobs/:id/applications/:receipt` | Read application details in the assigned job. |
| `PATCH /v1/admin/jobs/:id/applications/:receipt` | Send `expected_version` from the detail and the desired `status`. Review can move from received to reviewing, from reviewing to shortlisted, and from shortlisted to hired. An open application can also be rejected or marked withdrawn. |
| `POST /v1/admin/jobs/:id/retention` | Administrator sends `{}` to preview expired records or `{"apply":true}` to remove only expired records in that job. Run this operation on your retention schedule. |
| `GET /v1/status` | Return the configured retention period with the separate service bearer. |

Applications are stored locally in a mode-0600 SQLite database with secure deletion enabled. Configure private storage and apply the retention period to backups and snapshots. Existing receipts keep the deadline established when submitted. Expired applications disappear from the reviewer API before a purge. The board accepts plain text only and has no file upload or outbound notification. Incoming application requests are limited per socket address and globally, so use an appropriate upstream limit when a reverse proxy presents a shared address. The catalog supports 500 published records per content type.

Run `npm test` for package checks. Run `npm run package` and `CMS_REPO=/path/to/cms npm run test:cms` for a real pinned CMS installation and workflow test.

## Review applicant workload by status

List a scoped job's retained applications at `GET /v1/admin/jobs/:id/applications?status=reviewing`. Follow `next_offset` for another page. `GET /v1/admin/jobs/:id/overview` returns counts for all workflow states and a total without returning any applicant fields. Both require the existing job grant and reviewer permission. Expired records are excluded.

## Listing discovery and applicant review

Public listing results support a pinned employer slug, `sort=title` or `sort=closing`, and a page size of 1–50. Follow `next_offset` for the next set of filtered jobs. Catalog pages must stay coherent during collection. Applicant reviewers can independently set a 1–50 page size and see available transitions on each currently authorized detail response.
