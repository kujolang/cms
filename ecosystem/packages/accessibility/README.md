# Accessibility

Inspect a site document in its normal DOM. The browser module reports missing
image alt attributes, skipped headings, common unnamed form controls and
supported contrast measurements. Results contain structural locations and
remediation suggestions. They exclude page query strings and element contents.

```js
import { auditDocument } from "./src/index.mjs";
const report = auditDocument(document, { styleOf: getComputedStyle });
```

The contrast check handles opaque computed RGB text over opaque backgrounds.
Gradients, transparent overlays, images and unsupported backdrops are returned
in the skipped count. Keyboard operation, useful alt text, focus, screen
reader announcements and conformance require human review.

Run `npm test` and `npm run package`. Upload the resulting ZIP through the CMS
plugin route. Integrate the browser module into a trusted local audit or theme
adapter. Keep reviewed reports in a protected repository or storage location.

```sh
npm run cli -- contrast 0,0,0 255,255,255
npm run cli -- status before.json /page/demo image-alt-img-1 resolved > after.json
```

Compare findings against a fresh audit after changes. Each ordinal finding key
belongs to the page snapshot and may move when that page changes. Deactivating
the plugin leaves independently saved audit and remediation files intact.

Run the optional `npm run test:browser` with Python Playwright and Chromium.
Set `ACCESSIBILITY_CHROMIUM` to use an existing compatible Chromium executable.

## Carry explicit review matches into a new audit

Give durable components a unique lowercase `data-a11y-review-id` on the element that is audited. Use `npm run --silent cli -- reconcile PREVIOUS.json CURRENT.json` to carry `reviewed` status across position changes on the same origin, page, and finding type. Duplicate or unmarked elements and renewed failures previously marked resolved stay open for review.

## Audit names and scan coverage

The document audit adds checks for navigational link names, image-map areas, iframe titles, and duplicate review identifiers. Decorative images with `role=none` are skipped unless focusable. The output shows scanner coverage, including hidden candidates, selectors beyond the local cap, contrast availability, and review-ID discovery coverage.
