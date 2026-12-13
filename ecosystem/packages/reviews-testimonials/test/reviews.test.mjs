import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer as createTlsServer, request as tlsRequest } from "node:https";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { publicPage } from "../src/views.mjs";
import { createReviewsServer } from "../src/server.mjs";

const origin = "https://review.example.test";
const adminBearer = "operator-fixture-token-012345678901";
const evidenceBearer = "transaction-provider-fixture-0123456789";
const item = {
  author: "Jane Customer", title: "A helpful consultation",
  body: "The team provided several useful and practical suggestions.",
  rating: 5, website: "", publishConsent: true, testimonialConsent: true,
};

async function boot(t, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), "reviews-fixture-"));
  const databasePath = join(folder, "reviews.sqlite");
  const instances = [];
  t.after(async () => {
    await Promise.all(instances.map((app) => app.close()));
    await rm(folder, { recursive: true, force: true });
  });
  async function start() {
    const app = createReviewsServer({ publicOrigin: origin, adminBearer, databasePath, ...options });
    instances.push(app);
    await new Promise((done) => app.server.listen(0, "127.0.0.1", done));
    const base = "http://127.0.0.1:" + app.server.address().port;
    async function api(path, body, bearer = "", source = origin) {
      const headers = { origin: source };
      if (body) headers["content-type"] = "application/json";
      if (bearer) headers.authorization = "Bearer " + bearer;
      return fetch(base + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
    }
    const operator = (path, body) => api("/v1/admin/" + path, body, adminBearer);
    return { app, api, operator };
  }
  const first = await start();
  assert.equal((await first.operator("collections", { key: "roofing", label: "Roofing & repairs" })).status, 201);
  return { ...first, start, databasePath };
}

test("operator moderation exposes only approved, escaped reviews and author-consented testimonials", async (t) => {
  const { api, operator } = await boot(t);
  assert.equal((await api("/v1/admin/inbox")).status, 401);
  assert.equal((await api("/reviews/roofing")).status, 200);
  assert.equal((await api("/v1/reviews/roofing", { ...item, publishConsent: false })).status, 422);
  assert.equal((await api("/v1/reviews/roofing", { ...item, verified: true })).status, 400);
  assert.equal((await api("/v1/reviews/roofing", item, "", "https://unrelated.example.test")).status, 403);
  const quoted = { ...item, title: "<A helpful consultation>" };
  assert.equal((await api("/v1/reviews/roofing", quoted)).status, 202);
  assert.equal((await api("/v1/reviews/roofing", { ...item, testimonialConsent: false })).status, 202);
  assert.equal((await api("/v1/reviews/roofing", { ...item, website: "bot" })).status, 202);
  assert.deepEqual((await (await api("/v1/reviews/roofing")).json()).items, []);
  const { items } = await (await operator("inbox?status=pending")).json();
  assert.equal(items.length, 2);
  const honest = items.find((review) => review.testimonial_consent);
  const withheld = items.find((review) => !review.testimonial_consent);
  assert.equal((await operator("inbox/" + withheld.id, { status: "approved", testimonial: true })).status, 422);
  assert.equal((await operator("inbox/" + honest.id, { status: "approved", testimonial: true, verified: true })).status, 400);
  assert.equal((await operator("inbox/" + honest.id, { status: "approved", testimonial: true })).status, 200);
  const find = async search => (await (await operator("inbox?" + search)).json());
  assert.deepEqual((await find("testimonial=true")).items.map(row => row.id), [honest.id]);
  assert.deepEqual((await find("verified=true")).items, []);
  assert.equal((await find("collection=unknown")).items.length, 0);
  const highest = (await find("minimum_rating=5")).items;
  assert.deepEqual(highest.map(row => row.id).sort(), [honest.id, withheld.id].sort());
  assert.ok(highest.every(row => row.rating === 5));
  assert.equal((await find("testimonial=true")).next_offset, null);
  assert.equal((await operator("inbox?minimum_rating=9")).status, 400);
  assert.equal((await operator("inbox/" + honest.id, { status: "spam", testimonial: false, expected_revision: 0 })).status, 409);
  const html = await (await api("/testimonials/roofing")).text();
  assert.match(html, /&lt;A helpful consultation&gt;/);
  assert.ok(!html.includes(quoted.title) && !html.includes("Verified customer"));
  assert.match(html, /<blockquote>/);
  const projected = (await (await api("/v1/reviews/roofing")).json()).items[0];
  assert.deepEqual(Object.keys(projected).sort(), ["author", "body", "created_at", "rating", "title", "verified"]);
  await operator("inbox/" + honest.id, { status: "rejected", testimonial: false });
  assert.deepEqual((await (await api("/v1/testimonials/roofing")).json()).items, []);
  const history = await (await operator("inbox/" + honest.id + "/history")).json();
  assert.deepEqual(history.items.map(({ prior_status, status }) => [prior_status, status]), [["approved", "rejected"], ["pending", "approved"]]);
});

