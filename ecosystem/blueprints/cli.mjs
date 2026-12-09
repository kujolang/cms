import { loadBlueprint } from "./manifest.mjs";
import { applyBlueprint, cmsClient, planBlueprint } from "./installer.mjs";

const [command, path, ...options] = process.argv.slice(2);
try {
  if (!path || !["validate", "preview", "apply"].includes(command) ||
      (command === "apply" ? options.join(" ") !== "--publish-demo" : options.length)) {
    throw new Error("Usage: node ecosystem/blueprints/cli.mjs validate|preview BLUEPRINT.json | apply BLUEPRINT.json --publish-demo");
  }
  const input = await loadBlueprint(path);
  let result = { id: input.value.id, version: input.value.version, valid: true };
  if (command !== "validate") {
    const client = cmsClient(process.env.CMS_BASE_URL ?? "http://127.0.0.1:4200", process.env.CMS_API_TOKEN);
    result = command === "apply" ? await applyBlueprint(input, client) : (await planBlueprint(input, client)).summary;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.blocked) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
