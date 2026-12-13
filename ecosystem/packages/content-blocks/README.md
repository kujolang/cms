# Content Blocks

Content Blocks is a portable, framework-neutral editor and renderer contract for
Kujo CMS. The document lives under the entry's `meta.blocks` field and follows
`kujo.cms.blocks/v1`. Add the renderer to a trusted theme or administration
adapter. The module exposes no mutation, public WebMCP, or credential surface.

## Author and preview

Copy [the field guide](examples/field-guide.json) as a starting pattern or build
a document with the structure below.

```json
{"schema":"kujo.cms.blocks/v1","blocks":[{"type":"text","text":"A paragraph."}]}
```

```sh
npm test
npm run validate -- examples/field-guide.json
npm run render -- examples/field-guide.json
npm run package
```

Install the ZIP through the CMS package upload route or `cms-extensions.sh
plugin:install-zip`. Registration keeps the package and tracks activation. The
adapter must load this reviewed module explicitly. Use `validateDocument` in the
editor before submitting the usual versioned CMS entry write, and use
`renderDocument` in the public theme after fetching the published entry. Keep
the existing prose representation so other themes can still render the entry.

```js
import { renderDocument } from "./src/blocks.mjs";
const { blocks } = JSON.parse(publishedEntry.meta_json);
const html = renderDocument(blocks);
```

An invalid block document throws a `TypeError` with a field path. Handle it
at the renderer boundary and fall back to the entry's standard prose. Fields
are plain text and rendered as escaped HTML. Asset and action URLs accept
site-relative paths and HTTPS. Video uses direct MP4/WebM and a required VTT
captions track. Cross-origin media may require CORS. Restrict media origins
with the site's Content Security Policy.

The JavaScript accepts text, headings, images, galleries, videos, action links,
columns, quotations, tables, native accordions and feature sections. Set a table's optional `row_headers` to `true` when its first column names each row. Those cells must contain text and render with `scope="row"`. Load `src/blocks.css` when a document uses the optional `appearance`
object or a block uses the optional `style` object. Otherwise the stylesheet
remains optional. Pages support palette, typeface, and rhythm. Individual blocks
support surface, padding, alignment, corners, width, and text size. The renderer
generates fixed class names from the exported `pageDesign` and `blockDesign`
choices. Existing unstyled documents render their original markup. Nested sections and
total document size are bounded. Use CMS authorization and revisions to store
and recover block edits. No separate database migration is required.

Keep at least one adapter verified when upgrading. Disable rendering by
removing the adapter or checking the installed plugin activation before
loading optional blocks. The underlying entry metadata survives deactivation.

To verify CMS storage and the publication boundary, run `npm run test:cms`
with `CMS_BASE_URL` and `CMS_API_TOKEN` for a disposable CMS. The check writes
a draft and a published fixture and renders the public result.

A `list` takes `ordered` and text `items`. Images accept a pair of intrinsic `width`
and `height` values. Set `caption_language` and `caption_label` together for a
non-English video track, `cite` for an approved quotation source URL, or
`heading_level` on a feature to fit the surrounding heading hierarchy.
