# First-party theme runtime

This internal support directory covers the common published-entry transport,
bounded HTTP server, same-origin discovery, safe HTML helpers, local demo
import, and package build. Individual themes own their visual templates,
styles, content models, tests and licenses. Their source ZIPs bundle the exact
runtime files needed to run them from a separate directory. The intake never
executes these files inside CMS.

Published entry details can emit Schema.org JSON-LD for their content type.
The runtime uses public CMS titles, excerpts, canonical URLs, images, and
available fields such as an event's scheduled start. Entries that opt out
of indexing or carry a restriction marker are excluded. Operator workflows
and optional plugins still own authoritative pricing, availability, ratings,
and account details.

Each theme can use and ship a different public runtime. Keep shared changes
compatible with previously built theme sources or release a new package
version with the change.

All first-party themes accept site_language (a language tag) and text_direction
(auto, ltr or rtl). This identifies the content language and sets reading order.
Interface labels still require translation. Published /page/:slug details use the
bundled Content Blocks renderer for valid nonempty meta.blocks documents. Keep
the prose body for fallback. When updating the renderer, synchronize blocks.mjs
and blocks.css from content-blocks/src into this kit and Journal app/public.
Run node --test ecosystem/scripts/verify-theme-presentation.test.mjs from the
repository root before packaging.

Academy requests published lesson and instructor associations before pagination.
GET /v1/entries accepts relationship=course_slug for lesson or instructor_slug
for course together with parent_slug. Legacy hosts are scanned in bounded pages
(up to 10,000 rows, 1,000 matches and the request deadline). Over-budget joins
fail explicitly instead of returning an incorrect empty course.
