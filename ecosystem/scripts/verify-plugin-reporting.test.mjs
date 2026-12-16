import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { inspectZip } from "../../scripts/read-extension-package.mjs";
import { fixtureCms, listen, patch, repository } from "../blueprints/fixture.mjs";

const exec = promisify(execFile);
const ecosystem = join(repository, "ecosystem");
const { missions } = JSON.parse(await readFile(join(ecosystem, "mission.json"), "utf8"));
const abilityBridge = process.env.CMS_ABILITY_MCP_BRIDGE;

function stdioClient(t, fixture, token) {
  const child = spawn(process.execPath, [abilityBridge], {
    env: { ...process.env, KUJO_ABILITY_GATEWAY_URL: fixture.base, KUJO_ABILITY_GATEWAY_TOKEN: token },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const ended = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
    lines.close();
  });
  let id = 0;
  return async (method, params = {}) => {
    const requestId = ++id;
    const abort = AbortSignal.timeout(15000);
    return new Promise((resolve, reject) => {
      function cleanup() {
        lines.off("line", receive);
        child.off("exit", exited);
        abort.removeEventListener("abort", timedOut);
      }
      function exited() { cleanup(); reject(new Error("Ability MCP bridge exited")); }
      function timedOut() { cleanup(); reject(new Error(method + " timed out")); }
      function receive(line) {
        const message = JSON.parse(line);
        if (message.id !== requestId) return;
        cleanup();
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      }
      lines.on("line", receive);
      child.once("exit", exited);
      abort.addEventListener("abort", timedOut, { once: true });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }) + "\n");
    });
  };
}

