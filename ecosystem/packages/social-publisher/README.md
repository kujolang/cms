# Social Publisher

Social Publisher queues Mastodon or Bluesky text posts from CMS-authorized operators. A private preview includes the exact normalized text, content warning, visibility, destination account and UTC delivery time. A second operator approves that draft revision. A local scheduler sends only approved posts that are due.

## Configure

Copy `.env.example` to `.env` and run `node --env-file=.env src/server.mjs` with a supported Node runtime. Use one deployment per authorized instance and account, and keep the persistent SQLite directory private. Configure the provider's fixed HTTPS origin.

- **Mastodon** is the default. Set the numeric local account ID, local username, and a user OAuth token explicitly authorized by the account holder with `read:accounts`, `write:statuses` and `read:statuses`.
- **Bluesky** requires `SOCIAL_PUBLISHER_PROVIDER_TYPE=bluesky`. Set the operator-verified PDS origin for the account, `SOCIAL_PUBLISHER_PROVIDER_ACCOUNT` to its handle, `SOCIAL_PUBLISHER_PROVIDER_ACCOUNT_ID` to its PLC DID or host-only web DID, and `SOCIAL_PUBLISHER_BLUESKY_APP_PASSWORD` to a dedicated, revocable app password without DM access. This adapter opens a fresh PDS session per delivery or reconciliation and is designed for small queues within the PDS login limits.

The connector revalidates the account before each delivery and verifies the resulting provider record. Provider credentials never enter CMS settings, previews or history.

Delivery defaults to disabled, including on a restarted process. Set `SOCIAL_PUBLISHER_ENABLE_DELIVERY=true` on the deployment after provisioning the approved account and reviewing the queue. `SOCIAL_PUBLISHER_FIXTURE=true` requires an HTTP loopback destination and labels the preview as simulated. Development verification uses local provider fixtures.

Both scheduled and manual processing require current CMS activation. If the plugin becomes inactive or CMS cannot verify its catalog, unsent work stays queued and can resume after activation returns. The connector checks again immediately before sending a provider post, after verifying the account.

Grant `social.edit` to writers and `social.approve` to reviewers through CMS roles. A combined-role user may create or approve posts but cannot approve their own draft. Writers see their own drafts. Reviewers can see the queue and verify account receipts. Use the existing CMS login/session flow and keep the connector's operator endpoints private. The connector accepts no user-supplied account, token, URL or provider API path.

## Draft, preview and approve

Use `Authorization: Bearer $CMS_SESSION` and JSON request bodies. The same draft request UUID can be retried with the same input.

| Request | Operation |
| --- | --- |
| `POST /v1/admin/posts` | Create a draft with a `request_id` UUID, `text`, `warning`, `visibility` and `deliver_at` UTC timestamp, including milliseconds |
| `GET /v1/admin/posts?offset=0` | List up to 25 visible posts. Use `state=needs_review` or another exact queue state to filter within the caller's scope. |
| `GET /v1/admin/posts/<id>` | Read the preview, revision, receipt and audit history |
| `PATCH /v1/admin/posts/<id>` | Replace the draft fields with `expected_revision`; omit `request_id` |
| `POST /v1/admin/posts/<id>/approve` | Submit `{"decision":"approve","expected_revision":1}` from a different reviewer session |
| `POST /v1/admin/posts/<id>/cancel` | Cancel an unsent post with `{"expected_revision":1}` |
| `POST /v1/admin/posts/<id>/reconcile` | Verify an ambiguous delivery with `{"expected_revision":1,"status_id":"123456"}` |
| `POST /v1/admin/process` | Process one due job with `{}` if delivery is enabled and the session has approval permission |

Mastodon accepts up to 500 text characters and 100 content warning characters, with `public`, `unlisted` or `private` visibility. Bluesky accepts public plain text up to 300 graphemes and 3,000 UTF-8 bytes with an empty `warning`. Scheduling is local and bounded to 90 days. Set a current or future timestamp. The provider call publishes at job execution time. Media, rich text facets and direct messages are outside this package.

The scheduler keeps a durable job lease and a stable Mastodon Idempotency-Key against the approved revision. Bluesky creates a record with a TID derived from the recorded delivery attempt and verifies its URI, CID and source. Definitive rate limits and transient credential checks retry on a bounded schedule. A dropped connection, an uncertain provider response or an interrupted job moves to `needs_review`. The scheduler will not resend an ambiguous operation.

To reconcile a Mastodon delivery, supply its numeric provider status ID. To reconcile a Bluesky delivery, supply the exact `reconciliation_status_id` shown in the private queue. It is the record's full AT URI. The reviewer can link the delivery only if the provider's source matches the original approved attempt. Audit history records the reviewer and outcome. Queue data stays private to authorized operators. The Bluesky provider publishes the approved text publicly.

## Install and verify

Run `npm run package`, upload the ZIP to CMS Extensions and configure `service_url`. Set `CMS_PLUGIN_SOCIAL_PUBLISHER_BEARER` to the dedicated connector status bearer and activate the connector. The `plugin-social_publisher/social-summary` Ability exposes counts only.

Run `npm test` for private preview, separate approval, scheduling, verified local provider account, retry, ambiguous outcomes and source reconciliation. After packaging, set `CMS_REPO` and run `npm run test:cms` for digest-pinned installation, actual CMS identities and scoped roles, aggregate Ability and deactivation. No verification command accesses a real provider account.

[Mastodon status creation and idempotency](https://docs.joinmastodon.org/methods/statuses/#create) · [Mastodon account credentials](https://docs.joinmastodon.org/methods/accounts/#verify_credentials) · [Bluesky post schema](https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/feed/post.json) · [AT Protocol TIDs](https://atproto.com/specs/tid) · [Bluesky PDS rate limits](https://github.com/bluesky-social/bsky-docs/blob/main/docs/advanced-guides/rate-limits.md)

The operator queue accepts exact `visibility`, inclusive ISO UTC `from` and
exclusive `before` delivery timestamps. Use `order=scheduled` to see the
earliest delivery first. `next_offset` continues with the same filters.

Local receipt persistence failures leave the post in its reviewed delivery lease for existing interrupted-delivery recovery. Operators can reconcile it against the provider receipt.

After delivery a reviewer can POST expected_revision to /v1/admin/posts/ID/verify. The connector checks the saved provider reference against the current destination and approved copy. Verification never posts again or rewrites the original receipt. An unavailable provider is not proof of deletion.