test("a trusted local HTTPS evidence issuer verifies a review exactly once", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "reviews-tls-fixture-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const key = join(folder, "fixture.key");
  const cert = join(folder, "fixture.cert");
  const config = join(folder, "tls.cnf");
  await writeFile(config, "[req]\ndistinguished_name = subject\nprompt = no\n[subject]\nCN = 127.0.0.1\n[identity]\nsubjectAltName = IP:127.0.0.1\n");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-config", config, "-extensions", "identity", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const ca = await readFile(cert);
  const received = [];
  const issuer = createTlsServer({ key: await readFile(key), cert: ca }, async (request, response) => {
    const chunks = [];
    for await (const bytes of request) chunks.push(bytes);
    const data = JSON.parse(Buffer.concat(chunks));
    received.push({ token: data.token, collection: data.collection });
    assert.equal(request.headers.authorization, "Bearer " + evidenceBearer);
    if (data.token === "invalid-code") return response.writeHead(404).end();
    if (data.token === "failed-code") return response.writeHead(503).end();
    if (data.token === "other-collection") {
      return response.writeHead(200).end(JSON.stringify({ valid: true, issuer: "completed-jobs", reference: "local-order-fixture", collection: "windows" }));
    }
    return response.writeHead(200).end(JSON.stringify({ valid: true, issuer: "completed-jobs", reference: "local-order-fixture", collection: "roofing" }));
  });
  await new Promise((done) => issuer.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => issuer.close(done)));
  const evidenceUrl = `https://127.0.0.1:${issuer.address().port}/verification`;
  const fetchImpl = (url, options) => new Promise((done, reject) => {
    assert.equal(url.href, evidenceUrl);
    assert.equal(options.redirect, "error");
    const call = tlsRequest(url, {
      ca, method: options.method, headers: options.headers, signal: options.signal,
    }, (response) => {
      done(new Response(Readable.toWeb(response), { status: response.statusCode }));
    });
    call.once("error", reject);
    call.end(options.body);
  });
  const { api, operator } = await boot(t, { evidenceUrl, evidenceBearer, fetchImpl });
  assert.equal((await api("/v1/reviews/roofing", { ...item, proof: "invalid-code" })).status, 422);
  assert.equal((await api("/v1/reviews/roofing", { ...item, proof: "other-collection" })).status, 422);
  assert.equal((await api("/v1/reviews/roofing", { ...item, proof: "failed-code" })).status, 503);
  assert.equal((await api("/v1/reviews/roofing", { ...item, proof: "issued-by-authority" })).status, 202);
  assert.equal((await api("/v1/reviews/roofing", { ...item, proof: "issued-by-authority" })).status, 409);
  assert.equal(received.length, 5);
  const { items } = await (await operator("inbox")).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].verified, true);
  assert.ok(!JSON.stringify(items).includes("local-order-fixture"));
  const verified = (await (await operator("inbox?verified=true&collection=roofing")).json()).items;
  assert.deepEqual(verified.map(row => row.id), [items[0].id]);
  await operator("inbox/" + items[0].id, { status: "approved", testimonial: true });
  const html = await (await api("/testimonials/roofing")).text();
  assert.match(html, /Verified customer/);
  assert.ok(!html.includes("local-order-fixture") && !html.includes("completed-jobs"));
});

