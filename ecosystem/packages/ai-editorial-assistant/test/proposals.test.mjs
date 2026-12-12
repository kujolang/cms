import assert from "node:assert/strict";
import { test } from "node:test";
import { preflight, propose, requestPrompt } from "../src/proposals.mjs";
import { editorialProvider } from "../src/server.mjs";

const body = "The fixture documents a short local observation.";
const input = { mode: "summary", sources: [1], brief: "Summarize the fixture evidence.", allow_provider: true };
const read = async id => ({ id, title: "Fixture", body, status: "draft" });

test("requires explicit admission, retains citations and rejects unsupported quotes", async () => {
  let invoked = false;
  const provider = async () => {
    invoked = true;
    return { proposal: "A short local observation.", citations: [{ id: 1, quote: body }], open_questions: [] };
  };
  await assert.rejects(propose({ ...input, allow_provider: false }, { read, provider }), /authorize/u);
  assert.equal(invoked, false);
  const candidate = await propose(input, { read, provider });
  assert.equal(candidate.review_required, true);
  assert.equal(candidate.citations[0].quote, body);
  assert.equal(Object.hasOwn(candidate.sources[0], "body"), false);
  await assert.rejects(propose(input, { read, provider: async () => ({
    proposal: "An unsupported suggestion.", citations: [{ id: 1, quote: "Unobserved claims." }], open_questions: [],
  }) }), /unsupported citation/u);
});

test("provider adapter sends a bounded tool-free request to the configured origin", async () => {
  const provider = editorialProvider({ providerOrigin: "https://provider.example", apiKey: "fixture-only",
    model: "fixture-model", fetcher: async (url, options) => {
      assert.equal(url, "https://provider.example/v1/chat/completions");
      const request = JSON.parse(options.body);
      assert.equal(request.model, "fixture-model");
      assert.equal(Object.hasOwn(request, "tools"), false);
      return Response.json({ choices: [{ finish_reason: "stop", message: {
        content: JSON.stringify({ proposal: "A verified quotation.", citations: [{ id: 1, quote: body }], open_questions: [] }),
      } }] });
    },
  });
  assert.equal((await propose(input, { read, provider })).citations.length, 1);
});

test("rejects provider responses with invalid UTF-8", async () => {
  const response = JSON.stringify({ choices:[{finish_reason:"stop",message:{content: JSON.stringify({
    proposal:"An example suggestion.", citations:[],open_questions:["Which value?"],
  })}}] });
  const bytes = Buffer.from(response);
  bytes[bytes.indexOf("example")] = 0xff;
  const provider = editorialProvider({providerOrigin:"https://provider.example",apiKey:"fixture-only",
    model:"fixture-model",fetcher:async()=>new Response(bytes)});
  await assert.rejects(propose(input,{read,provider}),{status:422});
});

test("preflights bounded source metadata and rejects changed sources before calling the provider", async () => {
  const result = await preflight({ ...input, allow_provider:false }, read);
  assert.equal(result.provider_requested,false);
  assert.equal(result.source_bytes, Buffer.byteLength(body));
  assert.equal(Object.hasOwn(result.sources[0],"body"),false);
  const expected_source_sha256 = [result.sources[0].review_sha256];
  await assert.rejects(propose({ ...input, expected_source_sha256 }, {
    read: async id => ({ ...await read(id), title:"Updated title" }),
    provider: async () => assert.fail("changed sources must not be sent"),
  }), {status:409});
  const proposal = await propose({ ...input, expected_source_sha256 }, { read,
    provider: async () => ({ proposal: "A short local observation.", citations: [{ id: 1, quote: body }], open_questions: [] }),
  });
  assert.equal(proposal.citations.length,1);
});

test("binds the reviewed brief and published scope and truncates complete UTF-8 characters",async()=>{
  const plan=await preflight(input,read);
  await assert.rejects(propose({...input,brief:"Another fixture assignment.",expected_prompt_sha256:plan.prompt_sha256},
    {read,provider:async()=>assert.fail("a changed brief must not be sent")}),{status:409});
  await assert.rejects(preflight({...input,source_policy:"published"},read),{status:404});
  const expanded=await preflight({...input,source_policy:"published"},async id=>({ id,title:"Fixture",status:"published",body:"a"+"☀".repeat(6000) }));
  assert.equal(expanded.source_policy,"published");
  assert.equal(expanded.sources[0].truncated,true);
  assert.equal(expanded.sources[0].bytes,16000);
});

test("projects citation line spans and removes duplicate evidence without accepting blank suggestions",async()=>{
  const quote="Fictitious evidence\nSecond cited line";
  const readSource=async id=>({id,title:"Fixture",status:"draft",body:"A heading\n"+quote+"\nExtra"});
  const provider=async()=>({proposal:"Only the recorded evidence.",citations:[{id:1,quote},{id:1,quote}],open_questions:[]});
  const result=await propose(input,{read:readSource,provider});
  assert.equal(result.citations.length,1);
  assert.deepEqual([result.citations[0].first_line,result.citations[0].last_line],[2,3]);
  await assert.rejects(propose(input,{read:readSource,provider:async()=>({proposal:" ".repeat(15),citations:[],open_questions:[" " ]})}),{status:422});
});

test("an empty successful provider response is rejected as an invalid proposal", async () => {
  const provider = editorialProvider({ providerOrigin: "https://provider.example", apiKey: "fixture-token", model: "fixture-model",
    fetcher: async () => new Response(null, { status: 204 }) });
  await assert.rejects(provider({ brief: "Check a fixture draft." }), { status: 422 });
});

test("authored sparse source identities and digests fail before a provider read", () => {
  assert.throws(() => requestPrompt({ ...input, sources: Array(1) }), { status: 400 });
  assert.throws(() => requestPrompt({ ...input, expected_source_sha256: Array(1) }), { status: 400 });
});
