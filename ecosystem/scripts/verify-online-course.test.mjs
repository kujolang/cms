import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createLearningServer } from "../packages/learning-management/src/server.mjs";
import { createMembershipServer } from "../packages/memberships/src/server.mjs";
import { stripeFixture, stripeKey, webhookSecret, plans } from "../packages/subscriptions/fixtures/stripe.mjs";
import { theme } from "../packages/academy-theme/app/theme.mjs";
import { kit } from "../packages/academy-theme/kit.mjs";

const site = "https://courses.signal-school.example";
const protectedLesson = "Keep microphone gain and wind direction fixed for the two takes.";
const course = "field-audio";
const plan = plans[0];
const secret = () => randomBytes(32).toString("hex");

test("B04 takes a learner through sandbox acquisition, enrollment, private quiz, progress and certification", { timeout: 60_000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const archive = process.env.B04_BLUEPRINT_ARCHIVE_DIR;
  const packageArchive = process.env.B03_SUBSCRIPTIONS_ARCHIVE_DIR;
  const { createSubscriptionsServer } = packageArchive
    ? await import(pathToFileURL(join(packageArchive, "src/server.mjs")).href) : await import("../packages/subscriptions/src/server.mjs");
  const { createCourseSite } = archive
    ? await import(pathToFileURL(join(archive, "runtime/course-site.mjs")).href) : await import("../blueprints/course-site.mjs");
  const { billingReference } = archive
    ? await import(pathToFileURL(join(archive, "runtime/member-site.mjs")).href) : await import("../blueprints/member-site.mjs");
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const publicSite = "http://127.0.0.1:" + port;

  async function actor(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username,
      status: "active", email: username + "@example.test", password_hash: secret(), password_salt: secret(),
    } });
    return { id: user.id, session: (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token };
  }
  const manager = await actor("school-manager", "super_admin");
  const student = await actor("school-learner", "subscriber");
  const visitor = await actor("school-visitor", "subscriber");

  const original = await loadBlueprint(archive ? join(archive, "blueprint.json") :
    join(repository, "ecosystem/blueprints/online-course-platform/blueprint.json"));
  const academy = await install(env, "academy", "academy-theme", "theme");
  await patch(base, env, "/v1/themes/" + academy.extension.id, {
    status: "active", config: { package_manifest: academy.manifest, package: academy.package,
      storage: academy.storage, settings: { ...academy.manifest.defaults, ...original.value.theme.settings } },
  });
  const bridge = secret();
  const operator = secret();
  const referenceSecret = secret();
  const reference = billingReference(referenceSecret, student.id, plan.key);
  const stripe = stripeFixture(reference);
  let time = Date.now();
  const services = {};
  services.memberships = await listen(t, createMembershipServer({
    cmsOrigin: base, statusBearer: secret(), subscriptionsBearer: bridge, subscriptionTiers: [plan.tier],
    databasePath: join(scratch, "learning-entitlements.sqlite"), now: () => time,
  }));
  services.learning_management = await listen(t, createLearningServer({
    cmsOrigin: base, membershipsOrigin: services.memberships, statusBearer: secret(), databasePath: join(scratch, "education.sqlite"),
  }));
  const subscriptions = createSubscriptionsServer({
    siteUrl: publicSite, plans, stripeKey, webhookSecret, adminBearer: operator,
    membershipsOrigin: services.memberships, membershipsBearer: bridge, databasePath: join(scratch, "billing.sqlite"),
    stripeFetch: (url, options) => {
      if (options.method !== "POST" || new URL(url).pathname !== "/v1/checkout/sessions") return stripe.fetchImpl(url, options);
      const body = new URLSearchParams(options.body);
      for (const name of ["success_url", "cancel_url"]) {
        assert.equal(body.get(name), publicSite + "/checkout/return");
        body.set(name, stripe.origin + "/checkout/return");
      }
      return stripe.fetchImpl(url, { ...options, body });
    },
    now: () => time,
  });
  services.subscriptions = await listen(t, subscriptions.server);
  t.after(() => subscriptions.close());

  const dependencies = original.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.map(plugin => install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const plugin of dependencies) {
    const record = records.find(row => row.plugin_key === plugin.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[plugin.key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[plugin.key] } } }),
    });
  }
  const installed = await applyBlueprint(original, request, env);
  assert.equal(installed.blocked, false, JSON.stringify(installed));
  assert.deepEqual((await applyBlueprint(original, request, env)).applied, []);
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/academy-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const gateway = createCourseSite({ siteOrigin: publicSite, cmsOrigin: base, theme: front, memberships: services.memberships,
    learningOrigin: services.learning_management, subscriptions: services.subscriptions, subscriptionBearer: operator,
    referenceSecret, course, plan: plan.key, tier: plan.tier, planLabel: "Field Audio Fundamentals · $10 monthly in test checkout",
  });
  gateway.listen(port, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise(resolve => gateway.close(resolve)));

  async function native(service, path, { token, body, headers = {}, method = body ? "POST" : "GET", expected = 200 } = {}) {
    const response = await fetch(services[service] + path, { method,
      ...(body && { body: typeof body === "string" ? body : JSON.stringify(body) }),
      headers: { ...headers, ...(token && { Authorization: "Bearer " + token }), ...(body && { "Content-Type": "application/json" }) },
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  async function browser(path, { cookie, form, origin = publicSite, expected = 200 } = {}) {
    const response = await fetch(publicSite + path, { redirect: "manual", method: form ? "POST" : "GET",
      headers: { ...(cookie && { Cookie: cookie }), ...(form && { Origin: origin }) },
      ...(form && { body: new URLSearchParams(form) }),
    });
    const body = await response.text();
    assert.equal(response.status, expected, body);
    return { body, headers: response.headers };
  }
  async function signIn(person) {
    const result = await browser("/member/sign-in", { form: { session: person.session }, expected: 303 });
    const cookie = result.headers.get("set-cookie");
    assert.equal(result.headers.get("location"), "/member/account");
    assert.match(cookie, /Path=\/; Max-Age=1800; HttpOnly; SameSite=Lax/u);
    assert.ok(!cookie.includes(person.session));
    return cookie.split(";", 1)[0];
  }

  assert.match((await browser("/courses")).body, /Field Audio Fundamentals/u);
  assert.match((await browser("/course/field-audio")).body, /href="\/member\/join"[^>]*>Enroll/u);
  const publicLesson = await browser("/lesson/windshield-lab");
  assert.match(publicLesson.body, /href="\/learn\/lesson\/windshield-lab"[^>]*>Open learning account/u);
  assert.ok(!publicLesson.body.includes(protectedLesson));
  assert.ok(!(await request("/v1/entries/by-slug/lesson/windshield-lab")).body.includes(protectedLesson));

  await native("memberships", "/v1/admin/tiers", { token: manager.session, body: {
    key: plan.tier, name: "Field Audio access", rank: 1, active: true, expected_version: 0,
  } });
  const author = "/v1/admin/courses/" + course + "/lessons/";
  await native("learning_management", author + "room-tone", { token: manager.session, body: {
    expected_version: 0, body: "Record a room without moving the microphone.",
  } });
  await native("learning_management", author + "windshield-lab", { token: manager.session, body: {
    expected_version: 0, body: protectedLesson,
    quiz: { passing_percent: 100, questions: [{ prompt: "What should stay fixed?", choices: ["Gain", "Battery"], answer: 0 }] },
  } });
  const outline = await native("learning_management", "/v1/courses/" + course);
  assert.deepEqual(outline.tiers, [plan.tier]);
  assert.equal(outline.modules[0].lessons.length, 2);
  assert.ok(!JSON.stringify(outline).includes(protectedLesson));

  const lessonPath = "/learn/lesson/windshield-lab";
  await browser("/learn", { expected: 401 });
  const studentCookie = await signIn(student);
  const visitorCookie = await signIn(visitor);
  assert.match((await browser("/learn", { cookie: studentCookie })).body, /Start test checkout/u);
  await browser("/learn/enroll", { cookie: studentCookie, form: {}, expected: 403 });
  await browser(lessonPath, { cookie: studentCookie, expected: 403 });
  await browser("/member/start", { cookie: visitorCookie, form: { subject: student.id, plan: plan.key }, expected: 400 });
  assert.equal(stripe.requests.length, 0);
  const checkout = await browser("/member/start", { cookie: studentCookie, form: { generation: "1" }, expected: 303 });
  assert.equal(checkout.headers.get("location"), stripe.checkout.url);
  assert.match((await browser("/checkout/return")).body, /href="\/member\/account"/u);
  const billing = await native("subscriptions", "/v1/admin/subscriptions/" + reference, { token: operator });
  assert.equal(billing.subject, student.id);
  assert.equal(billing.plan, plan.key);
  await browser("/learn/enroll", { cookie: studentCookie, form: {}, expected: 403 });

  stripe.complete();
  stripe.invoice({ paid: true, first: true });
  const event = stripe.signed("checkout.session.completed", stripe.checkout);
  await native("subscriptions", "/webhooks/stripe", { headers: event.headers, body: event.raw });
  assert.match((await browser("/member/account", { cookie: studentCookie })).body, /href="\/learn">Open learning workspace/u);
  assert.match((await browser("/learn", { cookie: studentCookie })).body, /Enroll in this course/u);
  await browser("/learn/enroll", { cookie: studentCookie, form: {}, origin: "https://untrusted.example.test", expected: 403 });
  assert.equal((await browser("/learn/enroll", { cookie: studentCookie, form: {}, expected: 303 })).headers.get("location"), "/learn");
  await browser("/learn/enroll", { cookie: visitorCookie, form: {}, expected: 403 });
  assert.match((await browser("/learn", { cookie: studentCookie })).body, /0 of 2 lessons complete/u);
  await browser("/learn/certificate", { cookie: studentCookie, form: {}, expected: 409 });

  const roomPath = "/learn/lesson/room-tone";
  const room = await browser(roomPath, { cookie: studentCookie });
  assert.match(room.body, /Record a room without moving the microphone/u);
  const roomVersion = /name="version" value="(\d+)"/u.exec(room.body)[1];
  await browser(roomPath + "/complete", { cookie: studentCookie, form: { version: roomVersion }, expected: 303 });
  const lesson = await browser(lessonPath, { cookie: studentCookie });
  assert.match(lesson.body, /Keep microphone gain and wind direction fixed/u);
  assert.match(lesson.body, /name="answer0" value="0"> Gain/u);
  assert.ok(!lesson.body.includes('"answer":'));
  assert.ok(!(await browser(lessonPath, { cookie: visitorCookie, expected: 403 })).body.includes(protectedLesson));
  const quizVersion = /name="version" value="(\d+)"/u.exec(lesson.body)[1];
  await browser(lessonPath + "/complete", { cookie: studentCookie, form: { version: quizVersion }, expected: 409 });
  const missed = await browser(lessonPath + "/quiz", { cookie: studentCookie, form: { version: quizVersion, answer0: 1 } });
  assert.match(missed.body, /Score 0%/u);
  const passed = await browser(lessonPath + "/quiz", { cookie: studentCookie, form: { version: quizVersion, answer0: 0 } });
  assert.match(passed.body, /Quiz passed/u);
  assert.match((await browser("/learn", { cookie: studentCookie })).body, /2 of 2 lessons complete/u);
  const issued = await browser("/learn/certificate", { cookie: studentCookie, form: {}, expected: 303 });
  const certificate = issued.headers.get("location");
  assert.match(certificate, /^\/learn\/certificate\/[a-f0-9-]{36}$/u);
  assert.match((await browser(certificate, { cookie: studentCookie })).body, /school-learner completed Field Audio Fundamentals/u);
  await browser(certificate, { cookie: visitorCookie, expected: 404 });
  await browser(certificate, { expected: 401 });

  time = (stripe.item.current_period_end + 1) * 1000;
  await browser(lessonPath, { cookie: studentCookie, expected: 403 });
  assert.match((await browser(certificate, { cookie: studentCookie })).body, /Course completion certificate/u);
});
