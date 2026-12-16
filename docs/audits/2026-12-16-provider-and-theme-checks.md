# Provider, permission and theme checks · 2026-12-16

This updates [the catalog and workflow audit](2026-12-16-catalog-and-workflows.md). The starting points were CMS 957ad17 and Studio 89d4215. The tested implementations are CMS 7cc7066 and Studio 0a688b1 on the expansion branches. Extension packages remain at 1.0.0. No site was migrated and no customer records were changed.

## Operator boundaries

The previous Studio screen used one extension-management capability for both kinds of administrator. Plugin-only operators could reach AI controls that used a server credential. Native Studio discovery, connector changes and probes now use the signed-in operator session. Discovery does not share cached results across users. A platform identity without a native session requires full site permission to use AI administration. Models require a native session, settings administration and write access. Invalid plugin status values now return HTTP 400 instead of deactivating the plugin.

Studio navigation, direct views, API, first render and refreshed installed counts use the same role distinctions. A plugin runtime probe requires both plugin and connector administration. The CMS test installs all 50 archives and compares the 34 manifest abilities with HTTP, CLI and STDIO MCP discovery for each of cms.write, admin.plugins and admin.settings plus cms.read. For each restricted role the test attempts every excluded operation through all three interfaces. Analytics and Forms Builder exercise successful reporting with private fixture data. A native Studio regression checks separately scoped users, direct requests, parity with CMS tool discovery and revoked sessions. These checks cover registered abilities. Standalone provider endpoints have their own credentials and roles.

## Provider evidence

| Connector | Tested behavior | Independent check still needed |
| --- | --- | --- |
| [Payments](../../ecosystem/packages/payments/README.md) | An operator compares the recorded session against a fresh Stripe test-mode read. The test detects a state difference, rejects a different total and observes no Commerce writes. The separate Commerce test exercises settlement and late-payment review. | Compare a known sandbox order with the Stripe test dashboard and fulfillment record. No live-money mode was enabled. |
| [Social Publisher](../../ecosystem/packages/social-publisher/README.md) | A reviewer rechecks an existing delivery using the stored destination, version and provider reference. Tests cover Mastodon edits, stale revisions, role denial and Bluesky verification without a second post. | Check previously delivered, approved test posts using each account. No messages were sent to a public network. |
| [Privacy Manager](../../ecosystem/packages/privacy-manager/README.md) | A separate manager can dispatch a confirmed deletion to a configured gateway. A loopback service checks stable request identity, account and cutoff, then returns a mismatched subject followed by a matching receipt. Only the matching result is recorded. Retry after completion sends nothing. | Use a disposable account on a separately operated gateway. Verify that records through the cutoff are gone and newer records remain. Check retained backups separately. |

The gateway is disabled until configured. A receipt can also represent a manual attestation. The audit action differentiates its origin. Keep gateway credentials server-side. Do not retry against a different service if a response was lost.

## Theme evidence

All 30 ZIPs were installed and seeded against disposable CMS databases. The [journey list](../../ecosystem/scripts/theme-journeys.json) names a distinct visitor destination for each theme. Chromium at 375 and 1280 CSS pixels tested keyboard reachability, navigation, return, viewport overflow, main landmarks, headings and control names. A separate [local Playwright run](../../scripts/test-theme-touch.mjs) tapped the same destinations in WebKit using an iPhone 13 profile, read the accessibility snapshot, checked width and returned home. All 30 passed in each run. Emulation cannot establish physical touch or speech behavior.

Venue uses event-local IANA time with UTC fallback. Calendar and detail pages now agree on sold-out or cancelled events and suppress event ticket actions. The [Linux qualification](https://github.com/kujolang/cms/actions/runs/49846609241) verified all 29 candidate builds against Journal, including promotion, draft exclusion and rollback. The intermediate acceptance run rejected the old Venue digest. The recorded matrix now uses the newly verified archive and Workcell receipt.

The first Linux browser run failed on seven initial navigations. A [diagnostic run](https://github.com/kujolang/cms/actions/runs/49843929287) logged seven initial HTTP 503 responses alongside upstream timeouts. Retrying allowed those pages to load. The final change instead limits concurrent CMS JSON reads to two per render in the 29 shared-kit themes. Queued work checks the original deadline before starting. Journal uses a separate renderer. A deterministic test requests 12 reads, checks that only two start before cancellation and verifies a fresh request completes all 12. The final browser check requires HTTP 200 on the first attempt, with no retry. The shared-kit change does not add a cache or extend request deadlines.

For physical testing, open the seeded home page of each theme on an iPhone with VoiceOver and an Android phone with TalkBack. Navigate by landmark, then by link, to the destination recorded in the keyboard check. Confirm the spoken label identifies the destination, activation reaches the expected heading, Back restores a usable focus position and large text leaves controls reachable. Record the device, OS, assistive technology, theme digest, route and observed result. No physical device or device-lab session was available for this run.

## Reproduction

From CMS, use the pinned dependencies and browser setup in the expansion acceptance workflow. Run the package tests and rebuild ZIPs before archive tests. Run the Studio commands from the matching Studio checkout with CMS_REPO pointing at CMS.

```sh
node --test ecosystem/scripts/verify-plugin-reporting.test.mjs
node --test ecosystem/scripts/verify-theme-journeys.test.mjs
node --test scripts/test-theme-touch.mjs
node --test ecosystem/scripts/catalog.test.mjs ecosystem/scripts/verify-release-certification.test.mjs
COMMERCE_SOURCE="$PWD/ecosystem/packages/commerce/src/server.mjs" npm --prefix ecosystem/packages/payments run test:commerce
node ecosystem/scripts/certify.mjs --summary
```

Set CMS_ABILITY_MCP_BRIDGE and CMS_PAGE_BUILDER_CHROMIUM as in CI to include the bridge and browser tests. The local touch test used playwright-core 1.66.0 and its WebKit binary. Set CMS_PLAYWRIGHT_CORE to the absolute path of its index.mjs when installed outside the checkout. Local runs exited zero. The two fixture-dependent publication checks ran locally with the publishing factory fixture alongside four campaign checks. All six passed. Certification verified 99 entries and 90 artifacts with no pending or invalid items. No additional public tools, network polling, background jobs or runtime dependencies were added. Provider requests run only on explicit operator action. Production latency and device usability remain unmeasured.

[Studio integration](https://github.com/kujolang/cms-example/actions/runs/49851753311) passed npm run check with zero dependency audit findings and eight existing navigation warnings. The native settings test also checked 50 plugin and 30 theme manifests against wrong-role, wrong-site, anonymous and revoked sessions. The three ability permission groups contain 2 write, 14 settings and 18 plugin operations.

A later CI job timed out after a Page Builder browser startup failure left Chrome running. The test now keeps the Chrome profile separate from CMS fixture cleanup and escalates termination after three seconds. The local real browser test passed. A simulated unresponsive browser ignored SIGTERM during startup failure. The runner rejected the invalid browser, stopped the process and removed the profile instead of hanging.

[Final CMS acceptance](https://github.com/kujolang/cms/actions/runs/49851746091) passed the native release gate, 378 tests against the 50 plugin ZIPs, 327 combined checks and all 30 native package tests. All 30 theme journeys passed on first navigation without a retry, as they also did locally. The only two combined skips were covered by the local fixture run above. [The artifact guard](https://github.com/kujolang/cms/actions/runs/49851745895) also passed.
