# Changelog

## 1.0.0

- Add opt-in Bluesky public text delivery with a fixed PDS and account identity, approved draft revision, and recoverable AT URI receipts.

- Add private, revision-bound Mastodon drafts and scheduled delivery after independent CMS approval.
- Verify the authorized destination and status source, reusing a stable idempotency key for bounded safe retries.
- Preserve uncertain deliveries for operator reconciliation without automatic resubmission.
