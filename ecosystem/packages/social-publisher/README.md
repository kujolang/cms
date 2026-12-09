# Social Publisher

Social Publisher queues Mastodon text posts from CMS-authorized operators. A private preview includes the exact normalized text, content warning, visibility, destination account and UTC delivery time. A second operator approves that draft revision. A local scheduler sends only approved posts that are due.

## Configure

Copy `.env.example` to `.env` and run `node --env-file=.env src/server.mjs` with a supported Node runtime. Use one deployment per authorized instance and account, and keep the persistent SQLite directory private. Configure the provider's fixed HTTPS origin, numeric local account ID and local username. Use a user OAuth token explicitly authorized by the account holder with `read:accounts`, `write:statuses` and `read:statuses`. The connector revalidates the account before each delivery and checks the returned status and source. The provider token never enters CMS settings, previews or history.

Delivery defaults to disabled, including on a restarted process. Set `SOCIAL_PUBLISHER_ENABLE_DELIVERY=true` on the deployment after provisioning the approved account and reviewing the queue. `SOCIAL_PUBLISHER_FIXTURE=true` requires an HTTP loopback destination and labels the preview as simulated. Development verification exercises only a fake local Mastodon account and sends nothing to an external instance.

Both scheduled and manual processing require current CMS activation. If the plugin becomes inactive or CMS cannot verify its catalog, unsent work stays queued and can resume after activation returns. The connector checks again immediately before sending a provider post, after verifying the account.

Grant `social.edit` to writers and `social.approve` to reviewers through CMS roles. A combined-role user may create or approve posts but cannot approve their own draft. Writers see their own drafts. Reviewers can see the queue and verify account receipts. Use the existing CMS login/session flow and keep the connector's operator endpoints private. The connector accepts no user-supplied account, token, URL or provider API path.

## Draft, preview and approve

Use `Authorization: Bearer $CMS_SESSION` and JSON request bodies. The same draft request UUID can be retried with the same input.

| Request | Operation |
| --- | --- |
| `POST /v1/admin/posts` | Create a draft with a `request_id` UUID, `text`, `warning`, `visibility` and `deliver_at` UTC timestamp, including milliseconds |
| `GET /v1/admin/posts?offset=0` | List up to 25 visible posts |
| `GET /v1/admin/posts/<id>` | Read the preview, revision, receipt and audit history |
| `PATCH /v1/admin/posts/<id>` | Replace the draft fields with `expected_revision`; omit `request_id` |
| `POST /v1/admin/posts/<id>/approve` | Submit `{"decision":"approve","expected_revision":1}` from a different reviewer session |
| `POST /v1/admin/posts/<id>/cancel` | Cancel an unsent post with `{"expected_revision":1}` |
| `POST /v1/admin/posts/<id>/reconcile` | Verify an ambiguous delivery with `{"expected_revision":1,"status_id":"123456"}` |
| `POST /v1/admin/process` | Process one due job with `{}` if delivery is enabled and the session has approval permission |

Use at most 500 text characters and 100 content warning characters, with `public`, `unlisted` or `private` visibility. Post text and warning are plain text. Scheduling is local and bounded to 90 days. Set a current or future timestamp. The provider call publishes at job execution time and does not enqueue a separate remote schedule. Media, direct messages and other providers have no adapter in this release.

The scheduler keeps a durable job lease and a stable Mastodon Idempotency-Key against the approved revision. Definitive rate limits and transient credential checks retry on a bounded schedule. A dropped connection, a provider error after submission or an interrupted job with an unknown outcome moves to `needs_review`. The scheduler will not resend an ambiguous operation. A reviewer may link an existing provider status only if the fixed account, visibility, native source text, content warning and delivery timing match. Audit history records the reviewer and delivery decision. Post text and provider IDs remain private to the delivery queue and its authorized operators.

## Install and verify

Run `npm run package`, upload the ZIP to CMS Extensions and configure `service_url`. Set `CMS_PLUGIN_SOCIAL_PUBLISHER_BEARER` to the dedicated connector status bearer and activate the connector. The `plugin-social_publisher/social-summary` Ability exposes counts only.

Run `npm test` for private preview, separate approval, scheduling, verified local provider account, retry, ambiguous outcomes and source reconciliation. After packaging, set `CMS_REPO` and run `npm run test:cms` for digest-pinned installation, actual CMS identities and scoped roles, aggregate Ability and deactivation. No verification command accesses a real provider account.

[Mastodon status creation and idempotency](https://docs.joinmastodon.org/methods/statuses/#create) · [Mastodon account credentials](https://docs.joinmastodon.org/methods/accounts/#verify_credentials)
