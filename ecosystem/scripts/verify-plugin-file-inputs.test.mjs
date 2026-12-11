import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const packages = fileURLToPath(new URL("../packages/", import.meta.url));
const inputs = {
  "content-blocks": ["validate"],
  "custom-fields": ["definition"],
  "media-manager": ["POST", "/v1/duplicates"],
  "redirect-manager": ["preview"],
  newsletter: ["draft"],
  memberships: ["POST", "/v1/admin/grants"],
  "discounts-coupons": ["POST", "/v1/admin/coupons"],
  bookings: ["POST", "/v1/admin/retention"],
  events: ["POST", "/v1/registrations/fixture/attendance"],
  crm: ["POST", "/v1/contacts"],
  "lead-manager": ["PATCH", "/v1/leads/fixture"],
  "learning-management": ["POST", "/v1/courses/fixture/enroll"],
  community: ["POST", "/v1/admin/groups"],
  "privacy-manager": ["POST", "/v1/consent"],
};

for (const [key, args] of Object.entries(inputs)) {
  test(`${key} CLI rejects a directory before reading it as a payload`, async t => {
    const directory = await mkdtemp(join(tmpdir(), "cms-cli-input-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const env = { ...process.env, CMS_SESSION_TOKEN: "fixture-session", NEWSLETTER_ADMIN_BEARER: "fixture-bearer",
      REDIRECT_ADMIN_BEARER: "fixture-bearer" };
    await assert.rejects(exec(process.execPath, [join(packages, key, "src/cli.mjs"), ...args, directory], { env, timeout: 5000 }), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /regular file/u);
      assert.equal(error.stdout, "");
      return true;
    });
  });
}

const configurations = {
  "affiliate-manager": "AFFILIATES_PROGRAMS",
  "agent-control-center": "AGENT_CONTROL_REGISTRY",
  automation: "AUTOMATION_RULES_PATH",
  bookings: "BOOKING_CONFIG",
  "client-portal": "PORTAL_CONFIG",
  "digital-downloads": "DOWNLOADS_MAP",
  "forms-builder": "FORMS_LEAD_PROJECTION_FILE",
  localization: "LOCALIZATION_CONFIG",
  performance: "PERFORMANCE_BUDGETS",
  "popup-builder": "POPUP_CONFIG",
  "security-center": "SECURITY_CENTER_REVIEW",
  shipping: "SHIPPING_RATES",
  donations: "DONATIONS_CAMPAIGNS_FILE",
  subscriptions: "SUBSCRIPTIONS_PLANS_FILE",
  taxes: "TAX_RATES",
};

for (const [key, name] of Object.entries(configurations)) {
  test(`${key} startup rejects non-regular, oversize, and malformed configuration`, async t => {
    const directory = await mkdtemp(join(tmpdir(), "cms-plugin-config-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const malformed = join(directory, "malformed.json");
    const oversized = join(directory, "oversized.json");
    await writeFile(malformed, Buffer.concat([Buffer.from('{"fixture":"'), Buffer.of(255), Buffer.from('"}')]));
    await writeFile(oversized, "");
    await truncate(oversized, 4 * 1024 * 1024 + 1);
    const server = join(packages, key, "src/server.mjs");
    const fixtures = [[directory, /regular configuration file|configuration must be a regular file/iu],
      [oversized, /up to 64 KiB|exceed(?:s|ed).*(?:KiB|MiB|size limit)/iu], [malformed, /encoded data was not valid|Invalid UTF-8 JSON/u]];
    for (const [file, message] of fixtures) {
      const env = { ...process.env, [name]: file, PORTAL_DATABASE: join(directory, "portal.sqlite"), TAX_PROVIDER: "manual" };
      await assert.rejects(exec(process.execPath, [server], { env, timeout: 5000 }), error => {
        assert.equal(error.code, 1);
        assert.match(error.stderr, message);
        assert.equal(error.stdout, "");
        return true;
      });
    }
  });
}
