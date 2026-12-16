import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createEditorialAssistant, editorialProvider } from "../packages/ai-editorial-assistant/src/server.mjs";

const local = process.env.KUJO_CMS_LOCAL_QWEN === "1";

test("P48 preserves authorized source citations and never writes a CMS entry", { timeout: local ? 180000 : 45000 }, async t => {
  const { base, env, request, scratch } = await fixtureCms(t);
  const evidence = "Fictional public transport observation during the evening shift.";
  let calls = 0;
  const provider = local ? await (await import("./local-editorial-provider.mjs")).localEditorial(t, scratch, () => { calls++; }) : editorialProvider({ providerOrigin: "https://provider.example", apiKey: "fixture-only",
    model: "fixture-model", fetcher: async (_, options) => {
      calls++;
      const prompt = JSON.parse(JSON.parse(options.body).messages[1].content);
      assert.equal(prompt.sources[0].body, evidence);
      return Response.json({ choices: [{ finish_reason: "stop", message: {
        content: JSON.stringify({ proposal: "Prepare a short overview of the observation.",
          citations: [{ id: prompt.sources[0].id, quote: evidence }], open_questions: [],
        }),
      } }] });
    },
  });
  const service = await listen(t, createEditorialAssistant({ cmsOrigin: base, provider }));
  const installed = await install(env, "ai_editorial_assistant", "ai-editorial-assistant", "plugin");
  const plugin = (await request("/v1/plugins")).items.find(item => item.plugin_key === "ai_editorial_assistant");
  await patch(base, env, "/v1/plugins/" + installed.extension.id, {
    status: "active", config: { ...JSON.parse(plugin.config_json), settings: { service_url: service } },
  });
  const source = await request("/v1/entries", { payload: {
    content_type_key: "article", status: "draft", slug: "proposal-fixture", title: "Fictional transport note", body: evidence,
  } });
  const author = await request("/v1/users", { payload: {
    username: "editorial-fixture", display_name: "Fixture Editor", role_key: "super_admin", status: "active", email: "fixture-editor@example.test",
    password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const token = (await request("/v1/auth/sessions", { payload: { user_id: author.id } })).session.token;
  await request("/v1/auth/roles", { payload: {
    role_key: "fixture_assistant", name: "Fixture Assistant", permissions: ["editorial.assist"],
  } });
  const other = await request("/v1/users", { payload: {
    username: "scoped-assistant", display_name: "Scoped Assistant", role_key: "fixture_assistant",
    status: "active", email: "scoped-assistant@example.test",
    password_hash: randomBytes(32).toString("hex"), password_salt: randomBytes(32).toString("hex"),
  } });
  const scopedToken = (await request("/v1/auth/sessions", { payload: { user_id: other.id } })).session.token;
  const data = { mode: "outline", sources: [source.id], brief: local ? "Prepare a concise article outline and cite the entire supplied sentence verbatim once, using its numeric source ID. Return a plain string for proposal." : "Prepare an evidence-based article outline.", allow_provider: true };
  async function call(auth, input, status, suffix = "") {
    const response = await fetch(service + "/v1/proposals" + suffix, {
      method: "POST", body: JSON.stringify(input),
      headers: { "Content-Type": "application/json", ...(auth && { Authorization: "Bearer " + auth }) },
    });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  }
  await call(null, data, 401);
  await call(token, { ...data, allow_provider: false }, 400);
  await call(scopedToken, data, 404);
  assert.equal(calls, 0);
  const reviewed = await call(token, { ...data, allow_provider: false }, 200, "/preflight");
  assert.match(reviewed.prompt_sha256, /^[a-f0-9]{64}$/);
  assert.equal(calls, 0);
  const proposal = await call(token, { ...data, expected_prompt_sha256: reviewed.prompt_sha256 }, 200);
  assert.ok(proposal.proposal.trim().length >= 10);
  assert.equal(proposal.citations[0].quote, evidence);
  assert.equal(proposal.review_required, true);
  assert.equal(calls, 1);
  const persisted = await request("/v1/entries/" + source.id);
  assert.equal(persisted.body, evidence);
  assert.equal(persisted.status, "draft");
});
