import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { themeFixture } from "../packages/_theme-kit/testing.mjs";
import { delivery } from "../packages/_theme-kit/cms.mjs";
import { documentLanguage, pageBlocks } from "../packages/_theme-kit/presentation.mjs";
import { theme as academy } from "../packages/academy-theme/app/theme.mjs";
import { detail } from "../packages/journal-theme/app/templates.mjs";

const root = new URL("../packages/", import.meta.url);
const entry = { id: 555, content_type_key: "page", title: "Published design", slug: "new-layout", status: "published",
  body: "Plain fallback", meta_json: JSON.stringify({blocks: {schema: "kujo.cms.blocks/v1", appearance: {palette:"forest"},
    blocks:[{type:"text",text:"Design & content"}]}}) };
test("theme renderers and style sheets match the reviewed block sources", async () => {
  for (const file of ["blocks.mjs","blocks.css"]) {
    const source = await readFile(new URL("content-blocks/src/"+file,root));
    for (const path of ["_theme-kit/",file.endsWith("css")?"journal-theme/public/":"journal-theme/app/"]) {
      assert.deepEqual(await readFile(new URL(path+file,root)),source);
    }
  }
  assert.deepEqual(await readFile(new URL("_theme-kit/presentation.mjs",root)),await readFile(new URL("journal-theme/app/presentation.mjs",root)));
  assert.equal(documentLanguage({site_language:'invalid value',text_direction:'bad'}),'lang="en" dir="ltr"');
  assert.equal(pageBlocks({blocks:{schema:"future",blocks:[{}]}}),null);
});
for (const folder of (await readdir(root)).filter(name=>name.endsWith("-theme"))) {
  test(folder+" renders styled public pages in the configured language",async t=>{
    const settings={site_language:"ar",site_title:"School"};
    let html;
    if(folder==="journal-theme") {
      html=detail({settings,menus:{header:[],footer:[]},pathname:"/page/new-layout",siteOrigin:"https://example.org"},entry,[]);
    } else {
      const dir=new URL(folder+"/",root);
      const {theme}=await import(new URL("app/theme.mjs",dir));
      const {url}=await themeFixture(t,{theme,root:dir,settings,extraEntries:[entry]});
      const page=await fetch(url+"/page/new-layout");
      assert.equal(page.status,200);
      html=await page.text();
      assert.equal((await fetch(url+"/assets/kujo-blocks.css")).status,200);
    }
    assert.match(html,/lang="ar" dir="rtl"/);
    assert.match(html,/kujo-page-palette-forest/);
    assert.match(html,/Design &amp; content/);
  });
}
test("Academy finds lessons beyond the first legacy page and requests scoped results",async t=>{
  const rows=Array.from({length:201},(_,i)=>({...entry,id:i+1,title:"Lesson "+i,slug:"unit-"+i,content_type_key:"lesson",
    meta_json:JSON.stringify({course_slug:i===200?"intro":"unrelated"})}));
  const calls=[];
  t.mock.method(globalThis,"fetch",async url=>{
    if(url.pathname.endsWith("/course/intro"))return Response.json({ok:true,data:{...entry,slug:"intro",content_type_key:"course"}});
    assert.equal(url.searchParams.get("relationship"),"course_slug");
    assert.equal(url.searchParams.get("parent_slug"),"intro");
    const offset=Number(url.searchParams.get("offset"));calls.push(offset);
    return Response.json({ok:true,data:{items:rows.slice(offset,offset+200),total:rows.length}});
  });
  const page=await academy.page({cms:delivery("https://example.org"),settings:academy.manifest.defaults,pathname:"/course/intro"});
  assert.deepEqual(calls,[0,200]);
  assert.match(page.body,/Lesson 200/);
  assert.doesNotMatch(page.body,/Lesson 199/);
});

test("a page bounds parallel CMS reads and does not dispatch expired queued work", async t => {
  const gate = Promise.withResolvers();
  let active = 0, peak = 0, calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    return Response.json({ok:true, data:{items:[], total:0}});
  });
  const controller = new AbortController();
  const cms = delivery("http://127.0.0.1", controller.signal);
  const expired = Promise.allSettled(Array.from({length:12}, () => cms.list("page")));
  assert.equal(calls, 2);
  controller.abort();
  gate.resolve();
  const results = await expired;
  assert.equal(calls, 2);
  assert.ok(results.slice(2).every(item => item.status === "rejected" && item.reason.name === "AbortError"));
  const fresh = delivery("http://127.0.0.1");
  const pages = await Promise.all(Array.from({length:12}, () => fresh.list("page")));
  assert.equal(peak, 2);
  assert.equal(pages.length, 12);
  assert.equal(calls, 14);
});
