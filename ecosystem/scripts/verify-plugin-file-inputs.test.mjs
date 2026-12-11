import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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
