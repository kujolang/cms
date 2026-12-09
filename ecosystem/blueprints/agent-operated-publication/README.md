# Agent-Operated Publication

The fictional brand for this blueprint is **The Yard Signal**. See [blueprint.json](blueprint.json) for versioned extensions, public demo entries, configuration, setup, validation and recovery. The illustrated WebP is original fixture artwork included in this archive.

Run the bundled installer in `runtime/cli.mjs` with `blueprint.json`. Use a disposable CMS instance with the listed release versions active and fixture credentials in the environment.

```sh
node runtime/cli.mjs validate blueprint.json
node runtime/cli.mjs preview blueprint.json
node runtime/cli.mjs apply blueprint.json --publish-demo
```

Start Publishing House with an approved local Factory checkout and commit, a
private persistent database, and an already verified local package at
`approval_required`. Start Editorial Workflow with its own private database.
Configure both connector URLs in CMS. The fixture uses a retained demo run
and a local AI Editorial Assistant response.

1. Use an authorized CMS editorial session to POST `run` and `sha256`
   to Publishing House's `/v1/preview`. Inspect the article and its
   provenance. POST those same values with `"reviewed_draft": true` to
   `/v1/draft`. Save the returned CMS entry ID. Dispatch keeps the draft
   private.
2. A CMS administrator assigns the entry to a writer and a separate reviewer
   through Editorial Workflow's `POST /v1/workflows`. The writer uses
   `request_review` and the reviewer uses `approve` at
   `POST /v1/workflows/<entry-id>/actions`. For each action, use the current
   workflow version as `expected_version` and the assigned person's CMS session.
3. The reviewer uses the same workflow actions endpoint to run `schedule`
   with a future ISO 8601 UTC instant in `at`. Check the assignment calendar
   and the protected CMS entry revisions. The pre-schedule revision retains
   the reviewed draft and the Factory run, package, article and commit
   provenance. A read-only user has no access to that revision or assignment.
4. Run the native CMS scheduler at or after the scheduled time. An authorized
   CMS operator may run it with `POST /v1/entries/scheduler/run`. The
   assigned reviewer then uses Editorial Workflow's `sync` action and checks
   the public Dispatch route. For an immediate release after independent
   approval, the assigned reviewer can choose `publish` instead of `schedule`.

Restore the CMS backup or reconcile a pending workflow through its existing
reviewer actions. Keep the operator's session and local Factory evidence in
the protected workflow.
