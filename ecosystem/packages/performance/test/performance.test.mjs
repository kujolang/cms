import assert from "node:assert/strict";
import { test } from "node:test";
import { budgets, measure } from "../src/measure.mjs";
import demo from "../examples/budgets.json" with { type: "json" };

test("only configured paths are measured, broken budgets yield local advisory evidence", async () => {
  assert.throws(() => budgets({ ...demo, routes: [{ ...demo.routes[0], path: "//external.example" }] }), /Invalid performance route/u);
  assert.throws(() => budgets({ ...demo, routes: [{ ...demo.routes[0], path: "/assets/.." }] }), /Invalid performance route/u);
  let clock = 0;
  let requests = 0;
  const profile = budgets({ ...demo, routes: [{ path: "/assets/theme.css", ttfb_ms: 10, body_ms: 20, decoded_bytes: 50 }] });
  const output = await measure({ site: "https://site.example", profile, clock: () => clock += 15,
    request: async (path, options) => {
      assert.equal(path, "https://site.example/assets/theme.css");
      assert.equal(options.redirect, "manual");
      requests++;
      return new Response("x".repeat(12000), { headers: { "Content-Type": "text/css" } });
    },
  });
  assert.equal(requests, 3);
  assert.equal(output.passed, false);
  assert.deepEqual(output.routes[0].violations, ["ttfb_ms", "body_ms", "decoded_bytes"]);
  assert.equal(output.routes[0].recommendations.length, 2);
});
