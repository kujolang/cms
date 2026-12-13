# Page Builder

Compose private drafts with the searchable Block library. Click a block
to append it or drag it to an insertion point. Edit content in labeled
fields with live preview. Drag a block by its handle to reorder it or
move it into a column or accordion item. The Up and Down controls offer
the same reordering within a section using a keyboard or touch.

All twelve Content Blocks have editors: headings, text, images, galleries,
video, buttons, lists, quotes, columns, tables, accordions, and features.
Choose a layout and switch between phone, tablet, and desktop preview
widths. Expand the preview for more room. Duplicate or remove blocks,
undo or redo local changes, and save explicitly or enable autosave for CMS
revisions. Incomplete required fields keep the last valid preview visible
until corrected.

Open **Page styles** to set the palette, typeface, and block spacing.
Use **Block styles** on any block for its surface, alignment, padding,
corners, width, and text size. Copy and paste a block’s styles to carry the
same treatment across a draft. Reset either level to the theme defaults.
Styles are saved and restored with the same draft revisions as content.
The style choices also render on published pages that load the current
Content Blocks renderer and stylesheet.

Register the pinned ZIP, activate Content Blocks and Page Builder, and
run `npm start` with `CMS_ORIGIN` and optional
`PAGE_BUILDER_PORT` (4341). Bind the operator UI to a private origin.
Set `PAGE_BUILDER_ORIGIN` if its exact origin differs from loopback and
preserve its Host header. Open the editor and supply a current CMS
editor session and draft entry ID. Switch drafts with the same session
or enter a replacement session as needed. The editor holds the session in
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
