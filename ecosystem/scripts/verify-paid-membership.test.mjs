import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { applyBlueprint } from "../blueprints/installer.mjs";
import { fixtureCms, install, listen, patch, repository } from "../blueprints/fixture.mjs";
import { loadBlueprint } from "../blueprints/manifest.mjs";
import { createCommunityServer } from "../packages/community/src/server.mjs";
import { createMembershipServer } from "../packages/memberships/src/server.mjs";
import { createSubscriptionsServer } from "../packages/subscriptions/src/server.mjs";
import { stripeFixture, stripeKey, webhookSecret, plans } from "../packages/subscriptions/fixtures/stripe.mjs";
import { theme } from "../packages/collective-theme/app/theme.mjs";
import { kit } from "../packages/collective-theme/kit.mjs";

const site = "https://commons-workshop.example";
const secret = () => randomBytes(32).toString("hex");
const privateBody = "The members-only notes describe checking the loose drive belt at the bench.";

test("B03 keeps private discussions behind a verified recurring sandbox entitlement", { timeout: 60000 }, async t => {
  const { base, request, env, scratch } = await fixtureCms(t, { CMS_SITE_URL: site });
  const input = await loadBlueprint(join(repository, "ecosystem/blueprints/paid-membership-community/blueprint.json"));
  const collective = await install(env, "collective", "collective-theme", "theme");
  await patch(base, env, "/v1/themes/" + collective.extension.id, {
    status: "active", config: { package_manifest: collective.manifest, package: collective.package, storage: collective.storage,
      settings: { ...collective.manifest.defaults, ...input.value.theme.settings } },
  });
  const bridge = secret();
  const operator = secret();
  const reference = randomUUID();
  const stripe = stripeFixture(reference);
  let clock = Date.now();
  const services = {};
  services.memberships = await listen(t, createMembershipServer({
    cmsOrigin: base, statusBearer: secret(), subscriptionsBearer: bridge, subscriptionTiers: [plans[0].tier],
    databasePath: join(scratch, "entitlements.sqlite"), now: () => clock,
  }));
  services.community = await listen(t, createCommunityServer({
    cmsOrigin: base, membershipsOrigin: services.memberships, statusBearer: secret(),
    databasePath: join(scratch, "discussions.sqlite"), now: () => clock,
  }));
  const subscriptions = createSubscriptionsServer({
    siteUrl: stripe.origin, plans, stripeKey, webhookSecret, adminBearer: operator,
    membershipsOrigin: services.memberships, membershipsBearer: bridge, databasePath: join(scratch, "billing.sqlite"),
    stripeFetch: stripe.fetchImpl, now: () => clock,
  });
  services.subscriptions = await listen(t, subscriptions.server);
  t.after(() => subscriptions.close());
  const dependencies = input.value.plugins.filter(item => item.required);
  await Promise.all(dependencies.map(plugin => install(env, plugin.key, plugin.key.replaceAll("_", "-"), "plugin")));
  const records = (await request("/v1/plugins")).items;
  for (const plugin of dependencies) {
    const record = records.find(row => row.plugin_key === plugin.key);
    await patch(base, env, "/v1/plugins/" + record.id, {
      status: "active",
      ...(services[plugin.key] && { config: { ...JSON.parse(record.config_json), settings: { service_url: services[plugin.key] } } }),
    });
  }
  const result = await applyBlueprint(input, request, env);
  assert.equal(result.blocked, false, JSON.stringify(result));
  assert.deepEqual((await applyBlueprint(input, request, env)).applied, []);
  const front = await listen(t, kit.createThemeServer({
    root: new URL("../packages/collective-theme/", import.meta.url), theme, cmsOrigin: base, siteOrigin: site,
  }));
  const tier = await fetch(front + "/membership");
  assert.equal(tier.status, 200);
  assert.match(await tier.text(), /Workshop member/u);
  const teaser = await fetch(front + "/discussion/open-bench");
  assert.equal(teaser.status, 200);
  const teaserText = await teaser.text();
  assert.match(teaserText, /Continue with your membership/u);
  assert.ok(!teaserText.includes(privateBody));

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
  async function call(service, path, { headers = {}, bearer, body, expected = 200 } = {}) {
    const response = await fetch(services[service] + path, {
      method: body ? "POST" : "GET", body: body && (typeof body === "string" ? body : JSON.stringify(body)),
      headers: { ...headers, ...(bearer && { Authorization: "Bearer " + bearer }), ...(body && { "Content-Type": "application/json" }) },
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  await call("memberships", "/v1/admin/tiers", { bearer: manager.session, body: {
    key: plans[0].tier, name: "Workshop member", rank: 1, active: true, expected_version: 0,
  } });
  await call("community", "/v1/admin/groups", { bearer: manager.session, body: {
    key: "open-bench", name: "Open bench", description: "Private repair discussion.", enabled: true,
    tiers: [plans[0].tier], expected_version: 0,
  } });
  const discussions = "/v1/groups/open-bench/threads";
  await call("community", discussions, { bearer: member.session, expected: 403 });
  await call("subscriptions", "/v1/admin/checkout", { bearer: operator, body: {
    subject: member.id, plan: plans[0].key, request_id: reference,
  } });
  stripe.complete();
  stripe.invoice({ paid: true, first: true });
  async function webhook(type, object) {
    const event = stripe.signed(type, object);
    await call("subscriptions", "/webhooks/stripe", { headers: event.headers, body: event.raw });
  }
  await webhook("checkout.session.completed", stripe.checkout);
  const thread = await call("community", discussions, { bearer: member.session, expected: 201,
    body: { title: "Repair notes", body: privateBody },
  });
  assert.ok(thread.id || thread.thread?.id);
  assert.ok(JSON.stringify(await call("community", discussions, { bearer: member.session })).includes("Repair notes"));
  await call("community", discussions, { bearer: outsider.session, expected: 403 });
  clock = (stripe.item.current_period_end + 1) * 1000;
  stripe.subscription.status = "past_due";
  await webhook("invoice.payment_failed", stripe.invoice({ paid: false, advance: true }));
  await call("community", discussions, { bearer: member.session, expected: 403 });
});
