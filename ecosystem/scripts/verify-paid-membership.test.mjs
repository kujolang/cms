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
import { createMembershipServer } from "../packages/memberships/src/server.mjs";
import { stripeFixture, stripeKey, webhookSecret, plans } from "../packages/subscriptions/fixtures/stripe.mjs";
import { theme } from "../packages/collective-theme/app/theme.mjs";
import { kit } from "../packages/collective-theme/kit.mjs";

const site = "https://commons-workshop.example";
const secret = () => randomBytes(32).toString("hex");
const privateBody = "The members-only notes describe checking the loose drive belt at the bench.";

test("B03 joins from the site and keeps discussions behind a recurring sandbox entitlement", { timeout: 60_000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const archive = process.env.B03_BLUEPRINT_ARCHIVE_DIR;
  const { billingReference, createMemberSite } = archive
    ? await import(pathToFileURL(join(archive, "runtime/member-site.mjs")).href) : await import("../blueprints/member-site.mjs");
  const packageArchive = process.env.B03_SUBSCRIPTIONS_ARCHIVE_DIR;
  const { createSubscriptionsServer } = packageArchive
    ? await import(pathToFileURL(join(packageArchive, "src/server.mjs")).href) : await import("../packages/subscriptions/src/server.mjs");
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const publicSite = "http://127.0.0.1:" + port;
  async function account(username, role_key) {
    const user = await request("/v1/users", { payload: { username, role_key, display_name: username,
      email: username + "@example.test", status: "active", password_hash: secret(), password_salt: secret(),
    } });
    const session = (await request("/v1/auth/sessions", { payload: { user_id: user.id } })).session.token;
    return { id: user.id, session };
  }
  const manager = await account("workshop-manager", "super_admin");
  const member = await account("workshop-member", "subscriber");
  const outsider = await account("workshop-outsider", "subscriber");

  const input = await loadBlueprint(archive ? join(archive, "blueprint.json") :
    join(repository, "ecosystem/blueprints/paid-membership-community/blueprint.json"));
  const collective = await install(env, "collective", "collective-theme", "theme");
  const community = await install(env, "community", "community", "plugin");
  const { createCommunityServer } = await import(pathToFileURL(join(community.storage.install_root, "src/server.mjs")));
  await patch(base, env, "/v1/themes/" + collective.extension.id, {
    status: "active", config: { package_manifest: collective.manifest, package: collective.package, storage: collective.storage,
      settings: { ...collective.manifest.defaults, ...input.value.theme.settings } },
  });
  const bridge = secret();
  const operator = secret();
  const referenceSecret = secret();
  const plan = plans[0];
  const reference = billingReference(referenceSecret, member.id, plan.key);
  const stripe = stripeFixture(reference);
  let clock = Date.now();
  let renewedStripe;
  const services = {};
  services.memberships = await listen(t, createMembershipServer({
    cmsOrigin: base, statusBearer: secret(), subscriptionsBearer: bridge, subscriptionTiers: [plan.tier],
    databasePath: join(scratch, "entitlements.sqlite"), now: () => clock,
  }));
  services.community = await listen(t, createCommunityServer({
    cmsOrigin: base, membershipsOrigin: services.memberships, statusBearer: secret(),
    databasePath: join(scratch, "discussions.sqlite"), now: () => clock,
  }));
  const subscriptions = createSubscriptionsServer({
    siteUrl: publicSite, plans, stripeKey, webhookSecret, adminBearer: operator,
    membershipsOrigin: services.memberships, membershipsBearer: bridge, databasePath: join(scratch, "billing.sqlite"),
    stripeFetch: (url, options) => {
      const path = new URL(url).pathname;
      if (options.method !== "POST" || path !== "/v1/checkout/sessions") {
        return (path.includes("_renewed") ? renewedStripe : stripe).fetchImpl(url, options);
      }
      const body = new URLSearchParams(options.body);
      for (const name of ["success_url", "cancel_url"]) {
        assert.equal(body.get(name), publicSite + "/checkout/return");
        body.set(name, stripe.origin + "/checkout/return");
      }
      const requested = body.get("client_reference_id");
      if (requested === reference) return stripe.fetchImpl(url, { ...options, body });
      renewedStripe ??= stripeFixture(requested, Math.floor(clock / 1000), "_renewed");
      return renewedStripe.fetchImpl(url, { ...options, body });
    },
    now: () => clock,
  });
  services.subscriptions = await listen(t, subscriptions.server);
  t.after(() => subscriptions.close());

  const dependencies = input.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.filter(plugin => plugin.key !== "community").map(plugin =>
    install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const plugin of dependencies) {
    const record = records.find(row => row.plugin_key === plugin.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[plugin.key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[plugin.key] } } }),
    });
  }
  const installed = await applyBlueprint(input, request, env);
  assert.equal(installed.blocked, false, JSON.stringify(installed));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/collective-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const gateway = createMemberSite({ siteOrigin: publicSite, cmsOrigin: base, theme: front, memberships: services.memberships,
    community: services.community, subscriptions: services.subscriptions, subscriptionBearer: operator, referenceSecret,
    plan: plan.key, tier: plan.tier, group: "open-bench", planLabel: "Workshop member · $10 monthly in test checkout",
  });
  gateway.listen(port, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise(resolve => gateway.close(resolve)));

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
    assert.equal(result.headers.get("location"), "/member/account");
    const cookie = result.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly; SameSite=Lax/u);
    assert.ok(!cookie.includes(person.session));
    return cookie.split(";", 1)[0];
  }
  async function call(service, path, { headers = {}, bearer, body, expected = 200 } = {}) {
    const response = await fetch(services[service] + path, {
      method: body ? "POST" : "GET", body: body && (typeof body === "string" ? body : JSON.stringify(body)),
      headers: { ...headers, ...(bearer && { Authorization: "Bearer " + bearer }), ...(body && { "Content-Type": "application/json" }) },
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  async function webhook(type, object, fixture = stripe) {
    const event = fixture.signed(type, object);
    return call("subscriptions", "/webhooks/stripe", { headers: event.headers, body: event.raw });
  }

  assert.match((await browser("/membership")).body, /href="\/member\/join"[^>]*>Join Workshop member/u);
  const teaser = (await browser("/discussion/open-bench")).body;
  assert.match(teaser, /href="\/member\/account"[^>]*>Open member account/u);
  assert.ok(!teaser.includes(privateBody));
  assert.match((await browser("/member/join")).body, /href="\/member\/sign-in"/u);
  await browser("/member/account", { expected: 401 });
  await browser("/member/sign-in", { form: { session: member.session }, origin: "https://untrusted.example.test", expected: 403 });
  const memberCookie = await signIn(member);
  const outsiderCookie = await signIn(outsider);

  await call("memberships", "/v1/admin/tiers", { bearer: manager.session, body: {
    key: plan.tier, name: "Workshop member", rank: 1, active: true, expected_version: 0,
  } });
  await call("community", "/v1/admin/groups", { bearer: manager.session, body: {
    key: "open-bench", name: "Open bench", description: "Private repair discussion.", enabled: true,
    tiers: [plan.tier], expected_version: 0,
  } });
  const discussions = "/v1/groups/open-bench/threads";
  await call("community", discussions, { bearer: member.session, expected: 403 });
  assert.match((await browser("/member/account", { cookie: memberCookie })).body, /No active membership access/u);
  await browser("/member/start", { form: {}, expected: 401 });
  await browser("/member/start", { cookie: outsiderCookie, form: { subject: String(member.id), plan: plan.key }, expected: 400 });
  assert.equal(stripe.requests.length, 0);
  assert.match((await browser("/member/join", { cookie: memberCookie })).body, /name="generation" value="1"/u);
  const checkout = await browser("/member/start", { cookie: memberCookie, form: { generation: "1" }, expected: 303 });
  assert.equal(checkout.headers.get("location"), stripe.checkout.url);
  const retried = await browser("/member/start", { cookie: memberCookie, form: { generation: "1" }, expected: 303 });
  assert.equal(retried.headers.get("location"), stripe.checkout.url);
  assert.equal(stripe.requests.filter(([method, path]) => method === "POST" && path === "/v1/checkout/sessions").length, 1);
  const billing = await call("subscriptions", "/v1/admin/subscriptions/" + reference, { bearer: operator });
  assert.equal(billing.subject, member.id);
  assert.equal(billing.plan, plan.key);
  assert.match((await browser("/checkout/return")).body, /href="\/member\/account"/u);
  await browser("/member/discussion", { cookie: memberCookie, expected: 403 });

  stripe.complete();
  stripe.invoice({ paid: true, first: true });
  await webhook("checkout.session.completed", stripe.checkout);
  const profile = "/member/profile";
  await browser(profile, { expected: 401 });
  const profileForm = { name: "Bench <writer>", bio: "A <tool> reviewer", shared: "yes", version: "0" };
  await browser(profile, { cookie: memberCookie, form: profileForm, origin: "https://untrusted.example.test", expected: 403 });
  await browser(profile, { cookie: outsiderCookie, form: profileForm, expected: 403 });
  await browser(profile, { cookie: memberCookie, form: profileForm, expected: 303 });
  await browser(profile, { cookie: memberCookie, form: profileForm, expected: 409 });
  assert.match((await browser(profile, { cookie: memberCookie })).body, /value="Bench &lt;writer&gt;"/u);
  assert.doesNotMatch((await browser(profile, { cookie: outsiderCookie })).body, /Bench/u);
  const created = await browser("/member/discussion", { cookie: memberCookie, expected: 303,
    form: { title: "Repair notes", body: privateBody },
  });
  const threadPath = created.headers.get("location");
  assert.match(threadPath, /^\/member\/discussion\/[a-f0-9-]{36}$/u);
  await browser(threadPath, { cookie: outsiderCookie, form: { body: "Unauthorized reply" }, expected: 403 });
  await browser(threadPath, { cookie: memberCookie, form: { body: "A guarded <reply>" }, expected: 303 });
  assert.match((await browser("/member/account", { cookie: memberCookie })).body, /Membership access is active/u);
  assert.match((await browser("/member/discussion", { cookie: memberCookie })).body, /Repair notes/u);
  const memberDiscussion = (await browser(threadPath, { cookie: memberCookie })).body;
  assert.match(memberDiscussion, /Bench &lt;writer&gt;[\s\S]*?A &lt;tool&gt; reviewer[\s\S]*?A guarded &lt;reply&gt;/u);
  assert.ok(memberDiscussion.includes(privateBody));
  assert.ok(!(await browser(threadPath, { expected: 401 })).body.includes(privateBody));
  assert.ok(!(await browser(threadPath, { cookie: outsiderCookie, expected: 403 })).body.includes(privateBody));
  await browser("/member/cancel", { cookie: outsiderCookie, form: {}, expected: 404 });
  const cancellation = await browser("/member/cancel", { cookie: memberCookie, form: { generation: "1" }, expected: 303 });
  assert.equal(cancellation.headers.get("location"), "/member/account");
  assert.match((await browser("/member/account", { cookie: memberCookie })).body, /Cancellation is scheduled/u);
  assert.ok((await browser(threadPath, { cookie: memberCookie })).body.includes(privateBody));

  clock = (stripe.item.current_period_end + 1) * 1000;
  stripe.subscription.status = "canceled";
  await webhook("customer.subscription.deleted", stripe.subscription);
  await call("community", discussions, { bearer: member.session, expected: 403 });
  const canceledAccount = await browser("/member/account", { cookie: memberCookie });
  assert.match(canceledAccount.body, /No active membership access/u);
  assert.match(canceledAccount.body, /Start a new membership/u);
  await browser(threadPath, { cookie: memberCookie, expected: 403 });
  await browser(profile, { cookie: memberCookie, form: { name: "", bio: "", version: "1" }, expected: 303 });
  await browser("/member/start", { cookie: memberCookie, form: { generation: "1" }, expected: 409 });
  assert.match((await browser("/member/join", { cookie: memberCookie })).body, /name="generation" value="2"/u);
  const restarted = await browser("/member/start", { cookie: memberCookie, form: { generation: "2" }, expected: 303 });
  assert.equal(restarted.headers.get("location"), renewedStripe.checkout.url);
  assert.notEqual(restarted.headers.get("location"), checkout.headers.get("location"));
  const retriedRenewal = await browser("/member/start", { cookie: memberCookie, form: { generation: "2" }, expected: 303 });
  assert.equal(retriedRenewal.headers.get("location"), renewedStripe.checkout.url);
  assert.equal(renewedStripe.requests.filter(([method, path]) => method === "POST" && path === "/v1/checkout/sessions").length, 1);
  const nextEnrollment = await call("subscriptions", "/v1/admin/enrollments/" + reference, { bearer: operator });
  assert.equal(nextEnrollment.generation, 2);
  assert.notEqual(nextEnrollment.subscription_id, reference);
  assert.equal(nextEnrollment.subject, member.id);
  await browser("/member/cancel", { cookie: memberCookie, form: { generation: "1" }, expected: 409 });
  await browser("/member/cancel", { cookie: outsiderCookie, form: { generation: "2" }, expected: 404 });
  stripe.subscription.status = "active";
  stripe.invoice({ paid: true, advance: true });
  assert.equal((await webhook("customer.subscription.updated", stripe.subscription)).replay, true);
  assert.equal((await webhook("checkout.session.completed", stripe.checkout)).replay, true);
  const historical = await call("subscriptions", "/v1/admin/subscriptions/" + reference, { bearer: operator });
  assert.equal(historical.state, "canceled");
  assert.equal(historical.entitled, false);
  await browser(threadPath, { cookie: memberCookie, expected: 403 });
  renewedStripe.complete();
  renewedStripe.invoice({ paid: true, first: true });
  await webhook("checkout.session.completed", renewedStripe.checkout, renewedStripe);
  const returnedDiscussion = (await browser(threadPath, { cookie: memberCookie })).body;
  assert.ok(returnedDiscussion.includes(privateBody));
  assert.doesNotMatch(returnedDiscussion, /Bench &lt;writer&gt;/u);
  await browser(threadPath, { cookie: outsiderCookie, expected: 403 });
  await webhook("customer.subscription.deleted", stripe.subscription);
  assert.ok((await browser(threadPath, { cookie: memberCookie })).body.includes(privateBody));
  await browser("/member/cancel", { cookie: memberCookie, form: { generation: "2" }, expected: 303 });
  assert.equal(renewedStripe.subscription.cancel_at_period_end, true);
  await browser("/member/sign-out", { cookie: memberCookie, form: {}, expected: 303 });
  await browser("/member/account", { cookie: memberCookie, expected: 401 });
  const revoke = await fetch(base + "/v1/auth/session", { method: "DELETE", headers: { "X-CMS-Session": outsider.session } });
  assert.equal(revoke.status, 200);
  await revoke.body.cancel();
  await browser("/member/account", { cookie: outsiderCookie, expected: 401 });
});
