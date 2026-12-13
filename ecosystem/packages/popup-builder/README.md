# Popup Builder for Kujo CMS

Run accessible, first-party promotional dialogs from an operator-managed configuration file. The included browser module works with any HTTPS frontend that can proxy the package's same-origin routes. It uses the CMS public extension catalog to disable new displays when the installed package is inactive.

## Install and connect

1. Run `npm test` and `npm run package` under Node.js 24.22.1+ or 26.12.1+. Verify the detached ZIP digest and upload with an exact expected pin. Activate Popup Builder in CMS.
2. Set `CMS_ORIGIN` and optional `POPUP_CONFIG` to the path of your reviewed JSON file. Run `npm start`. The service listens on `127.0.0.1:4316` by default. Route the four `/popup/` endpoints to it under your existing site's origin. A missing config displays no promotions.
3. Add `<link rel="stylesheet" href="/popup/style.css">`. In an existing first-party module, import `mountPromotions` from `/popup/client.mjs` and await it after the document is ready. Use the returned cleanup function when a client-side router replaces the page. Mount again after a client-side navigation if routing uses `pushState`.

A button-triggered promotion uses a native `<button type="button" data-promotion-open="your-promotion-id">`. Add the button only where its configured campaign and route apply. A delay trigger runs after 1.5–60 seconds while the page is visible. Before displaying a dialog, the browser checks activation again and enforces the current route, schedule and consent. Exact and segment-prefix route matching use the pathname only.

## Campaigns and consent

Preview scheduled matches before deployment with
`npm run --silent preview -- examples/promotions.json /shop 2027-06-15T12:00:00Z`.
The command runs offline and lists the matched IDs, trigger, cap and consent
requirement. Visitor consent, visibility and browser history are checked at display time.

Use `examples/promotions.json` to see the fields, ISO UTC schedule boundaries, required campaign identifiers and frequency controls. Operator-approved messages render as text. A card may link to a site-relative or HTTPS destination. The campaign identifier is exposed on the open dialog as `data-campaign` for first-party associations. The package does not track impressions, conversions or visitor identities.

Set `requires_consent` to true when even a memory-only dialog needs explicit permission. Pass `mountPromotions({ hasConsent: () => yourConsentManagerAllowsPromotions() })` and dispatch `new Event("kujo:promotional-consent")` on `window` when the value changes. The callback must return the literal boolean `true` to grant consent. Withdrawing consent closes a dialog that depended on it and prevents further storage access.

The `document` cap allows one display of each promotion per loaded document and uses no browser storage. A `rolling` cap uses local storage only with the explicitly granted consent above. It stores only bounded timestamps keyed by operator-controlled promotion and campaign IDs. Rolling promotions stay hidden if permission, storage or cap data is unavailable. The cap applies per browser origin and storage partition. Simultaneous tabs can race the local storage update, so the rolling cap is not a cross-tab delivery guarantee.

Dialogs use native modal focus behavior, Escape handling, a close button, accessible text labels and focus restoration. They use no animation. This package does not inject a global consent UI and does not need CMS bearer credentials. Review the example before enabling it on a live site.

Run optional `npm run test:browser` with Python Playwright and its installed Chromium (or set `POPUP_CHROMIUM` to a compatible executable) to verify keyboard focus, route targeting, consent and frequency end to end.

A promotion can declare exclusion rules in `exclude`. Optional integer
`priority` (0–100) breaks scheduling ties. Delay rules whose timers would
finish outside the schedule are skipped. Add `--explain` to the offline
preview to list route and schedule decisions and whether each delay fits.

An optional `appearance` object selects `palette` (light, sand, or ink),
`placement` (center or bottom), and `width` (compact, standard, or wide).
The dialog still moves focus to the close control when it opens and returns
focus when dismissed. A visible promotion closes at the scheduled end.