test("rate limits and restart persistence protect guarded submissions", async (t) => {
  let clock = Date.now();
  const { api, operator, app, start, databasePath } = await boot(t, { now: () => clock });
  assert.equal((await api("/v1/reviews/roofing", { ...item, proof: "no-authority-configured" })).status, 400);
  for (let count = 0; count < 11; count += 1) assert.equal((await api("/v1/reviews/roofing", item)).status, 202);
  assert.equal((await api("/v1/reviews/roofing", item)).status, 429);
  clock += 61_000;
  assert.equal((await api("/v1/reviews/roofing", item)).status, 202);
  assert.equal((await stat(databasePath)).mode & 0o077, 0);
  const original = await (await operator("summary")).json();
  assert.deepEqual(original, { collections: 1, pending: 12, public_reviews: 0 });
  await app.close();
  const reopened = await start();
  assert.deepEqual(await (await reopened.operator("summary")).json(), original);
});

test("moderation continuation stays in the selected collection across multiple pages", async t => {
  let clock = Date.UTC(2026, 11, 10);
  const { api, operator } = await boot(t, { now: () => clock });
  assert.equal((await operator("collections", { key: "other", label: "Other" })).status, 201);
  for (let i = 0; i < 27; i++) {
    clock += 60_001;
    const target = i === 26 ? "other" : "roofing";
    assert.equal((await api("/v1/reviews/" + target, { ...item, title: "Fixture " + i })).status, 202);
  }
  const page = await (await operator("inbox?collection=roofing")).json();
  assert.equal(page.items.length, 25);
  assert.equal(page.next_offset, 25);
  const last = await (await operator("inbox?collection=roofing&offset=" + page.next_offset)).json();
  assert.deepEqual(last.items.map(row => row.title), ["Fixture 0"]);
  assert.equal(last.next_offset, null);
  for (const row of [...page.items, ...last.items].slice(0, 13)) {
    assert.equal((await operator("inbox/" + row.id, { status: "approved", testimonial: true })).status, 200);
  }
  for (const kind of ["reviews", "testimonials"]) {
    const path = "/v1/" + kind + "/roofing";
    const first = await (await api(path)).json();
    assert.equal(first.items.length, 12);
    assert.equal(first.next_offset, 12);
    const rest = await (await api(path + "?offset=" + first.next_offset)).json();
    assert.equal(rest.items.length, 1);
    assert.equal(rest.next_offset, null);
  }
});


test("public review navigation requires confirmed continuation", async t => {
  const { api } = await boot(t);
  assert.equal((await api("/v1/reviews/roofing?offset=0&offset=12")).status, 400);
  assert.equal((await api("/v1/reviews/roofing?offset=0x0")).status, 400);
  const collection = { key: "roofing", label: "Roofing" };
  assert.doesNotMatch(publicPage(collection, [], false, 0, false), />Next<\/a>/u);
  assert.match(publicPage(collection, [], false, 0, true), /offset=12">Next<\/a>/u);
});

test("collection styling is versioned and drives both public views", async t => {
  const { api, operator } = await boot(t);
  const path = "collections/roofing/appearance";
  const first = await operator(path, { expected_revision: 0, palette: "ink", layout: "stacked" });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).appearance_revision, 1);
  assert.equal((await operator(path, { expected_revision: 0, palette: "sand", layout: "grid" })).status, 409);
  assert.equal((await operator(path, { expected_revision: 1, palette: 'ink" style="color:red', layout: "grid" })).status, 400);
  for (const view of ["reviews", "testimonials"]) {
    const response = await api("/" + view + "/roofing");
    assert.match(await response.text(), /<body class="review-palette-ink review-layout-stacked">/u);
  }
  const detail = await (await api("/v1/reviews/roofing")).json();
  assert.deepEqual(detail.collection.appearance, { palette: "ink", layout: "stacked" });
  assert.equal(detail.collection.appearance_revision, undefined);
});
