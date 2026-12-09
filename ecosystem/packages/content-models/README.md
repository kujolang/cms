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

- Define field types, labels and required checks, with optional JSON for
  per-type details such as allowed values or nested fields.
- Select taxonomies that already exist in CMS by key. The assignments are
  portable model hints in `supports.content_models.taxonomies`, available
  to Studio or a frontend adapter. Core CMS continues to manage actual
  entry-to-term relationships.
- Import and export `kujo.cms.content-model/v1` definitions.
- Preview up to 500 existing entries before a custom field edit. Preview
  describes validation conflicts without exposing raw entry values. Apply
  requires an unchanged preview and refuses to write when conflicts exist.

Use a maintenance window for a schema edit where another operator is editing
the same content type directly in CMS. The editor checks current model state
again before saving and serializes writes in its process. Data backfill and
destructive migration are outside this editor. Keep an exported model and
CMS backup if you need to restore the previous definition.
