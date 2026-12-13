import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withRedirectManager } from "../src/frontend.mjs";
import { canonicalPath, readRulesCsv } from "../src/rules.mjs";
import { createRedirectServer } from "../src/server.mjs";

const secret = () => randomBytes(32).toString("hex");
const rows = (...records) => "source,target,status\n" + records.join("\n") + "\n";

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "kujo-redirect-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = {
    adminBearer: secret(),
    frontendBearer: secret(),
    monitorKey: secret(),
    databasePath: join(dir, "redirect.sqlite"),
    ...overrides,
  };
  async function start() {
    const server = createRedirectServer(config);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const close = () => server.listening && new Promise((done) => server.close(done));
    t.after(close);
    const origin = "http://127.0.0.1:" + server.address().port;
    async function request(path, { bearer = config.adminBearer, body, headers = {} } = {}) {
      return fetch(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(bearer ? { authorization: "Bearer " + bearer } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }
    return { origin, request, close, ...config };
  }
  return { start, ...await start() };
}

test("canonical paths support escaped Unicode and reject unsafe or reserved targets", () => {
  assert.equal(canonicalPath("/caf%C3%A9"), "/caf%C3%A9");
  assert.equal(canonicalPath("/café"), "/caf%C3%A9");
  assert.equal(canonicalPath("/One/"), "/One/");
  for (const path of [
    "//elsewhere.test", "https://elsewhere.test", "/\\elsewhere.test", "/%5celsewhere.test",
    "/%2Felsewhere.test", "/%252Felsewhere.test", "/%0A", "/%ff", "/source?token=value",
    "/source#hash", "/a/../b", "/a/%2e/b", "/%63ms/secure", "/API/session", "/.well-known/file",
  ]) {
    assert.throws(() => canonicalPath(path), (error) => ["invalid_path", "reserved_path"].includes(error.code), path);
  }
  assert.deepEqual(readRulesCsv('source,target,status\r\n"/old,story",/new-story,308\r\n'), [
    { source: "/old%2Cstory", target: "/new-story", status: 308 },
  ]);
});

test("preview is read-only and import is atomic, conflict-aware and repeatable", async (t) => {
  const app = await fixture(t);
  const csv = await readFile(new URL("../fixtures/legacy-routes.csv", import.meta.url), "utf8");
  const update = (body) => app.request("/v1/rules/import", { body });
  const list = async () => (await app.request("/v1/rules")).json();

  const preview = await update({ csv });
  assert.deepEqual(await preview.json(), { dry_run: true, inserted: 3, replaced: 0, unchanged: 0 });
  assert.deepEqual(await list(), { rules: [], total: 0 });
  const imported = await update({ csv, dry_run: false });
  assert.deepEqual(await imported.json(), { dry_run: false, inserted: 3, replaced: 0, unchanged: 0 });
  assert.equal((await (await update({ csv, dry_run: false })).json()).unchanged, 3);
  const exported = await app.request("/v1/rules.csv");
  assert.match(exported.headers.get("content-type"), /^text\/csv/u);
  assert.equal(readRulesCsv(await exported.text()).length, 3);

  const cases = [
    [{ csv: rows("/uncommitted,/different,301", "/old-docs,/other,308") }, "existing_source"],
    [{ csv: rows("/guides,/old-docs,302") }, "redirect_loop"],
    [{ csv: rows("/a,/b,301", "/%61,/c,302") }, "duplicate_source"],
    [{ csv: rows("/self,/self,308") }, "redirect_loop"],
  ];
  for (const [body, expected] of cases) {
    const reply = await update({ ...body, dry_run: false });
    assert.equal(reply.status, 409);
    assert.equal((await reply.json()).error.code, expected);
    assert.equal((await list()).total, 3);
  }

  const changed = await update({ csv: rows("/old-docs,/learn,307"), dry_run: false, replace: true });
  assert.equal((await changed.json()).replaced, 1);
  assert.equal((await (await app.request("/v1/rules?limit=1&offset=1")).json()).rules.length, 1);
  assert.equal((await app.request("/v1/rules?limit=0")).status, 422);

  const requests = [
    update({ csv: rows("/shared,/first,301"), dry_run: false }),
    update({ csv: rows("/shared,/second,302"), dry_run: false }),
  ];
  assert.deepEqual((await Promise.all(requests)).map((reply) => reply.status).sort(), [200, 409]);

  for (const expected of [true, false]) {
    const removed = await app.request("/v1/rules/remove", { body: { source: "/old-docs" } });
    assert.deepEqual(await removed.json(), { removed: expected });
  }
});

test("operator and frontend credentials are separate and unauthenticated calls are denied", async (t) => {
  assert.throws(() => createRedirectServer({ adminBearer: "weak" }), /32-character/u);
  const app = await fixture(t);
  const noAuth = await app.request("/health", { bearer: null });
  assert.deepEqual(await noAuth.json(), { ready: true });
  assert.equal((await app.request("/v1/rules", { bearer: null })).status, 401);
  assert.equal((await app.request("/v1/rules", { bearer: app.frontendBearer })).status, 401);
  assert.equal((await app.request("/v1/rules", { headers: { origin: "https://browser.test" } })).status, 401);
  assert.equal((await app.request("/v1/fallback", { body: { source: "/random" } })).status, 401);
  assert.equal((await app.request("/v1/fallback", { bearer: app.frontendBearer, body: { source: "/random", record: "true" } })).status, 422);
  const oversize = await app.request("/v1/rules/import", { body: { csv: " ".repeat(128 * 1024) } });
  assert.equal(oversize.status, 413);
});

test("404 reporting persists bounded pseudonymous counts and prunes expired days", async (t) => {
  const day = 86_400_000;
  let date = 20_000 * day;
  const app = await fixture(t, { now: () => date, retentionDays: 2 });
  const fallback = (source) => app.request("/v1/fallback", {
    bearer: app.frontendBearer,
    body: { source, record: true },
  });
  assert.deepEqual(await (await fallback("/unknown")).json(), { redirect: null });
  date += day;
  await fallback("/unknown");
  const fingerprint = await app.request("/v1/misses/fingerprint", { body: { source: "/unknown" } });
  const { digest } = await fingerprint.json();
  const initial = await app.request("/v1/misses");
  const output = await initial.text();
  assert.ok(!output.includes("/unknown"));
  assert.deepEqual(JSON.parse(output), { enabled: true, retention_days: 2, misses: [{ digest, hits: 2 }] });

  const added = await app.request("/v1/rules/import", { body: { csv: rows("/persisted,/new,301"), dry_run: false } });
  assert.equal(added.status, 200);
  await app.close();
  date += day;
  const restarted = await app.start();
  const misses = await restarted.request("/v1/misses");
  assert.deepEqual((await misses.json()).misses, [{ digest, hits: 1 }]);
  const resolved = await restarted.request("/v1/fallback", {
    bearer: restarted.frontendBearer,
    body: { source: "/persisted", record: true },
  });
  assert.deepEqual(await resolved.json(), { redirect: { target: "/new", status: 301 } });
  date += day;
  assert.deepEqual((await (await restarted.request("/v1/misses")).json()).misses, []);
});

test("private 404 report paginates retained fingerprints predictably without returning source paths", async t => {
  const app = await fixture(t);
  for (const source of ["/first-miss", "/second-miss", "/second-miss"]) {
    await app.request("/v1/fallback", { bearer: app.frontendBearer, body: { source, record: true } });
  }
  const page = async offset => (await (await app.request("/v1/misses?limit=1&offset=" + offset)).json()).misses;
  const first = await page(0);
  const second = await page(1);
  assert.equal(first[0].hits, 2);
  assert.equal(second[0].hits, 1);
  assert.notEqual(first[0].digest, second[0].digest);
  assert.deepEqual(await page(2), []);
  assert.equal((await app.request("/v1/misses?offset=5001")).status, 422);
  assert.equal((await app.request("/v1/misses?limit=0")).status, 422);
});

test("site fallback respects activation, live routes, method restrictions and connector failures", async (t) => {
  const app = await fixture(t);
  const uploaded = await app.request("/v1/rules/import", {
    body: { csv: rows("/old,/current,308", "/existing,/current,301"), dry_run: false },
  });
  assert.equal(uploaded.status, 200);
  let active = true;
  let serviceFailed = false;
  const request = ({ path = "/old?ref=private", method = "GET" } = {}) => new Request("https://public.test" + path, { method });
  const handler = withRedirectManager((incoming) => new URL(incoming.url).pathname === "/existing"
    ? new Response("existing content")
    : new Response("themed 404", { status: 404 }), {
    cmsOrigin: "https://cms.test",
    connectorOrigin: app.origin,
    frontendBearer: app.frontendBearer,
    fetcher(url, options) {
      if (url.startsWith("https://cms.test/")) return Promise.resolve(Response.json({
        data: { plugins: [{ status: active ? "active" : "inactive", manifest: { key: "redirect_manager", version: "1.0.0" } }] },
      }));
      if (serviceFailed) return Promise.reject(new Error("service unavailable"));
      return fetch(url, options);
    },
  });

  const redirected = await handler(request());
  assert.equal(redirected.status, 308);
  assert.equal(redirected.headers.get("location"), "/current");
  assert.equal(await (await handler(request({ path: "/existing" }))).text(), "existing content");
  assert.equal((await handler(request({ method: "POST" }))).status, 404);
  assert.equal((await handler(request({ path: "/old/" }))).status, 404);
  assert.equal((await handler(request({ method: "HEAD" }))).status, 308);
  active = false;
  assert.equal(await (await handler(request())).text(), "themed 404");
  active = true;
  serviceFailed = true;
  assert.equal(await (await handler(request())).text(), "themed 404");
});

test("review digests, per-rule impact, trace, status filters and guarded removal work on private rules", async t => {
  const app = await fixture(t);
  const post = (path, body) => app.request("/v1/rules/" + path, { body });
  const csv = rows("/old,/end,301");
  const initial = await (await post("review", { csv })).json();
  assert.match(initial.digest, /^[0-9a-f]{64}$/u);
  assert.deepEqual(initial.impact, [{ source: "/old", before: null, after: { target: "/end", status: 301 } }]);
  assert.equal((await post("import", { csv, dry_run: false, reviewed_digest: initial.digest })).status, 200);
  const replacement = await (await post("review", { csv: rows("/old,/other,307"), replace: true })).json();
  assert.deepEqual(replacement.impact[0].before, { target: "/end", status: 301 });
  await post("import", { csv: rows("/end,/archive,308"), dry_run: false });
  assert.equal((await post("import", { csv: rows("/old,/other,307"), replace: true, dry_run: false, reviewed_digest: replacement.digest })).status, 409);
  const trace = await (await app.request("/v1/rules/trace?source=%2Fold")).json();
  assert.deepEqual(trace, { hops: [{ source: "/old", target: "/end", status: 301 }, { source: "/end", target: "/archive", status: 308 }], terminal: "/archive", truncated: false });
  const matches = await (await app.request("/v1/rules?status=308")).json();
  assert.deepEqual(matches, { rules: [{ source: "/end", target: "/archive", status: 308 }], total: 1 });
  assert.equal((await post("remove", { source: "/old", expected: { target: "/other", status: 301 } })).status, 409);
  assert.deepEqual(await (await post("remove", { source: "/old", expected: { target: "/end", status: 301 } })).json(), { removed: true });
});

test("CLI bounds streamed responses and preserves valid CSV bytes", async t => {
  let payload = Buffer.alloc(256 * 1024 + 1, 65);
  const service = createServer((request, response) => {
    response.write(payload.subarray(0, 10));
    response.end(payload.subarray(10));
  }).listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => new Promise(resolve => service.close(resolve)));
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const invoke = command => promisify(execFile)(process.execPath, [cli, command], { env: {
    ...process.env, REDIRECT_URL: "http://127.0.0.1:" + service.address().port, REDIRECT_ADMIN_BEARER: secret(),
  } });
  await assert.rejects(invoke("health"), { code: 1, stdout: "", stderr: /size limit/u });
  payload = Buffer.of(0xc3, 0x28);
  await assert.rejects(invoke("health"), { code: 1, stdout: "", stderr: /UTF-8/iu });
  payload = Buffer.from("source,target,status\r\n/old,/new,301\r\n");
  assert.equal((await invoke("export")).stdout, payload.toString());
});

test("operator reads reject duplicate or unknown selectors before selecting a result", async t => {
  const app = await fixture(t);
  for (const path of ["/v1/rules?status=301&status=308", "/v1/rules?stats=301", "/v1/misses?offset=0&offset=1",
    "/v1/rules/trace?source=%2Ffirst&source=%2Fsecond"]) {
    const response = await app.request(path);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "invalid_filter");
  }
  assert.equal((await app.request("/v1/rules?limit=1&status=301")).status, 200);
});
