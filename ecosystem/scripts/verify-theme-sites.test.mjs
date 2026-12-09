import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { fixtureCms, listen, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);

async function startPublishedTheme(t, key, settings) {
  const { base, env, request } = await fixtureCms(t);
  const folder = key + "-theme";
  const release = JSON.parse(await readFile(join(repository, "ecosystem/evidence", folder + ".json")));
  const archive = await readFile(join(repository, "ecosystem/packages", folder, "dist", release.artifact));
  const upload = await fetch(base + "/v1/extensions/packages/upload", {
    method: "POST", headers: { Authorization: "Bearer " + env.CMS_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ expected_sha256: release.sha256, expected_kind: "theme", data_base64: archive.toString("base64") }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await upload.json();
  assert.equal(upload.status, 200, JSON.stringify(result.error));
  const installed = result.data;
  assert.equal(installed.manifest.key, key);
  assert.equal(installed.extension.status, "inactive");
  assert.equal(installed.package.sha256, release.sha256);

  const directory = installed.storage.install_root;
  await exec(process.execPath, ["seed.mjs", "--apply"], { cwd: directory, env: { ...process.env, ...env } });
  await request("/v1/themes/" + installed.extension.id + "/activate", { payload: {} });
  if (settings) {
    await patch(base, env, "/v1/themes/" + installed.extension.id, { config: {
      package_manifest: installed.manifest, storage: installed.storage, package: installed.package,
      settings: { ...installed.manifest.defaults, ...settings },
    } });
  }
  const root = pathToFileURL(directory + "/");
  const [{ createThemeServer }, { theme }] = await Promise.all([
    import(new URL("_theme-kit/server.mjs", root)), import(new URL("app/theme.mjs", root)),
  ]);
  const site = await listen(t, createThemeServer({ root, theme, cmsOrigin: base, siteOrigin: "https://documentation.example" }));
  return {
    request,
    async page(path, status = 200) {
      const url = site + path;
      let response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (status === 200 && response.status === 503) {
        await response.body?.cancel();
        await delay(150);
        response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      }
      assert.equal(response.status, status, path);
      return response.text();
    },
  };
}

test("Index serves actual versioned CMS guides, heading links, related guides and author code", { timeout: 25000 }, async t => {
  const { page, request } = await startPublishedTheme(t, "index");
  const home = await page("/");
  assert.match(home, /Keel documentation/);
  const current = await page("/docs");
  assert.match(current, /Documentation · 1\.0/);
  assert.match(current, /getting-started-v1"[\s\S]*?<ul><li><a href="\/document\/organizing-content-v1"/);
  const legacy = await page("/docs?version=0.9");
  assert.match(legacy, /getting-started-v0/);
  assert.doesNotMatch(legacy, /organizing-content-v1/);
  const results = await page("/docs?version=1.0&q=export");
  const resultsSection = results.slice(results.indexOf("<h2>Documentation"));
  assert.match(resultsSection, /exporting-content-v1/);
  assert.doesNotMatch(resultsSection, /getting-started-v1/);
  const guide = await page("/document/getting-started-v1");
  assert.match(guide, /href="#section-1"[\s\S]*?id="section-1"/);
  assert.match(guide, /<code>mkdir -p keel-demo\/posts/);
  assert.match(guide, /Related guides[\s\S]*?organizing-content-v1/);
  await request("/v1/entries", { payload: {
    content_type_key: "document", title: "Private upgrade plan", slug: "private-upgrade-plan",
    status: "draft", body: "Private upgrade plans", meta: { version: "1.0" },
  } });
  await page("/document/private-upgrade-plan", 404);
  assert.doesNotMatch(await page("/docs?q=private"), /private-upgrade-plan/);
});

test("Studio exposes project narrative, gallery, experience, services, testimonial and contact from CMS", { timeout: 25000 }, async t => {
  const { page } = await startPublishedTheme(t, "studio");
  assert.match(await page("/"), /Notes on design, reading and making/);
  assert.match(await page("/work"), /Print Room Notes/);
  const project = await page("/project/print-room-notes");
  assert.match(project, /Project images[\s\S]*?Edition on the worktop/);
  assert.match(project, /alt="Opened handmade publication with nearby prints"/);
  assert.match(await page("/services"), /Publication design/);
  assert.match(await page("/experience"), /2021–present/);
  assert.match(await page("/testimonials"), /Avery \(fictional\)/);
  assert.match(await page("/page/studio-contact"), /href="mailto:tess@example\.com"/);
});

const directories = [
  ["byline", [
    ["/", /href="\/newsletter\/subscribe">Newsletter/],
    ["/books", /A Map of Low Water/],
    ["/book/a-map-of-low-water", /Excerpt[\s\S]*?Reviews[\s\S]*?Willow Book Review/],
    ["/page/biography", /About Iris Naylor/],
    ["/speaking", /A reading at the library/],
  ], { newsletter_url: "/newsletter/subscribe" }],
  ["signal", [
    ["/", /Going the long way/],
    ["/issues", /Where we keep the lists/],
    ["/issue/going-the-long-way", /I crossed the bridge before the wind came up/],
    ["/issue/the-subscriber-notes", /noindex,follow[\s\S]*?Continue in the subscriber edition[\s\S]*?href="\/member-account"/],
  ], { newsletter_url: "/newsletter/subscribe", member_url: "/member-account" }],
  ["frequency", [
    ["/shows", /The Low Room/],
    ["/show/the-low-room", /Room tone/],
    ["/episode/room-tone", /<audio controls[\s\S]*?\/audio\/room-tone\.mp3[\s\S]*?Transcript/],
    ["/hosts", /Mina Fox/],
  ]],
  ["foundation", [
    ["/services", /Chair and table repair/],
    ["/team", /Celia Ellis/],
    ["/locations", /Northbank workshop/],
    ["/faq", /Can you collect larger furniture/],
    ["/page/foundation-contact", /Contact Ashline Works/],
  ]],
  ["practice", [
    ["/providers", /Ren Liu/],
    ["/services", /Office visits/],
    ["/locations", /Alder Grove office/],
    ["/patient-resources", /Arriving for a visit/],
    ["/page/practice-appointments", /Appointments/],
  ]],
  ["market", [
    ["/vendors", /Juniper Orchard/],
    ["/vendor/juniper-orchard", /Orchard apple box/],
    ["/listings?q=orchard", /Orchard apple box/],
    ["/product_listing/orchard-apple-box", /Ask about this listing/],
  ]],
  ["editorial", [
    ["/", /The Hours We Give Away/],
    ["/issues", /The Public Life/],
    ["/issue/the-public-life", /A Building for Everyone/],
    ["/article/a-building-for-everyone", /Nia Rowan/],
    ["/page/author-nia-rowan", /fictional design editor/],
  ]],
  ["tradesman", [
    ["/services", /Leak diagnosis/],
    ["/service-areas", /East Headland/],
    ["/project/utility-room-refresh", /Project photographs/],
    ["/page/request-a-quote", /href="tel:/],
    ["/testimonials", /The team explained the work[\s\S]*?Jo, Northbank/],
  ]],
  ["launchpad", [
    ["/features", /Release timeline/],
    ["/integrations", /Git repositories/],
    ["/use-cases", /Platform teams/],
    ["/pricing", /Organization/],
    ["/changelog", /Release evidence in one view/],
    ["/faq", /Do I need an account/],
    ["/", /href="\/page\/request-a-walkthrough"/],
  ]],
  ["archive", [
    ["/collections", /href="\/photo_collection\/water-marks"/],
    ["/photo_collection/water-marks", /href="\/photograph\/ebb"/],
    ["/photograph/driftline", /Driftline/],
    ["/project/dark-beach-notes", /Notes from a dark beach/],
  ]],
  ["agency", [
    ["/work", /A clearer route through the museum/],
    ["/case_study/museum-wayfinding", /Brief[\s\S]*?Approach[\s\S]*?Outcomes/],
    ["/services", /Identity systems/],
    ["/team", /Ari Lowe/],
    ["/page/agency-contact", /mailto:/],
  ]],
  ["blueprint", [
    ["/collections", /Public interiors/],
    ["/project_collection/public-interiors", /Projects in this collection[\s\S]*?Courtyard reading room/],
    ["/project/courtyard-reading-room", /Built area[\s\S]*?Project gallery[\s\S]*?href="\/page\/blueprint-contact"/],
    ["/page/blueprint-contact", /Discuss a project/],
  ]],
  ["counsel", [
    ["/practice-areas", /Organization support/],
    ["/practice_area/organization-support", /Related attorneys[\s\S]*?Avery Pine/],
    ["/attorneys", /Riley Mercer/],
    ["/resources", /Preparing for a first meeting/],
    ["/page/counsel-contact", /Request a consultation/],
    ["/", /fictional firm and provides general publishing examples/],
  ]],
  ["ledger", [
    ["/services", /Business records review/],
    ["/service/business-records", /Advisors who offer this service[\s\S]*?Alyssa Holt/],
    ["/advisors", /Alyssa Holt/],
    ["/resources", /Preparing to share records/],
    ["/faq", /How does a consultation start/],
    ["/page/ledger-contact", /Contact the advisory team/],
  ]],
];

for (const [theme, publishedRoutes, settings] of directories) {
  test(theme + " renders its complete industry navigation against native CMS", { timeout: 30_000 }, async t => {
    const { page } = await startPublishedTheme(t, theme, settings);
    for (const [path, content] of publishedRoutes) assert.match(await page(path), content, path);
  });
}

const checkoutSettings = { checkout_path: "/checkout/submit", account_url: "/account" };

function checkoutPayload(script, productPage) {
  const buttonData = /data-add="([^"]+)"/u.exec(productPage)?.[1];
  assert.ok(buttonData, "The product exposes its selected option to the browser cart");
  const replacements = { "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
  const dataset = { add: buttonData.replace(/&quot;|&#39;|&lt;|&gt;|&amp;/gu, match => replacements[match]) };
  const saved = new Map();
  const localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const checkout = { elements: { cart: { value: "" } } };
  let onAdd;
  let onSubmit;
  const product = { dataset, addEventListener: (_event, callback) => { onAdd = callback; } };
  checkout.addEventListener = (_event, callback) => { onSubmit = callback; };
  function load(elements) {
    runInNewContext(script, { localStorage, document: {
      querySelector: selector => elements[selector] ?? null,
    } }, { timeout: 1000 });
  }
  const common = { ".brand": { textContent: "Native fixture cart" }, "[data-cart-status]": {} };
  load({ ...common, "[data-add]": product });
  onAdd({ currentTarget: product });
  load({ ...common, "[data-checkout]": checkout });
  onSubmit();
  return JSON.parse(checkout.elements.cart.value);
}

test("T01 Dispatch separates breaking leads, section archives, authors and draft search", { timeout: 30_000 }, async t => {
  const { page, request } = await startPublishedTheme(t, "dispatch");
  const home = await page("/");
  assert.match(home, /Breaking[\s\S]*First commuter trains[\s\S]*Latest dispatches/u);
  const sections = await page("/sections");
  assert.match(sections, /href="\/category\/dispatch-transit"[^>]*><span>Transit<\/span>/u);
  assert.match(sections, /href="\/category\/dispatch-neighbourhoods"[^>]*><span>Neighbourhoods<\/span>/u);
  assert.match(await page("/category/dispatch-city-hall"), /Council sets public hearing/u);
  assert.match(await page("/author/eva-calder"), /Eva Calder is a fictional local reporter/u);
  assert.match(await page("/article/dispatch-northbank-rail"), /NewsArticle[\s\S]*Also in Transit/u);
  const found = await page("/archive?q=weekend+buses");
  assert.match(found, /Weekend buses will turn at Birch Street/u);
  assert.doesNotMatch(found, /href="\/article\/dispatch-market-winter"/u);
  await request("/v1/entries", { payload: { content_type_key: "article", slug: "private-dispatch",
    title: "Private dispatch headline", body: "Private dispatch content.", status: "draft" } });
  assert.doesNotMatch(await page("/archive?q=private+dispatch"), /Private dispatch headline|private-dispatch/u);
  await page("/article/private-dispatch", 404);
});

test("T17 Supply separates categories and hands off the selected SKU to configured checkout", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "supply", checkoutSettings);
  const filtered = await page("/shop?category=workshop");
  assert.match(filtered, /Bench tool roll/u);
  assert.doesNotMatch(filtered, /Field repair case/u);
  assert.match(await page("/categories"), /href="\/product_category\/workshop"/u);
  assert.match(await page("/product_category/workshop"), /Products in this category[\s\S]*Bench tool roll/u);
  const product = await page("/product/bench-tool-roll?sku=bench-tool-roll-ink");
  assert.match(product, /value="bench-tool-roll-ink" selected[\s\S]*\$44\.00[\s\S]*Add to cart/u);
  assert.match(product, /href="\/account"[^>]*>Account/u);
  const cart = await page("/cart");
  assert.match(cart, /method="post" action="\/checkout\/submit"[\s\S]*name="cart"/u);
  assert.deepEqual(checkoutPayload(await page("/assets/cart.js"), product),
    [{ product: "bench-tool-roll", sku: "bench-tool-roll-ink", quantity: 1 }]);
  await page("/checkout/submit", 404);
});

test("T19 Merchant curates artisan collections and carries the product story to its maker", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "merchant");
  assert.match(await page("/"), /The morning table[\s\S]*Explore the collection[\s\S]*Meet the makers/u);
  assert.match(await page("/collection/morning-table"), /Ash breakfast bowl[\s\S]*Salt jar|Salt jar[\s\S]*Ash breakfast bowl/u);
  assert.match(await page("/makers"), /Nia Calder/u);
  assert.match(await page("/artisan/nia-calder"), /Calder Kiln Studio[\s\S]*Ash breakfast bowl/u);
  assert.match(await page("/product/ash-breakfast-bowl"),
    /href="\/artisan\/nia-calder"[^>]*>Nia Calder[\s\S]*Stoneware and ash glaze[\s\S]*Wheel-thrown[\s\S]*Wash gently/u);
});

test("T20 Digital Goods publishes licensing and documentation while delegating paid downloads", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "digital-goods", { ...checkoutSettings, library_url: "/account/library" });
  const listing = await page("/shop?category=desktop");
  assert.match(listing, /Signal Desk/u);
  const product = await page("/product/signal-desk?sku=signal-desk-studio");
  assert.match(product, /value="signal-desk-studio" selected[\s\S]*\$62\.00/u);
  assert.match(product, /Version[\s\S]*1\.2\.0[\s\S]*Platforms[\s\S]*macOS and Linux[\s\S]*Single-user perpetual license/u);
  assert.match(product, /href="\/page\/signal-desk-guide"[^>]*>Documentation/u);
  assert.match(product, /href="\/account\/library"[^>]*>Open download library/u);
  assert.match(product, /Sign in to access downloads from eligible purchases/u);
  assert.deepEqual(checkoutPayload(await page("/assets/cart.js"), product),
    [{ product: "signal-desk", sku: "signal-desk-studio", quantity: 1 }]);
  assert.match(await page("/page/signal-desk-guide"), /apply folder filters and export plain text/u);
  assert.match(await page("/release_note/signal-desk-1-2"), /href="\/product\/signal-desk"[^>]*>View software/u);
  await page("/downloads/unauthorized/file.zip", 404);
  await page("/account/library", 404);
});

