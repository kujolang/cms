# Content Models

Build independently with `npm test` and `npm run package`. Register the
digest-pinned archive and activate it in CMS. Run `npm start` with
`CMS_ORIGIN` set to the trusted CMS HTTP loopback or HTTPS origin. The editor
runs at `http://127.0.0.1:4331` by default. If you give it a private ingress,
set `MODELS_ORIGIN` to the exact editor origin and preserve its Host header.

Open the editor, enter a current CMS operator session with
`admin.settings` permission and choose a model or start a new one. The page
keeps the identity in the session input and sends it only to the editor server.
The editor delegates authenticated writes to the configured CMS without a
separate admin token. It does not log or store the session.

- Configure field types, labels, required checks, bounds and choices with form
  controls. Add nested fields inside groups and repeatable groups.
- Assign existing CMS taxonomies from the checkbox list. A preview shows new
  and removed assignments and counts entry term links that will be preserved.
  Assignments are portable model metadata in `supports.content_models.taxonomies`.
  CMS continues to manage entry-to-term relationships separately.
- Import and export `kujo.cms.content-model/v1` definitions. Import loads an
  editable draft until you approve its preview.
- Preview up to 500 existing entries before editing an installed model. The
  result separates published, draft and other entries and identifies validation
  conflicts without exposing raw entry values. Apply requires a fresh
  conflict-free preview. If paged CMS results change, repeat the review before applying. An incomplete page, duplicate entry, or changed total invalidates the preview.
- Use **Preview a saved field rename** to see how many published and draft
  entries an atomic CMS rename would affect. This operation never writes.
  Use the CMS content CLI for an approved rename.

Run `CMS_REPO=/path/to/cms npm run test:cms` after packaging to test against
a disposable native CMS. Set `CHROME_BIN` to a local Chromium executable to
include visual model editing, taxonomy assignment, import/export and preview.

Use a maintenance window for a schema edit where another operator is editing
the same content type directly in CMS. The editor checks current model state
again before saving and serializes writes in its process. Data backfill and
destructive migration are outside this editor. Keep an exported model and
CMS backup if you need to restore the previous definition.

Review added, changed and removed field keys before saving. Removed taxonomy
links show counts by publication status. A saved model using a newer schema
requires a version-aware editor. The authenticated `POST /v1/models/sample`
accepts `{model,values}` and validates example values without saving.
The visual editor supports normalized text, whole numbers, date ranges,
non-empty groups and unique repeater keys.
