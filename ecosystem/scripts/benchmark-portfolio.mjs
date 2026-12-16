// Local synthetic data only. No production origin or credentials accepted.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fixtureCms, install, patch } from "../blueprints/fixture.mjs";

const sampleCount = 20;
for (const size of [20, 201, 10000]) test("public relationship delivery with " + size + " lessons", async t => {
  const {base, env, scratch} = await fixtureCms(t);
  execFileSync("sqlite3", [scratch+"/cms.db", `
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${size})
    INSERT INTO entries(content_type_key,title,slug,status,excerpt,body,meta_json,author_id,published_at,created_at,updated_at)
    SELECT 'lesson','Lesson '||i,'unit-'||i,CASE WHEN i=2 THEN 'draft' ELSE 'published' END,'','Lesson',
      json_object('course_slug',CASE WHEN i<=2 THEN 'intro' ELSE 'other' END),'fixture',i,i,i FROM n;
  `]);
  const url = base + "/v1/entries?content_type=lesson&relationship=course_slug&parent_slug=intro&limit=20&sort_by=id&sort_dir=desc";
  const read = async () => {
    const start = performance.now();
    const response = await fetch(url, {signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200);
    const body = await response.text();
    const elapsed = performance.now()-start;
    const {data} = JSON.parse(body);
    assert.equal(data.total,1);
    assert.deepEqual(data.items.map(item=>item.slug),["unit-1"]);
    return {ms:elapsed,bytes:Buffer.byteLength(body)};
  };
  async function measure(state) {
    const first = await read();
    const times = [];
    for (let i=0;i<sampleCount;i++) times.push((await read()).ms);
    times.sort((a,b)=>a-b);
    const simultaneous = await Promise.all(Array.from({length:5},read));
    const round = value => Number(value.toFixed(2));
    const percentile = fraction => round(times[Math.ceil(fraction*sampleCount)-1]);
    t.diagnostic(JSON.stringify({size,state,bytes:first.bytes,first_ms:round(first.ms),p50_ms:percentile(.5),
      p95_ms:percentile(.95),five_concurrent_max_ms:round(Math.max(...simultaneous.map(result=>result.ms)))}));
  }
  await measure("baseline");
  const plugins = [];
  for (const key of ["content_blocks","page_builder","forms_builder","analytics","search"]) {
    plugins.push(await install(env,key,key.replaceAll("_","-"),"plugin"));
  }
  await measure("installed");
  for (const item of plugins) await patch(base,env,"/v1/plugins/"+item.extension.id,{status:"active"});
  await measure("active");
});
