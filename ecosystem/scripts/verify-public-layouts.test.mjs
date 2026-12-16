import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

for (const key of ["bookings", "events", "lead-manager", "job-board", "newsletter", "payments", "subscriptions", "learning-management"]) {
  test(key + " public template allows exactly the packaged responsive style", async () => {
    const source = await readFile(new URL("../packages/" + key + "/src/server.mjs", import.meta.url), "utf8");
    const style = source.match(/<style>([^<]+)<\/style>/)?.[1].replaceAll("\\n", "\n");
    assert.ok(style);
    const hash = createHash("sha256").update(style).digest("base64");
    assert.ok(source.includes("style-src 'sha256-" + hash + "';"));
    assert.doesNotMatch(source, /unsafe-inline/);
    assert.match(source, /width=device-width/);
    assert.match(style, /overflow-wrap:anywhere/);
  });
}
