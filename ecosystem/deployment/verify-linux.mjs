import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, listen, repository } from "../blueprints/fixture.mjs";
import { createDeployment, validateConfig } from "./deploy.mjs";

const imageReference = "docker.io/library/node@sha256:aaa4b5baf1ecff3b283486bb1f90405cdda225a3e6f79660d2c559fa510a7292";
const docker = (args, timeout = 15000) => execFileSync("docker", args, { encoding: "utf8", timeout }).trim();

test("Linux deployment builds, isolates, promotes and rolls back two pinned themes with a live CMS", {
  timeout: 240000,
}, async t => {
  assert.equal(process.platform, "linux");
  const image = docker(["image", "inspect", "--format", "{{.Id}}", imageReference]);
  const network = "cms-deployment-" + randomBytes(6).toString("hex");
  const site = "release-fixture";
  docker(["network", "create", "--internal", "--driver", "bridge", network]);
  t.after(() => {
    const ids = docker(["container", "ls", "-aq", "--filter", "label=org.kujolang.cms.theme-deployment=true",
      "--filter", "label=org.kujolang.cms.deployment-site=" + site, "--filter", "network=" + network]).split("\n").filter(Boolean);
    if (ids.length) docker(["container", "rm", "-f", ...ids]);
    docker(["network", "rm", network]);
  });
  const gatewayAddress = docker(["network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", network]);
  const cms = await fixtureCms(t, { CMS_API_HOST: "0.0.0.0" });
  const config = validateConfig({
    state_dir: join(cms.scratch, "deployer"), site, image, network,
    cms_url: "http://" + gatewayAddress + ":" + new URL(cms.base).port,
    site_url: "https://cms-deployment.example", port: 4310, preflight_text: "Fixtures verify shared content",
  }, repository);
  const fixture = await cms.request("/v1/entries", { payload: {
    content_type_key: "article", status: "published", title: "Fixtures verify shared content",
    slug: "shared-deployment-content", body: "A fictional article on both candidate homepages.",
  } });
  const deploy = await createDeployment(config);
  const journalRoot = join(repository, "ecosystem", "packages", "journal-theme", "dist");
  const dispatchRoot = join(repository, "ecosystem", "packages", "dispatch-theme", "dist");
  const prepare = async (dir, receipt) => {
    const record = JSON.parse(await readFile(receipt, "utf8"));
    await deploy.prepare(join(dir, record.artifact), receipt);
    return record.sha256;
  };
  const journal = await prepare(journalRoot, join(repository, "ecosystem", "evidence", "journal-theme.json"));
  const dispatch = await prepare(dispatchRoot, join(dispatchRoot, "release.json"));
  const siteUrl = await listen(t, deploy.gateway());
  async function page(url, text) {
    const response = await fetch(url, { signal: AbortSignal.timeout(7000) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), text);
  }
  const first = await deploy.preview(journal);
  await page(first.origin, /Fixtures verify shared content/u);
  const runtime = JSON.parse(docker(["container", "inspect", first.id]))[0];
  assert.equal(runtime.Config.User, "1000:1000");
  assert.equal(runtime.HostConfig.ReadonlyRootfs, true);
  assert.deepEqual(Object.keys(runtime.NetworkSettings.Networks), [network]);
  assert.equal(runtime.Mounts[0].RW, false);
  assert.equal(Object.keys(runtime.HostConfig.PortBindings ?? {}).length, 0);
  await deploy.promote(journal);
  await page(siteUrl, /\/assets\/journal\.css/u);
  await deploy.preview(dispatch);
  await page(siteUrl, /\/assets\/journal\.css/u);
  await deploy.promote(dispatch);
  await page(siteUrl, /\/assets\/theme\.css/u);
  await deploy.rollback(journal);
  await page(siteUrl, /\/assets\/journal\.css/u);
  const kept = await cms.request("/v1/entries/by-slug/article/shared-deployment-content");
  assert.equal(kept.id, fixture.id);
  assert.equal(kept.title, fixture.title);
});
