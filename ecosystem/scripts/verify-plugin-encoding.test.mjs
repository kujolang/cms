import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAffiliateServer } from "../packages/affiliate-manager/src/server.mjs";
import programs from "../packages/affiliate-manager/examples/programs.json" with { type: "json" };
import { createPortalWorkspace } from "../packages/client-portal/src/workspace.mjs";
import { createPublishingHouseServer } from "../packages/publishing-house/src/server.mjs";

const exec = promisify(execFile);
const bearer = "fixture-bearer";
const session = "cms_session_" + "a".repeat(64);
const malformedJson = (prefix, suffix = '"}') => Buffer.concat([Buffer.from(prefix), Buffer.of(255), Buffer.from(suffix)]);
const packages = new URL("../packages/", import.meta.url);

async function bind(t, server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function cmsFixture(t, key) {
  return bind(t, createServer((request, response) => {
    const data = request.url === "/v1/auth/me"
      ? { authenticated: true, user: { id: 1, status: "active", permissions: ["*"] } }
      : { plugins: [{ status: "active", manifest: { key } }] };
    response.end(JSON.stringify({ ok: true, data }));
  }));
}

test("Affiliate Manager rejects malformed JSON and ambiguous report filters", async t => {
  const cmsOrigin = await cmsFixture(t, "affiliate_manager");
  const integrationBearer = "b".repeat(32);
  const app = createAffiliateServer({ cmsOrigin, siteOrigin: cmsOrigin, commerceOrigin: cmsOrigin,
    commerceBearer: "d".repeat(32), integrationBearer, signingKey: "c".repeat(32), databasePath: ":memory:", programs });
  const url = await bind(t, app);
  const response = await fetch(url + "/v1/conversions", { method: "POST", body: malformedJson('{"note":"'),
    headers: { "Content-Type": "Application/JSON ; Charset=UTF-8", Authorization: "Bearer " + integrationBearer } });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Invalid referral request");
  for (const query of ["offset=0&offset=25", "curreny=USD"]) {
    const report = await fetch(url + "/v1/report?" + query, { headers: { Authorization: "Bearer " + session } });
    assert.equal(report.status, 400);
    assert.match((await report.json()).error, /supported report filter/u);
  }
});

test("Publishing House rejects malformed UTF-8 before reading Factory drafts", async t => {
  const cmsOrigin = await cmsFixture(t, "publishing_house");
  const directory = await mkdtemp(join(tmpdir(), "kujo-publishing-encoding-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const app = createPublishingHouseServer({ cmsOrigin, factoryRoot: directory,
    factoryCommit: "0".repeat(40), databasePath: join(directory, "handoffs.sqlite") });
  const url = await bind(t, app);
  const response = await fetch(url + "/v1/preview", { method: "POST", body: malformedJson('{"run":"'),
    headers: { "Content-Type": "Application/JSON ; Charset=UTF-8", Authorization: "Bearer " + session } });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Invalid Factory JSON");
});

test("Client Portal workspace rejects a damaged upstream project listing", async t => {
  const workspace = createPortalWorkspace({ siteOrigin: "https://fixture.example", portalOrigin: "https://portal.fixture.example",
    resolveSession: async () => session, fetcher: async () => new Response(malformedJson('{"items":[],"note":"')) });
  const url = await bind(t, createServer(workspace));
  const response = await fetch(url + "/portal");
  assert.equal(response.status, 503);
  assert.match(await response.text(), /temporarily unavailable/u);
});

test("Forms Builder and Directories CLIs reject damaged report text", async t => {
  const url = await bind(t, createServer((_request, response) => {
    response.end(malformedJson('{"ok":true,"data":{"items":[],"total":0},"note":"'));
  }));
  const env = { ...process.env, FORMS_URL: url, FORMS_REPORTING_BEARER: bearer.repeat(3) };
  const fixtures = [
    ["forms-builder", "summary"],
    ["directories", "search", url, fileURLToPath(new URL("directories/examples/properties.json", packages))],
  ];
  for (const [name, ...args] of fixtures) {
    const cli = fileURLToPath(new URL(`${name}/src/cli.mjs`, packages));
    await assert.rejects(exec(process.execPath, [cli, ...args], { env, timeout: 6000 }), error => {
      assert.equal(error.code, 1, name);
      assert.match(error.stderr, /encoded data was not valid/u, name);
      assert.equal(error.stdout, "", name);
      return true;
    });
  }
});