test("all 50 pinned plugins install, tool discovery agrees with the manifests, and private reports run through CMS", { timeout: 150000 }, async t => {
  const secret = () => randomBytes(32).toString("hex");
  const analyticsReportBearer = secret();
  const formsReportBearer = secret();
  const formsAdminBearer = secret();
  const site = "https://operator-fixture.example";
  const fixture = await fixtureCms(t, {
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true",
    CMS_PLUGIN_HOOK_ALLOW_HTTP: "true",
    CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
    CMS_PLUGIN_ANALYTICS_BEARER: analyticsReportBearer,
    CMS_PLUGIN_FORMS_BUILDER_BEARER: formsReportBearer,
  });
  const { base, env, request, scratch } = fixture;
  const plugins = missions.filter(item => item.kind === "plugin");
  assert.equal(plugins.length, 50);
  const providers = new Map();
  const expected = [];
  const permissions = new Map();
  for (const { release } of plugins) {
    const receipt = JSON.parse(await readFile(join(ecosystem, release.receipt), "utf8"));
    const archive = join(ecosystem, release.directory, receipt.artifact);
    const bytes = await readFile(archive);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), receipt.sha256, release.key);
    const { manifest } = inspectZip(bytes);
    const uploaded = await request("/v1/extensions/packages/upload", {
      payload: { data_base64: bytes.toString("base64"), expected_sha256: receipt.sha256, expected_kind: "plugin" },
    });
    assert.equal(uploaded.package.sha256, receipt.sha256);
    assert.equal(uploaded.extension.status, "inactive");
    for (const ability of manifest.abilities ?? []) {
      const id = "kujo.plugin." + manifest.key + "." + ability.name;
      expected.push(id);
      permissions.set(id, ability.permission);
    }
    if (["analytics", "forms_builder"].includes(manifest.key)) {
      const directory = join(scratch, manifest.key);
      await mkdir(directory);
      await exec("unzip", ["-q", archive, "-d", directory]);
      const entry = await import(pathToFileURL(join(directory, "src/server.mjs")));
      if (manifest.key === "analytics") {
        const origin = await listen(t, entry.analyticsServer({
          siteOrigin: site, adminBearer: secret(), reportBearer: analyticsReportBearer, databasePath: ":memory:",
          allowedEvents: ["page_view", "conversion"], allowedCampaigns: ["spring"],
        }));
        providers.set(manifest.key, origin);
      } else {
        const service = entry.createFormsServer({
          origin: site, adminBearer: formsAdminBearer, reportingBearer: formsReportBearer,
          databasePath: join(scratch, "forms.sqlite"),
        });
        service.server.listen(0, "127.0.0.1");
        await once(service.server, "listening");
        t.after(() => service.close());
        providers.set(manifest.key, `http://127.0.0.1:${service.server.address().port}`);
      }
    }
  }
  const inactive = await request("/v1/ai/mcp/tools");
  assert.ok(inactive.tools.every(tool => !tool.abilityId.startsWith("kujo.plugin.")));
  const installed = await request("/v1/plugins?limit=100");
  assert.equal(installed.items.length, plugins.length);
  for (const plugin of installed.items) {
    const provider = providers.get(plugin.plugin_key);
    const config = JSON.parse(plugin.config_json);
    await patch(base, env, "/v1/plugins/" + plugin.id, {
      status: "active", ...(provider && { config: { ...config, settings: { service_url: provider } } }),
    });
  }

  const analyticsOrigin = providers.get("analytics");
  const logged = await fetch(analyticsOrigin + "/v1/events", { method: "POST",
    headers: { Origin: site, "content-type": "application/json" },
    body: JSON.stringify({ event: "conversion", path: "/", campaign: "spring" }),
  });
  assert.equal(logged.status, 204);
  const formsOrigin = providers.get("forms_builder");
  const form = await fetch(formsOrigin + "/v1/admin/forms", { method: "POST",
    headers: { Authorization: "Bearer " + formsAdminBearer, "content-type": "application/json" },
    body: JSON.stringify({ key: "request-demo", revision: 0, definition: {
      label: "Request a demo", published: true, fields: [{ key: "email", label: "Email", type: "email", required: true }],
    } }),
  });
  assert.equal(form.status, 200, await form.text());
  const submitted = await fetch(formsOrigin + "/v1/forms/request-demo/submissions", { method: "POST",
    headers: { Origin: site, "content-type": "application/json" },
    body: JSON.stringify({ revision: 1, values: { email: "private@example.test" }, website: "" }),
  });
  assert.equal(submitted.status, 202, await submitted.text());

  const descriptors = await request("/v1/ai/mcp/tools");
  assert.deepEqual(descriptors.tools.map(tool => tool.abilityId).filter(id => id.startsWith("kujo.plugin.")).sort(), expected.sort());
  assert.equal(new Set(descriptors.tools.map(tool => tool.name)).size, descriptors.tools.length);
  for (const permission of new Set(permissions.values())) {
    const role_key = "only_" + permission.replace(".", "_");
    await request("/v1/auth/roles", { payload: { role_key, name: role_key, permissions: ["cms.read", permission] } });
    const { token_secret } = await request("/v1/auth/tokens", { payload: { label: role_key, role_key } });
    const headers = { Authorization: "Bearer " + token_secret, "content-type": "application/json" };
    const scoped = descriptors.tools.filter(tool => permissions.get(tool.abilityId) === permission);
    const names = scoped.map(tool => tool.name).sort();
    const pluginNames = tools => tools.filter(tool => tool.name.startsWith("plugin-")).map(tool => tool.name).sort();
    const response = await fetch(base + "/v1/ai/mcp/tools", { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(pluginNames((await response.json()).data.tools), names, permission);
    const cli = { cwd: repository, env: { ...process.env, ...env, CMS_API_TOKEN: token_secret } };
    const { stdout } = await exec("bash", ["scripts/cms-ai.sh", "mcp-tools"], cli);
    assert.deepEqual(pluginNames(JSON.parse(stdout).data.tools), names);
    const rpc = abilityBridge && stdioClient(t, fixture, token_secret);
    if (rpc) {
      await rpc("initialize");
      assert.deepEqual(pluginNames((await rpc("tools/list")).tools), names);
    }
    for (const tool of descriptors.tools.filter(tool => permissions.has(tool.abilityId) && !scoped.includes(tool))) {
      const denied = await fetch(base + "/v1/abilities/" + tool.ability + "/run", {
        method: "POST", headers, body: JSON.stringify({ input: {} }),
      });
      await denied.body?.cancel();
      assert.equal(denied.status, 403, role_key + " " + tool.ability);
      await assert.rejects(exec("bash", ["scripts/cms-ai.sh", "run", tool.ability, "{}"], cli),
        error => error.code === 22 && error.stderr.includes("403"), tool.ability);
      if (rpc) {
        const result = await rpc("tools/call", { name: tool.name, arguments: {} }).catch(error => {
          assert.match(error.message, /unknown tool|not found|not available|forbidden/i);
          return { isError: true };
        });
        assert.equal(result.isError, true, tool.name);
      }
    }
  }
  const viewer = await request("/v1/auth/tokens", { payload: { label: "read-only plugin fixture", role_key: "viewer" } });
  const view = await fetch(base + "/v1/ai/mcp/tools", { headers: { Authorization: "Bearer " + viewer.token_secret } });
  assert.equal(view.status, 200);
  const visible = (await view.json()).data.tools;
  assert.ok(visible.some(tool => tool.ability === "cms/site-info"));
  for (const operation of ["plugin-analytics/analytics-breakdown", "plugin-forms_builder/forms-overview"]) {
    assert.ok(!visible.some(tool => tool.ability === operation));
    const denied = await fetch(base + "/v1/abilities/" + operation + "/run", {
      method: "POST", headers: { Authorization: "Bearer " + viewer.token_secret, "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    assert.equal(denied.status, 403);
    await denied.body.cancel();
  }

  const analytics = "plugin-analytics/analytics-breakdown";
  const forms = "plugin-forms_builder/forms-overview";
  const input = { group: "campaign", event: "conversion", campaign: "spring", path: "/" };
  const traffic = await request("/v1/abilities/" + analytics + "/run", { payload: { input } });
  assert.deepEqual(traffic.result.rows, [{ value: "spring", count: 1 }]);
  const { stdout } = await exec("bash", ["scripts/cms-ai.sh", "run", analytics, JSON.stringify(input)],
    { cwd: repository, env: { ...process.env, ...env } });
  assert.deepEqual(JSON.parse(stdout).data.result, traffic.result);
  const inbox = await request("/v1/abilities/" + forms + "/run", { payload: { input: {} } });
  assert.deepEqual(inbox.result.items, [{ key: "request-demo", revision: 1, published: true, submissions: 1, pending: 1, notification_failures: 0 }]);
  assert.ok(!JSON.stringify(inbox).includes("private@example.test"));

  await t.test("portable STDIO MCP discovery and invocation", { skip: !abilityBridge && "Set CMS_ABILITY_MCP_BRIDGE to the pinned Kujo Ability launcher" }, async host => {
    const rpc = stdioClient(host, fixture, env.CMS_API_TOKEN);
    await rpc("initialize");
    const list = await rpc("tools/list");
    assert.equal(list.tools.length, descriptors.tools.length);
    for (const [operation, args, result] of [[analytics, input, traffic.result], [forms, {}, inbox.result]]) {
      const name = operation.replace("/", "__");
      const tool = list.tools.find(item => item.name === name);
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.outputSchema.properties.result.type, "object");
      const called = await rpc("tools/call", { name, arguments: args });
      assert.equal(called.isError, undefined, JSON.stringify(called));
      assert.equal(called.structuredContent.receipt.status, "succeeded");
      assert.deepEqual(called.structuredContent.result, result);
    }
    const viewerRpc = stdioClient(host, fixture, viewer.token_secret);
    const viewerList = await viewerRpc("tools/list");
    assert.deepEqual(viewerList.tools.map(tool => tool.name), visible.map(tool => tool.name));
  });
});
