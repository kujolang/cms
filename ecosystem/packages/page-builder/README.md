# Page Builder

Compose drafts with portable Content Blocks. Add reusable headings,
text, images, feature sections and two-column starters. Edit the
underlying validated field values, reorder with drag and drop or
keyboard-operable buttons, choose a layout, preview desktop, tablet
and phone widths and undo local changes. Explicit autosave creates CMS
revisions through the normal entry composition API.

Register the pinned ZIP, activate Content Blocks and Page Builder, and
run `npm start` with `CMS_ORIGIN` and optional
`PAGE_BUILDER_PORT` (4341). Bind the operator UI to a private origin.
Set `PAGE_BUILDER_ORIGIN` if its exact origin differs from loopback and
preserve its Host header. Open the editor and supply a current CMS
editor session and draft entry ID. The editor holds the session in
memory. The service validates the blocks and rejects records changed
since the last known draft version.

The editor previews CMS-managed filesystem image paths under `/media/`
up to 4 MiB. External media and video files are blocked in the private
preview. Published themes control their own media rendering.

If a draft contains invalid stored blocks, the editor opens an empty replacement canvas with autosave disabled. The existing data stays in place until a manual save creates a repair revision. The draft body and unrelated metadata are preserved.

A renderer that already supports `meta.blocks` can render the same
CMS document. Themes may apply `meta.page_builder.layout` as a presentation
hint. Published entries need a CMS editorial draft before composition.
No arbitrary script blocks are supported.

Draft tokens include the current prose and other native composition fields.
A guarded save protects edits that arrive at the same timestamp or during
composition. Equivalent block property order does not create a revision.
Layout edits preserve other Page Builder settings. If the entire metadata
value is malformed, repair it in CMS before opening the composition.