test("T21 Table shows the hours and published reservation and event details at their public entry points", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "table", { reservation_url: "/booking/restaurant" });
  const menu = await page("/menu");
  assert.match(menu, /Starters[\s\S]*Roasted leek toast[\s\S]*\$13\.00/u);
  assert.match(menu, /Main plates[\s\S]*White beans and greens[\s\S]*\$24\.00/u);
  assert.match(await page("/visit"), /2 Ferry Street[\s\S]*Tuesday–Saturday, 5 p\.m\.–10 p\.m\./u);
  assert.match(await page("/location/riverside-dining-room"), /Opening hours[\s\S]*Tuesday–Saturday/u);
  assert.match(await page("/events"), /Late harvest supper[\s\S]*<time datetime="2027-11-14T18:30:00\.000Z">[^<]*6:30[^<]*UTC/u);
  const event = await page("/event/late-harvest-supper");
  assert.match(event, /<time datetime="2027-11-14T18:30:00\.000Z">[^<]*6:30[^<]*UTC/u);
  assert.match(event, /href="\/booking\/restaurant"[^>]*>Reserve a table/u);
});

test("T24 Venue preserves public start times, lineup, ticket destination and physical visitor information", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "venue", { tickets_url: "/tickets" });
  assert.match(await page("/calendar"), /<time datetime="2027-07-18T17:30:00\.000Z">[^<]*5:30[^<]*UTC[\s\S]*Evening in the small room[\s\S]*Design reading room/u);
  const event = await page("/event/evening-in-the-small-room");
  assert.match(event, /<time datetime="2027-07-18T17:30:00\.000Z">[^<]*5:30[^<]*UTC[\s\S]*Small Hall/u);
  assert.match(event, /href="\/performer\/windrow-quartet"[^>]*>Windrow Quartet[\s\S]*href="\/speaker\/lena-ives"[^>]*>Lena Ives/u);
  assert.match(event, /href="\/tickets"[^>]*>Tickets/u);
  assert.match(await page("/performers"), /Chamber music/u);
  assert.match(await page("/speakers"), /Public space/u);
  assert.match(await page("/page/venue-information"), /public entrances/iu);
});

