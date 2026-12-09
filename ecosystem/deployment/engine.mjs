import { execFileSync } from "node:child_process";
import { isIPv4 } from "node:net";
import { themeProfile } from "./profiles.mjs";

const CONTAINER_PORT = 4310;
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const labels = { managed: "org.kujolang.cms.theme-deployment", site: "org.kujolang.cms.deployment-site" };

function command(args, timeout = 15_000) {
  try {
    return execFileSync("docker", args, { encoding: "utf-8", timeout, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    const detail = String(error.stderr || error.message).trim().slice(0, 500);
    throw new Error("Docker command failed: " + detail);
  }
}

const isolation = [
  "--pull=never", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
  "--ipc=private", "--user=1000:1000", "--cpus=1", "--memory=512m", "--memory-swap=512m",
  "--pids-limit=96", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777",
  "--log-driver=local", "--log-opt=max-size=1m", "--log-opt=max-file=2",
];

function mount(path) {
  if (/[\r\n,]/.test(path)) throw new Error("The deployment path cannot be used as a Docker bind mount.");
  return ["--mount", `type=bind,src=${path},dst=/release,readonly`];
}

export function dockerEngine(config, run = command, host = process.platform) {
  function inspect(id) {
    const data = JSON.parse(run(["container", "inspect", id]));
    const container = data[0];
    if (!container || container.Config?.Labels?.[labels.managed] !== "true" ||
        container.Config?.Labels?.[labels.site] !== config.site) {
      throw new Error("The runtime is outside this deployment's ownership boundary.");
    }
    return container;
  }

  function remove(id) {
    if (CONTAINER_ID.test(id) && !run(["container", "ls", "--all", "--quiet", "--no-trunc", "--filter", "id=" + id])) return;
    const container = inspect(id);
    run(["container", "rm", "--force", container.Id]);
  }

  return {
    check() {
      const image = JSON.parse(run(["image", "inspect", config.image]))[0];
      if (image?.Id !== config.image) throw new Error("The locally available builder image differs from its pin.");
    },

    build(source, name, profileName = "journal") {
      const profile = themeProfile(profileName);
      const steps = ["cp -R /release /tmp/build", "cd /tmp/build"];
      if (profile.install) steps.push(profile.install);
      steps.push("npm test", "npm run build");
      try {
        run([
          "run", "--name", name, "--rm", "--network=none", ...isolation, ...mount(source),
          "--label", labels.managed + "=true", "--label", labels.site + "=" + config.site,
          "--entrypoint=/bin/sh", config.image, "-ec",
          steps.join(" && "),
        ], 180_000);
      } catch (error) {
        try { remove(name); } catch { /* a successful removal or failed provisioning may leave no container */ }
        throw error;
      }
    },

    start(source, name, profileName = "journal") {
      const { runtimePrefix } = themeProfile(profileName);
      if (host !== "linux") throw new Error("Run the controller on the Linux Docker host with direct bridge access.");
      const network = JSON.parse(run(["network", "inspect", config.network]))[0];
      if (!network?.Internal || network.Driver !== "bridge" || !CONTAINER_ID.test(network.Id) ||
          network.Options?.["com.docker.network.bridge.gateway_mode_ipv4"] === "isolated") {
        throw new Error("The runtime requires a host-accessible internal Docker bridge.");
      }

      try {
        const id = run([
          "run", "--name", name, "--detach", "--restart=unless-stopped", ...isolation, ...mount(source),
          "--label", labels.managed + "=true", "--label", labels.site + "=" + config.site,
          "--network", network.Id, "--workdir=/release",
          "--env", "NODE_ENV=production", "--env", "CMS_BASE_URL=" + config.cms_url,
          "--env", runtimePrefix + "_SITE_URL=" + config.site_url,
          "--env", runtimePrefix + "_HOST=0.0.0.0", "--env", runtimePrefix + "_PORT=" + CONTAINER_PORT,
          "--entrypoint=/usr/local/bin/node", config.image, "server.mjs",
        ]);
        if (!CONTAINER_ID.test(id)) throw new Error("Docker did not return a runtime identifier.");
        return id;
      } catch (error) {
        try { remove(name); } catch { /* provisioning may have failed before container creation */ }
        throw error;
      }
    },

    origin(id) {
      if (!CONTAINER_ID.test(id)) throw new Error("Invalid runtime identifier.");
      const container = inspect(id);
      const networks = container.NetworkSettings?.Networks ?? {};
      const ipv4 = networks[config.network]?.IPAddress;
      if (container.Id !== id || container.Image !== config.image || !container.State?.Running ||
          Object.keys(networks).length !== 1 || !isIPv4(ipv4 ?? "")) {
        throw new Error("The runtime is unavailable or differs from its verified network policy.");
      }
      return `http://${ipv4}:${CONTAINER_PORT}`;
    },
    remove,
  };
}
