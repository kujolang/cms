# Directories

Define typed listing content, submit drafts as a CMS user, moderate listings
in the normal Studio content workflow and filter publication archives by
text, taxonomy terms or exact custom values. The model uses the same
`supports.custom_fields` and `meta.custom_fields` formats as Custom Fields.

```sh
npm test
npm run package
npm run cli -- model http://127.0.0.1:4200 examples/properties.json
npm run cli -- submit http://127.0.0.1:4200 examples/properties.json listing.json
npm run cli -- search http://127.0.0.1:4200 examples/properties.json filters.json
```

Set `CMS_API_TOKEN` to a scoped operator credential for model and draft
creation. The operator supplies a title, slug, description, configured
field values and optional CMS term IDs. The package uses an idempotency
key for writes and always creates a draft. Publish or return drafts for
editing using the existing CMS administration. The template renderer must
escape listing content in its HTML context.

Public searches use the anonymous CMS API and inspect at most 300
published records. The output identifies a partial inventory as
truncated. Use the module directly over public delivery records from a
trusted adapter. JSON filters support `query`, numeric taxonomy `term`,
exact `field` / `value`, `offset` and `limit`.

The ZIP registers the plugin, whose library is loaded by the chosen
frontend adapter. Removing the adapter stops its interactions.
Content, drafts and moderation history remain in CMS.

Use `sort:"title"` for an alphabetical archive with slug tie-breaking. Omit sorting to keep upstream order. `next_offset` continues within the matching published listings from the same bounded scan.

The search input supports `terms` (match all listed taxonomy IDs), `filters` (exact typed custom-field matches), and `ranges` (inclusive numeric `min` / `max` bounds). Use `sort: "field"`, a configured numeric `sort_field` and optional `descending: true` to compare numeric listing attributes. Text search matches accented Latin words when the query omits their diacritics and preserves meaningful marks in other scripts.
