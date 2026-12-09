import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureCms, listen, repository } from "../blueprints/fixture.mjs";
import { createDeployment, validateConfig } from "./deploy.mjs";
import { qualificationTargets } from "./qualification.mjs";

const imageReference = "docker.io/library/node@sha256:aaa4b5baf1ecff3b283486bb1f90405cdda225a3e6f79660d2c559fa510a7292";
const docker = (args, timeout = 15000) => execFileSync("docker", args, { encoding: "utf8", timeout }).trim();
const shard = process.env.CMS_DEPLOYMENT_SHARD;

if (shard === undefined) test("Linux deployment builds, isolates, promotes and rolls back two pinned themes with a live CMS", {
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

async function checkPage(origin, text, stylesheet) {
  const response = await fetch(origin, { signal: AbortSignal.timeout(7000) });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes(text), text + " must be rendered from CMS");
  assert.ok(html.includes('href="' + stylesheet + '"'), "Expected the stylesheet of the selected theme");
}

async function prepareTheme(deploy, folder) {
  const receipt = join(repository, "ecosystem", "evidence", folder + ".json");
  const record = JSON.parse(await readFile(receipt, "utf8"));
  const artifact = join(repository, "ecosystem", "packages", folder, "dist", record.artifact);
  return deploy.prepare(artifact, receipt);
}

if (shard !== undefined) for (const target of qualificationTargets(shard)) {
  test(target.key + " serves its published content in isolation and rolls back to Journal", { timeout: 240000 }, async t => {
    assert.equal(process.platform, "linux");
    const image = docker(["image", "inspect", "--format", "{{.Id}}", imageReference]);
    const network = "cms-deployment-" + randomBytes(6).toString("hex");
    const site = "qualify-" + target.key;
    docker(["network", "create", "--internal", "--driver", "bridge", network]);
    t.after(() => {
      const ids = docker(["container", "ls", "-aq", "--filter", "label=org.kujolang.cms.theme-deployment=true",
        "--filter", "label=org.kujolang.cms.deployment-site=" + site, "--filter", "network=" + network]).split("\n").filter(Boolean);
      if (ids.length) docker(["container", "rm", "-f", ...ids]);
      docker(["network", "rm", network]);
    });
    const bridge = docker(["network", "inspect", "--format", "{{(index .IPAM.Config 0).Gateway}}", network]);
    const cms = await fixtureCms(t, { CMS_API_HOST: "0.0.0.0" });
    const deploy = await createDeployment(validateConfig({
      state_dir: join(cms.scratch, "deployer"), site, image, network,
      cms_url: "http://" + bridge + ":" + new URL(cms.base).port,
      site_url: "https://cms-deployment.example", port: 4310, preflight_text: target.entry.title,
    }, repository));

    const journal = await prepareTheme(deploy, "journal-theme");
    const candidate = await prepareTheme(deploy, target.folder);
    execFileSync(process.execPath, ["seed.mjs", "--apply"], {
      cwd: join(repository, "ecosystem", "packages", target.folder),
      env: { ...process.env, ...cms.env },
      timeout: 60000,
    });
    const contentPath = "/v1/entries/by-slug/" + target.entry.content_type_key + "/" + target.entry.slug;
    const saved = await cms.request(contentPath);
    assert.equal(saved.title, target.entry.title);
    assert.equal(saved.status, "published");
    if (target.entry.content_type_key !== "article") {
      await cms.request("/v1/entries", { payload: {
        content_type_key: "article", status: "published", title: saved.title,
        slug: "shared-deployment-content", body: "Retained content in the original Journal layout.",
      } });
    }
    await cms.request("/v1/entries", { payload: {
      content_type_key: "article", status: "draft", title: "Unpublished deployment fixture",
      slug: "private-deployment-content", body: "This draft must remain private through theme changes.",
    } });

    const gateway = await listen(t, deploy.gateway());
    const journalCss = "/assets/journal.css";
    await deploy.preview(journal.release.sha256);
    await deploy.promote(journal.release.sha256);
    await checkPage(gateway, saved.title, journalCss);
    await assert.rejects(deploy.promote(candidate.release.sha256), /exact preview digest/u);

    const preview = await deploy.preview(candidate.release.sha256);
    await checkPage(preview.origin, saved.title, target.stylesheet);
    await checkPage(gateway, saved.title, journalCss);
    const [runtime] = JSON.parse(docker(["container", "inspect", preview.id]));
    assert.equal(runtime.Config.User, "1000:1000");
    assert.equal(runtime.HostConfig.ReadonlyRootfs, true);
    assert.deepEqual(Object.keys(runtime.NetworkSettings.Networks), [network]);
    assert.equal(runtime.Mounts[0].RW, false);
    assert.equal(Object.keys(runtime.HostConfig.PortBindings ?? {}).length, 0);
    assert.ok(!runtime.Config.Env.some(variable => /^(CMS_API_TOKEN|CMS_ADMIN_TOKEN)=/u.test(variable)));
    await deploy.promote(candidate.release.sha256);
    await checkPage(gateway, saved.title, target.stylesheet);
    const styles = await fetch(gateway + target.stylesheet, { signal: AbortSignal.timeout(7000) });
    assert.equal(styles.status, 200);
    assert.match(styles.headers.get("content-type"), /^text\/css/u);
    await styles.body.cancel();
    const draft = await fetch(gateway + "/article/private-deployment-content", { signal: AbortSignal.timeout(7000) });
    assert.equal(draft.status, 404);
    await draft.body.cancel();

    await deploy.rollback(journal.release.sha256);
    await checkPage(gateway, saved.title, journalCss);
    const restored = await cms.request(contentPath);
    assert.equal(restored.id, saved.id);
    assert.equal(restored.title, saved.title);
    assert.equal(restored.updated_at, saved.updated_at);
    console.log(JSON.stringify({
      schema: "kujo.cms.theme-deployment-qualification/v1", key: target.key,
      archive_sha256: candidate.release.sha256, image, baseline_sha256: journal.release.sha256,
      verified: ["isolated_build", "published_preview", "pinned_promotion", "anonymous_draft_exclusion", "rollback", "unchanged_content"],
    }));
  });
}
