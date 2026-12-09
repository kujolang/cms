import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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

test("B10 hands verified Factory evidence to a separate reviewer and publishes through the native CMS scheduler", {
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
  const reader = await person("publisher-reader", "viewer");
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
  async function requestReview(id) {
    const assignment = await call("editorial_workflow", "/v1/workflows", manager.token, 201, {
      entry_id: id, assignee_id: author.id, reviewer_id: editor.id,
    });
    return call("editorial_workflow", "/v1/workflows/" + id + "/actions", author.token, 200, {
      action: "request_review", expected_version: assignment.version,
    });
  }
  const workflowPath = "/v1/workflows/" + draft.id;
  const action = workflowPath + "/actions";
  const review = await requestReview(draft.id);
  await call("editorial_workflow", action, author.token, 403, { action: "approve", expected_version: review.version });
  await call("editorial_workflow", workflowPath, reader.token, 404);
  const privateNote = "Fixture reviewer assessment stays in the editorial inbox.";
  const approved = await call("editorial_workflow", action, editor.token, 200, {
    action: "approve", expected_version: review.version, note: privateNote,
  });
  const instant = (Math.ceil(Date.now() / 1000) + 6) * 1000;
  const scheduledAt = new Date(instant).toISOString();
  const schedule = { action: "schedule", expected_version: approved.version, at: scheduledAt };
  await call("editorial_workflow", action, reader.token, 404, schedule);
  await call("editorial_workflow", action, author.token, 403, schedule);
  const queued = await call("editorial_workflow", action, editor.token, 200, schedule);
  assert.equal(queued.stage, "queued");
  assert.equal(queued.run_at, scheduledAt);
  const entryPath = "/v1/entries/" + draft.id;
  const scheduled = await request(entryPath);
  assert.equal(scheduled.status, "scheduled");
  assert.equal(scheduled.published_at, scheduledAt);
  const pendingPage = await fetch(front + lookup);
  assert.equal(pendingPage.status, 404);
  await pendingPage.body.cancel();

  const calendar = "/v1/calendar?" + new URLSearchParams({
    from: new Date(instant - 86_400_000).toISOString(), until: new Date(instant + 86_400_000).toISOString(),
  });
  const authorCalendar = await call("editorial_workflow", calendar, author.token);
  assert.deepEqual(authorCalendar.assignments.map(item => [item.entry_id, item.stage, item.run_at]), [[draft.id, "queued", scheduledAt]]);
  assert.deepEqual((await call("editorial_workflow", calendar, reader.token)).assignments, []);
  const revisionsPath = entryPath + "/revisions";
  const privateRevisions = await fetch(base + revisionsPath, { headers: { "x-cms-session": reader.token } });
  assert.equal(privateRevisions.status, 403);
  await privateRevisions.body.cancel();
  const revisions = await fetch(base + revisionsPath, { headers: { "x-cms-session": editor.token } });
  assert.equal(revisions.status, 200);
  const { data: { items } } = await revisions.json();
  const reviewed = items.find(item => item.revision_note.startsWith("editorial-workflow:"));
  assert.equal(reviewed?.entry_id, draft.id);
  assert.equal(reviewed.status, "draft");
  assert.deepEqual(JSON.parse(reviewed.meta_json).publishing_house, candidate.provenance);
  assert.equal(createHash("sha256").update(reviewed.body).digest("hex"), candidate.provenance.article_sha256);

  const scheduler = "/v1/entries/scheduler/run";
  const readerAttempt = await fetch(base + scheduler, { method: "POST", headers: { "x-cms-session": reader.token } });
  assert.equal(readerAttempt.status, 403);
  await readerAttempt.body.cancel();
  await delay(Math.max(0, instant - Date.now()) + 200);
  const processed = await fetch(base + scheduler, { method: "POST", headers: { "x-cms-session": editor.token } });
  assert.equal(processed.status, 200);
  assert.ok((await processed.json()).data.published_ids.includes(draft.id));
  const synced = await call("editorial_workflow", action, editor.token, 200, {
    action: "sync", expected_version: queued.version,
  });
  assert.equal(synced.stage, "published");
  const publicPage = await fetch(front + lookup);
  assert.equal(publicPage.status, 200);
  const html = await publicPage.text();
  assert.match(html, /VideoOps/u);
  assert.ok(!html.includes(privateNote) && !html.includes(reviewed.revision_note));
  const final = await request(entryPath);
  assert.deepEqual(JSON.parse(final.meta_json).publishing_house, candidate.provenance);

  const bulletin = await request("/v1/entries", { payload: {
    title: "Depot repairs update", slug: "depot-repairs-update", body: "The fictional depot reopened after repairs.",
    content_type_key: "article", status: "draft",
  } });
  const bulletinPath = "/v1/workflows/" + bulletin.id + "/actions";
  const bulletinReview = await requestReview(bulletin.id);
  const bulletinApproved = await call("editorial_workflow", bulletinPath, editor.token, 200, {
    action: "approve", expected_version: bulletinReview.version,
  });
  const bulletinPublished = await call("editorial_workflow", bulletinPath, editor.token, 200, {
    action: "publish", expected_version: bulletinApproved.version,
  });
  assert.equal(bulletinPublished.stage, "published");
  const publicBulletin = await fetch(front + "/article/depot-repairs-update");
  assert.equal(publicBulletin.status, 200);
  assert.match(await publicBulletin.text(), /fictional depot reopened/u);
});
