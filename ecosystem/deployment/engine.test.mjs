import assert from "node:assert/strict";
import { test } from "node:test";
import { dockerEngine } from "./engine.mjs";

const id = "8".repeat(64);
const networkId = "9".repeat(64);
const config = {
  image: "sha256:" + "a".repeat(64),
  site: "fixture",
  network: "delivery",
  cms_url: "http://cms-delivery:4200",
  site_url: "https://www.example.test",
};
const labels = {
  "org.kujolang.cms.theme-deployment": "true",
  "org.kujolang.cms.deployment-site": config.site,
};

test("Docker preparation pins the image and constructs distinct build and runtime network policies", () => {
  const calls = [];
  const engine = dockerEngine(config, (args) => {
    calls.push(args);
    if (args[0] === "image") return JSON.stringify([{ Id: config.image }]);
    if (args[0] === "network") return JSON.stringify([{ Id: networkId, Driver: "bridge", Internal: true }]);
    if (args[0] === "container") return JSON.stringify([{
      Id: id, Image: config.image, State: { Running: true }, Config: { Labels: labels },
      NetworkSettings: { Networks: { delivery: { IPAddress: "172.28.3.10" } } },
    }]);
    return id;
  }, "linux");
  engine.check();
  engine.build("/fixtures/approved", "fixture-build");
  assert.equal(engine.start("/fixtures/approved", "fixture-preview"), id);
  assert.equal(engine.origin(id), "http://172.28.3.10:4310");

  const [, build, , runtime] = calls;
  for (const invocation of [build, runtime]) {
    for (const option of ["--read-only", "--user=1000:1000", "--pull=never", "--cap-drop=ALL", "--security-opt=no-new-privileges", config.image]) {
      assert.ok(invocation.includes(option), option);
    }
    assert.ok(invocation.includes("type=bind,src=/fixtures/approved,dst=/release,readonly"));
    assert.ok(!invocation.includes("--publish"));
    assert.ok(!invocation.some((value) => value.includes("CMS_API_TOKEN")));
  }
  assert.ok(build.includes("--network=none"));
  assert.match(build.at(-1), /npm ci --offline --ignore-scripts/);
  assert.equal(runtime[runtime.indexOf("--network") + 1], networkId);
  assert.ok(runtime.includes("CMS_BASE_URL=http://cms-delivery:4200"));
  assert.ok(runtime.includes("JOURNAL_HOST=0.0.0.0"));
  assert.ok(runtime.includes("JOURNAL_PORT=4310"));
  assert.ok(runtime.includes("JOURNAL_SITE_URL=https://www.example.test"));
});

test("theme-kit builds without a dependency install and starts with its documented environment", () => {
  const calls = [];
  const engine = dockerEngine(config, (args) => {
    calls.push(args);
    if (args[0] === "network") return JSON.stringify([{ Id: networkId, Driver: "bridge", Internal: true }]);
    return id;
  }, "linux");
  engine.build("/fixtures/editorial", "fixture-build", "theme-kit");
  assert.equal(engine.start("/fixtures/editorial", "fixture-preview", "theme-kit"), id);
  const [build, , runtime] = calls;
  assert.ok(build.includes("--network=none"));
  assert.doesNotMatch(build.at(-1), /npm ci|npm install/);
  assert.match(build.at(-1), /npm test && npm run build$/);
  for (const setting of [
    "THEME_HOST=0.0.0.0", "THEME_PORT=4310", "THEME_SITE_URL=https://www.example.test",
    "CMS_BASE_URL=http://cms-delivery:4200",
  ]) assert.ok(runtime.includes(setting), setting);
  assert.ok(!runtime.some((value) => value.startsWith("JOURNAL_")));
  assert.equal(runtime.at(-1), "server.mjs");
  assert.throws(() => engine.start("/fixtures/editorial", "fixture-preview", "unreviewed"), /Unknown reviewed theme/);
});
test("Docker runtime admission stops before starting for an unapproved network or unsupported host", () => {
  const publicBridge = (args) => {
    assert.equal(args[0], "network");
    return JSON.stringify([{ Id: networkId, Driver: "bridge", Internal: false }]);
  };
  assert.throws(() => dockerEngine(config, publicBridge, "linux").start("/fixtures/approved", "fixture"), /internal Docker bridge/);
  assert.throws(() => dockerEngine(config, publicBridge, "darwin").start("/fixtures/approved", "fixture"), /Linux Docker host/);
});

test("Docker refuses to remove a runtime belonging to a different site", () => {
  const engine = dockerEngine(config, (args) => {
    if (args[1] === "ls") return id;
    assert.equal(args[1], "inspect");
    return JSON.stringify([{ Id: id, Config: { Labels: { ...labels, "org.kujolang.cms.deployment-site": "other" } } }]);
  });
  assert.throws(() => engine.remove(id), /ownership boundary/);
});