test("T25 Collective serves member benefits and community navigation without rendering gated text", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "collective", { account_url: "/member/account", join_url: "/member/join" });
  const comparison = await page("/membership");
  assert.match(comparison, /Compare membership tiers[\s\S]*Common Room[\s\S]*Monthly draft swap/u);
  assert.match(comparison, /href="\/member\/join"[^>]*>Join Reading Circle/u);
  assert.match(await page("/community"), /Open writing room/u);
  assert.match(await page("/discussion-board"), /This month&#39;s draft swap/u);
  assert.match(await page("/resource/ten-minute-prompt"), /whose use has changed/u);
  const privateResource = await page("/resource/critique-notes");
  assert.match(privateResource, /noindex,follow[\s\S]*Continue with your membership[\s\S]*href="\/member\/account"/u);
  assert.doesNotMatch(privateResource, /Fixture placeholder without protected material|application\/ld\+json/u);
  assert.doesNotMatch(await page("/discussion/this-months-draft-swap"), /No protected discussion content/u);
});

test("T26 Academy links ordered lessons and instructors and distinguishes local progress from enrolled access", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "academy", { learning_url: "/learning/account", enrollment_url: "/learning/enroll" });
  assert.match(await page("/courses?q=drawing+as"), /Drawing as observation/u);
  const course = await page("/course/drawing-as-observation");
  assert.match(course, /Inez Sato[\s\S]*href="\/learning\/enroll"[^>]*>Enroll[\s\S]*A line for shadow[\s\S]*Two views of the same room/u);
  assert.match(await page("/instructor/inez-sato"), /Drawing as observation/u);
  const lesson = await page("/lesson/a-line-for-shadow");
  assert.match(lesson, /data-complete="a-line-for-shadow"[^>]*>Mark complete on this device/u);
  assert.match(lesson, /aria-label="Lesson navigation"[\s\S]*href="\/lesson\/two-views"/u);
  const restricted = await page("/lesson/review-work");
  assert.match(restricted, /noindex,follow[\s\S]*Continue in your learning account[\s\S]*href="\/learning\/account"[^>]*>Open learning account/u);
  assert.doesNotMatch(restricted, /This body contains no protected lesson material|data-complete=/u);
});

