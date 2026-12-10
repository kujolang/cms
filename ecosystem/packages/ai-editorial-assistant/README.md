# AI Editorial Assistant

Create human-reviewed outlines, drafts, rewrites, summaries, metadata
ideas and source-based research notes. Choose CMS entry IDs and authorize
one provider request. The service reads only the entries that the current
operator can access and caps the selected source material. A verified
citation means the cited text appears in the chosen source. Editorial
review remains necessary to evaluate the proposal's claims.

Register and activate the pinned plugin. Run `npm start` with
`CMS_ORIGIN`, `EDITORIAL_PROVIDER_ORIGIN`, `EDITORIAL_PROVIDER_KEY` and
`EDITORIAL_MODEL`. The local service uses a configured chat-completions
provider and calls only its fixed `/v1/chat/completions` path.
Choose a provider that may receive the selected unpublished material.
The model receives source excerpts and the brief with no tools.

From a trusted server call `POST /v1/proposals` with the current CMS
session authorized for `editorial.assist` and access to the source entries.
An assistant may send its own drafts. Sending another author's draft requires
`editorial.assist_drafts` or broader editorial administration permissions.
Use `mode`, `sources`, `brief` and explicit `allow_provider: true`.
Output includes source IDs, excerpt digests, quotations, open questions
and a human-review flag. The endpoint only returns a proposal.
Use editorial workflow for revisions and publication decisions.

Run `npm test` and `npm run package`. The test provider is local and
no external model call occurs.

## Preflight the source selection

Send `POST /v1/proposals/preflight` with the same mode, source IDs and brief to inspect the authorized source metadata, truncation and text byte counts without a provider call. Pass the returned `review_sha256` values in source order as `expected_source_sha256` alongside `allow_provider: true` when submitting the proposal. Changes to the bounded source material are rejected before provider invocation.

## Bind an editorial proposal to its reviewed prompt

Preflight supports `source_policy=published` for a narrower source selection, reports exact UTF-8 excerpt sizes and returns a `prompt_sha256`. Copy it into `expected_prompt_sha256` to bind the mode, brief, policy, and source material before approving the provider call. Citation evidence includes excerpt line spans and collapses repeats. The response must contain meaningful proposal text and questions.
