import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createLearningServer } from "../packages/learning-management/src/server.mjs";
import { theme } from "../packages/academy-theme/app/theme.mjs";
import { kit } from "../packages/academy-theme/kit.mjs";

const site = "https://courses.signal-school.example";
const protectedLesson = "Keep microphone gain and wind direction fixed for the two takes.";

test("B04 applies Academy and takes an enrolled learner through private quiz and certification", { timeout: 60000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const original = await loadBlueprint(join(repository, "ecosystem/blueprints/online-course-platform/blueprint.json"));
  const academy = await install(env, "academy", "academy-theme", "theme");
  await patch(base, env, "/v1/themes/" + academy.extension.id, {
    status: "active", config: { package_manifest: academy.manifest, package: academy.package,
      storage: academy.storage, settings: { ...academy.manifest.defaults, ...original.value.theme.settings } },
  });
  const service = await listen(t, createLearningServer({
    cmsOrigin: base, statusBearer: randomBytes(32).toString("hex"), databasePath: join(scratch, "education.sqlite"),
  }));
  const dependencies = original.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.map(plugin => install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const plugin of dependencies) {
    const record = records.find(row => row.plugin_key === plugin.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(plugin.key === "learning_management" && { config: { ...JSON.parse(record.config_json), settings: { service_url: service } } }),
    });
  }
  const result = await applyBlueprint(original, request, env);
  assert.equal(result.blocked, false, JSON.stringify(result));
  assert.deepEqual((await applyBlueprint(original, request, env)).applied, []);
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/academy-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const catalogue = await fetch(front + "/courses");
  assert.equal(catalogue.status, 200);
  assert.match(await catalogue.text(), /Field Audio Fundamentals/u);
  const restricted = await fetch(front + "/lesson/windshield-lab");
  const html = await restricted.text();
  assert.match(html, /Continue in your learning account/u);
  assert.ok(!html.includes(protectedLesson));
  const cms = await request("/v1/entries/by-slug/lesson/windshield-lab");
  assert.ok(!cms.body.includes(protectedLesson));
  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username,
      status: "active", email: username + "@example.test", password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
    } });
    return (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
  }
  const manager = await actor("school-manager", "super_admin");
  const student = await actor("school-learner", "subscriber");
  const visitor = await actor("school-visitor", "subscriber");
  async function call(path, { auth, body, method = body ? "POST" : "GET", expected = 200 } = {}) {
    const response = await fetch(service + path, { method, body: JSON.stringify(body),
      headers: { ...(auth && { Authorization: "Bearer " + auth }), ...(body && { "Content-Type": "application/json" }) },
    });
    const output = await response.json();
    assert.equal(response.status, expected, JSON.stringify(output));
    return output;
  }
  const author = "/v1/admin/courses/field-audio/lessons/";
  await call(author + "room-tone", { auth: manager, body: { expected_version: 0, body: "Record a room without moving the microphone." } });
  await call(author + "windshield-lab", { auth: manager, body: {
    expected_version: 0, body: protectedLesson,
    quiz: { passing_percent: 100, questions: [{ prompt: "What should stay fixed?", choices: ["Gain", "Battery"], answer: 0 }] },
  } });
  const course = "/v1/courses/field-audio";
  const outline = await call(course);
  assert.equal(outline.modules[0].lessons.length, 2);
  assert.ok(!JSON.stringify(outline).includes(protectedLesson));
  await call(course + "/lessons/windshield-lab", { auth: student, expected: 403 });
  await call(course + "/enroll", { auth: student, method: "POST", expected: 201 });
  const room = await call(course + "/lessons/room-tone", { auth: student });
  await call(course + "/lessons/room-tone/complete", { auth: student, body: { expected_version: room.version } });
  const lesson = await call(course + "/lessons/windshield-lab", { auth: student });
  assert.equal(lesson.body, protectedLesson);
  assert.ok(!JSON.stringify(lesson.quiz).includes('"answer":'));
  const resultQuiz = await call(course + "/lessons/windshield-lab/quiz", {
    auth: student, body: { expected_version: lesson.version, answers: [0] }, expected: 201,
  });
  assert.equal(resultQuiz.passed, true);
  const certificate = await call(course + "/certificate", { auth: student, method: "POST", expected: 201 });
  await call("/v1/certificates/" + certificate.id, { auth: visitor, expected: 404 });
});