test("T27 Cause connects published programs, impact, fundraising progress, volunteering and events", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "cause", { donation_url: "/donations/campaign", volunteer_url: "/volunteer" });
  assert.match(await page("/programs"), /Open garden hours/u);
  assert.match(await page("/impact"), /What we grew together/u);
  const home = await page("/");
  assert.match(home, /href="\/volunteer"[^>]*>Get involved/u);
  const campaign = await page("/campaign/more-growing-beds");
  assert.match(campaign, /\$7,250[\s\S]*\$18,000/u);
  assert.match(campaign, /href="\/donations\/campaign"/u);
  assert.match(await page("/events"), /Spring open garden day[\s\S]*Repair your garden tools/u);
  assert.match(await page("/event/spring-open-day"), /Fictional East Shore Garden[\s\S]*Register/u);
});

test("T28 Athletic exposes UTC classes, trainer and program details, membership and booking links", { timeout: 30_000 }, async t => {
  const { page } = await startPublishedTheme(t, "athletic", { booking_url: "/booking/class", memberships_url: "/member/join" });
  const classes = await page("/classes");
  assert.match(classes, /<time datetime="2027-05-04T17:30:00\.000Z">[^<]*UTC[\s\S]*Tuesday starter session[\s\S]*Friday circuit session/u);
  const session = await page("/class_session/tuesday-starter");
  assert.match(session, /Session details[\s\S]*Sky Dawson[\s\S]*Studio A[\s\S]*href="\/booking\/class"[^>]*>Book a session/u);
  assert.match(await page("/trainers"), /Introductory group sessions/u);
  assert.match(await page("/programs"), /Starter training/u);
  assert.match(await page("/membership_tier/studio-pass"), /\$35 \/ month[\s\S]*href="\/member\/join"/u);
});
