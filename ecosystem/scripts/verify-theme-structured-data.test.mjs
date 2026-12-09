import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const packages = fileURLToPath(new URL("../packages/", import.meta.url));
const origin = "https://editor.example";
const cases = {
  academy: ["course/drawing-as-observation", "Course"],
  agency: ["case_study/museum-wayfinding", "CreativeWork"],
  archive: ["project/dark-beach-notes", "CreativeWork"],
  athletic: ["class_session/tuesday-starter", "Event", {
    startDate: "2027-05-04T17:30:00.000Z", location: { "@type": "Place", name: "Studio A" },
  }],
  backstage: ["track/harbor-lights", "MusicRecording", {
    audio: { "@type": "AudioObject", contentUrl: origin + "/audio/harbor-lights.mp3" },
  }],
  blueprint: ["project/courtyard-reading-room", "CreativeWork"],
  byline: ["book/a-map-of-low-water", "Book"],
  cause: ["event/spring-open-day", "Event", {
    startDate: "2027-03-13T10:00:00.000Z", location: { "@type": "Place", name: "Fictional East Shore Garden" },
  }],
  collective: ["community_event/open-writing-room", "Event", { startDate: "2027-03-09T18:00:00.000Z" }],
  counsel: ["practice_area/organization-support", "Service"],
  "digital-goods": ["product/signal-desk", "Product"],
  dispatch: ["article/dispatch-northbank-rail", "NewsArticle", { author: { "@type": "Person", name: "Eva Calder" } }],
  editorial: ["article/a-building-for-everyone", "Article", { author: { "@type": "Person", name: "Nia Rowan" } }],
  estate: ["property/birch-lane-townhouse", "RealEstateListing"],
  foundation: ["service/chair-repair", "Service"],
  frequency: ["episode/room-tone", "PodcastEpisode", {
    associatedMedia: { "@type": "AudioObject", contentUrl: origin + "/audio/room-tone.mp3" },
  }],
  index: ["document/getting-started-v1", "TechArticle"],
  launchpad: ["article/changelog-release-evidence", "Article"],
  ledger: ["service/business-records", "Service"],
  market: ["product_listing/orchard-apple-box", "Product"],
  merchant: ["product/ash-breakfast-bowl", "Product"],
  practice: ["service/office-visits", "Service"],
  signal: ["issue/going-the-long-way", "PublicationIssue"],
  studio: ["project/print-room-notes", "CreativeWork"],
  supply: ["product/bench-tool-roll", "Product"],
  table: ["event/late-harvest-supper", "Event", { startDate: "2027-11-14T18:30:00.000Z" }],
  thread: ["product/dockside-overshirt", "Product"],
  tradesman: ["service/leak-diagnosis", "Service"],
  venue: ["event/evening-in-the-small-room", "Event", {
    startDate: "2027-07-18T17:30:00.000Z", location: { "@type": "Place", name: "Small Hall" },
  }],
};
const exclusions = {
  academy: ["lesson/review-work"],
  collective: ["resource/critique-notes", "discussion/this-months-draft-swap"],
  editorial: ["issue/the-public-life?q=public"],
  signal: ["issue/the-subscriber-notes"],
};
const script = /<script type="application\/ld\+json">(.+?)<\/script>/gu;

