import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { cmsDraft } from "../packages/publishing-house/src/factory.mjs";
import { createPublishingHouseServer } from "../packages/publishing-house/src/server.mjs";
import { createEditorialServer } from "../packages/editorial-workflow/src/server.mjs";
import { createEditorialAssistant } from "../packages/ai-editorial-assistant/src/server.mjs";
import { createAutomationServer } from "../packages/automation/src/server.mjs";
import { createAgentControlServer } from "../packages/agent-control-center/src/server.mjs";
import { theme } from "../packages/dispatch-theme/app/theme.mjs";
import { kit } from "../packages/dispatch-theme/kit.mjs";

const factoryRoot = process.env.CMS_PUBLISHING_FACTORY_FIXTURE;
const run = "20261113-065550-16f495f8";
const factoryCommit = "639b6c31f5d3eb171246f324a82d96fbe5c960ff";
const sha256 = "c5859546f37719a02ac2c90d131fa3eaeabc465223d190f8523303a94c394250";
const site = "https://yard-signal.example";
const secret = () => randomBytes(32).toString("hex");

test("B10 stages a verified Factory draft, checks evidence and requires separate human approval before publishing", {
  timeout: 90000, skip: !factoryRoot && "Set CMS_PUBLISHING_FACTORY_FIXTURE to the approved checkout with the retained public demo run",
}, async t => {
  const automationBearer = secret();
  const controlBearer = secret();
  const { base, env, request, scratch } = await fixtureCms(t, { CMS_SITE_URL: site,
    CMS_PLUGIN_AUTOMATION_BEARER: automationBearer, CMS_PLUGIN_AGENT_CONTROL_CENTER_BEARER: controlBearer,
    CMS_PLUGIN_RUNTIME_ALLOW_PRIVATE: "true", CMS_PLUGIN_HOOK_ALLOW_HTTP: "true", CMS_PLUGIN_HOOK_URL_ALLOWLIST: "127.0.0.1",
    CMS_PLUGIN_HOOK_URL_DENYLIST: "localhost,10.*,192.168.*,169.254.*,0.0.0.0,::1,*.local",
  });
  const archive = process.env.B10_BLUEPRINT_ARCHIVE_DIR;
  const blueprint = await loadBlueprint(join(archive ?? join(repository, "ecosystem/blueprints/agent-operated-publication"), "blueprint.json"));
  const release = await install(env, "dispatch", "dispatch-theme", "theme");
  await patch(base, env, "/v1/themes/" + release.extension.id, {
    status: "active", config: { package_manifest: release.manifest, package: release.package,
      storage: release.storage, settings: { ...release.manifest.defaults, ...blueprint.value.theme.settings } },
  });
  const services = {
    publishing_house: await listen(t, createPublishingHouseServer({ cmsOrigin: base, factoryRoot, factoryCommit, databasePath: join(scratch, "publishing-house.sqlite") })),
    editorial_workflow: await listen(t, createEditorialServer({ cmsOrigin: base, databasePath: join(scratch, "reviews.sqlite"),
      serviceBearer: secret() })),
    ai_editorial_assistant: await listen(t, createEditorialAssistant({ cmsOrigin: base, provider: async input => ({
      proposal: "Confirm the opening wording against the selected local evidence.",
      citations: [{ id: input.sources[0].id, quote: input.sources[0].body.slice(0, 30) }],
      open_questions: [],
    }) })),
  };
  const automation = createAutomationServer({ cmsOrigin: base, cmsBearer: env.CMS_API_TOKEN,
    statusBearer: automationBearer, hookSecret: secret(), databasePath: join(scratch, "automation.sqlite"),
    ruleSource: JSON.parse(await readFile(new URL("../packages/automation/fixtures/rules.json", import.meta.url))), autoProcess: false,
  });
  services.automation = await listen(t, automation.server);
  t.after(() => automation.close());
  const dependencies = blueprint.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.map(item => install(env, item.key, item.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const item of dependencies) {
    const record = records.find(row => row.plugin_key === item.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[item.key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[item.key] } } }),
    });
  }
  assert.equal((await applyBlueprint(blueprint, request, env)).blocked, false);
  assert.deepEqual((await applyBlueprint(blueprint, request, env)).applied, []);
  async function person(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username, status: "active",
      email: username + "@example.test", password_hash: secret(), password_salt: secret(),
    } });
    const { session } = await request("/v1/auth/sessions", { payload: { user_id: user.id } });
    return { id: user.id, token: session.token };
  }
  const manager = await person("publisher-manager", "super_admin");
  const author = await person("publisher-writer", "editor");
  const editor = await person("publisher-reviewer", "editor");
  async function call(service, path, token, expected = 200, body) {
    const response = await fetch(services[service] + path, { method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { ...(body && { "Content-Type": "application/json" }), ...(token && { Authorization: "Bearer " + token }) },
    });
    const value = await response.json();
    assert.equal(response.status, expected, JSON.stringify(value));
    return value;
  }
  const candidate = await call("publishing_house", "/v1/preview", manager.token, 200, { run, sha256 });
  assert.equal(candidate.provenance.factory_status, "approval_required");
  const draft = await call("publishing_house", "/v1/draft", manager.token, 201, { run, sha256, reviewed_draft: true });
  const lookup = "/article/" + cmsDraft(candidate).slug;
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/dispatch-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const privatePage = await fetch(front + lookup);
  assert.equal(privatePage.status, 404);
  await privatePage.body.cancel();
  const suggested = await call("ai_editorial_assistant", "/v1/proposals", manager.token, 200, { mode: "outline",
    sources: [draft.id], brief: "Propose an outline for the approved editorial review.", allow_provider: true,
  });
  assert.equal(suggested.review_required, true);
  const definition = JSON.parse(await readFile(new URL("../packages/agent-control-center/fixtures/registry.json", import.meta.url)));
  definition.assignments[0].entry_id = draft.id;
  definition.assignments[0].operators = [manager.id];
  services.agent_control_center = await listen(t, createAgentControlServer({ cmsOrigin: base, siteUrl: site,
    statusBearer: controlBearer, registrySource: definition, dispatchRoot: scratch, runledgerRoot: scratch,
  }));
  const registry = records.find(row => row.plugin_key === "agent_control_center");
  await patch(base, env, "/v1/plugins/" + registry.id, {
    config: { ...JSON.parse(registry.config_json), settings: { service_url: services.agent_control_center } },
  });
  const assignments = await call("agent_control_center", "/v1/admin/assignments", manager.token);
  assert.ok(JSON.stringify(assignments).includes("editorial-review"));
  const automationResult = await call("agent_control_center", "/v1/admin/assignments/editorial-review/automation", manager.token);
  assert.ok(JSON.stringify(automationResult).includes("receipt"));
  const assignment = await call("editorial_workflow", "/v1/workflows", manager.token, 201, {
    entry_id: draft.id, assignee_id: author.id, reviewer_id: editor.id,
  });
  const action = "/v1/workflows/" + draft.id + "/actions";
  const review = await call("editorial_workflow", action, author.token, 200, {
    action: "request_review", expected_version: assignment.version,
  });
  await call("editorial_workflow", action, author.token, 403, { action: "approve", expected_version: review.version });
  const approved = await call("editorial_workflow", action, editor.token, 200, {
    action: "approve", expected_version: review.version,
  });
  const published = await call("editorial_workflow", action, editor.token, 200, {
    action: "publish", expected_version: approved.version,
  });
  assert.equal(published.stage, "published");
  const publicPage = await fetch(front + lookup);
  assert.equal(publicPage.status, 200);
  assert.match(await publicPage.text(), /VideoOps/u);
  const final = await request("/v1/entries/" + draft.id);
  assert.equal(JSON.parse(final.meta_json).publishing_house.package_sha256, sha256);
});