async function unpack(t, key) {
  const dist = join(packages, key + "-theme", "dist");
  let receipt;
  if (key === "journal") {
    const name = "cms-journal-theme-1.0.0.zip.sha256";
    const [sha256, artifact] = (await readFile(join(dist, name), "utf8")).trim().split(/\s+/u);
    receipt = { artifact, sha256 };
  } else {
    receipt = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
    assert.equal(receipt.key, key);
  }
  const archive = join(dist, receipt.artifact);
  const bytes = await readFile(archive);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), receipt.sha256);
  if (receipt.size_bytes !== undefined) assert.equal(bytes.length, receipt.size_bytes);
  const directory = await mkdtemp(join(tmpdir(), "cms-theme-jsonld-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  execFileSync("unzip", ["-q", archive, "-d", directory]);
  return pathToFileURL(directory + "/");
}

function extraEntry(type, slug, meta, status = "published") {
  return {
    id: 9001,
    content_type_key: type,
    slug,
    status,
    title: "Public title </script><script>",
    excerpt: "Public excerpt",
    body: "Body deliberately excluded from JSON-LD",
    meta_json: JSON.stringify(meta),
  };
}

async function markup(url, path, status = 200) {
  const response = await fetch(url + "/" + path);
  assert.equal(response.status, status, path);
  return response.text();
}

function readStructured(html) {
  const found = [...html.matchAll(script)];
  assert.equal(found.length, 1);
  return JSON.parse(found[0][1]);
}

for (const [key, [path, type, properties = {}]] of Object.entries(cases)) {
  test(key + " exact archive emits " + type + " from public CMS fields", async t => {
    const root = await unpack(t, key);
    const [{ theme }, { themeFixture }, demo] = await Promise.all([
      import(new URL("app/theme.mjs", root)),
      import(new URL("_theme-kit/testing.mjs", root)),
      readFile(new URL("demo/content.json", root), "utf8").then(JSON.parse),
    ]);
    const [contentType, slug] = path.split("/");
    const entry = demo.entries.find(row => row.content_type_key === contentType && row.slug === slug);
    const { url, sawCredentials } = await themeFixture(t, {
      theme, root, extraEntries: [
        extraEntry(contentType, "hidden-for-jsonld", { seo: { noindex: true } }),
        extraEntry(contentType, "private-for-jsonld", {}, "draft"),
      ],
    });
    const html = await markup(url, path);
    const structured = readStructured(html);
    assert.equal(structured["@context"], "https://schema.org");
    assert.equal(structured["@type"], type);
    assert.equal(structured.name, entry.title);
    assert.equal(structured.description, entry.excerpt.trim());
    assert.equal(structured.url, origin + "/" + path);
    assert(html.includes(`<link rel="canonical" href="${structured.url}">`));
    for (const [name, value] of Object.entries(properties)) assert.deepEqual(structured[name], value);
    for (const unsupported of ["offers", "review", "aggregateRating", "performer", "speaker", "provider", "articleBody"]) {
      assert.equal(Object.hasOwn(structured, unsupported), false, unsupported);
    }
    const hidden = await markup(url, contentType + "/hidden-for-jsonld");
    assert.match(hidden, /content="noindex,follow"/u);
    assert.doesNotMatch(hidden, script);
    assert.doesNotMatch(await markup(url, contentType + "/private-for-jsonld", 404), script);
    for (const excluded of exclusions[key] || []) assert.doesNotMatch(await markup(url, excluded), script);
    assert.equal(sawCredentials(), false);
  });
}

test("event start, unsafe media and JSON inside HTML are verified against the exact archives", async t => {
  for (const [key, type, meta] of [
    ["venue", "event", { event_start: true, venue: "Valid hall name" }],
    ["frequency", "episode", { audio_url: "javascript:alert(1)", cover_image: "//external.example/pixel" }],
  ]) {
    const root = await unpack(t, key);
    const { theme } = await import(new URL("app/theme.mjs", root));
    const { themeFixture } = await import(new URL("_theme-kit/testing.mjs", root));
    const row = extraEntry(type, "public-for-jsonld", meta);
    const { url } = await themeFixture(t, { root, theme, extraEntries: [row] });
    const html = await markup(url, type + "/" + row.slug);
    if (type === "event") {
      assert.doesNotMatch(html, script);
      continue;
    }
    const data = readStructured(html);
    assert.equal(data.name, row.title);
    assert.doesNotMatch(html, /<script type="application\/ld\+json">.*?<\/script><script>/u);
    assert.equal(Object.hasOwn(data, "image"), false);
    assert.equal(Object.hasOwn(data, "associatedMedia"), false);
    assert.equal(Object.hasOwn(data, "body"), false);
    assert.doesNotMatch(JSON.stringify(data), /Body deliberately excluded/u);
  }
});

test("Journal exact archive verifies public BlogPosting and noindex and draft exclusion", async t => {
  const root = await unpack(t, "journal");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = execFileSync(process.execPath, ["--test", "--test-reporter=tap", "tests/journal.test.mjs"], {
    cwd: fileURLToPath(root), env, encoding: "utf8",
  });
  assert.match(result, /# pass 6/u);
});
