import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixtureCms } from "../blueprints/fixture.mjs";

const missions = JSON.parse(await readFile(new URL("../mission.json",import.meta.url))).missions;
const plugins = missions.filter(row=>row.kind==="plugin");
const themes = missions.filter(row=>row.kind==="theme");
const secret = () => randomBytes(32).toString("hex");

async function user(site,role_key,permissions) {
  const {request}=site;
  await request("/v1/auth/roles",{payload:{role_key,name:role_key,permissions}});
  const actor=await request("/v1/users",{payload:{role_key,username:role_key,display_name:role_key,
    email:role_key+"@example.test",status:"active",password_hash:secret(),password_salt:secret()}});
  return (await request("/v1/auth/sessions",{payload:{user_id:actor.id}})).session.token;
}

test("all extension settings enforce separate roles, site sessions and immediate revocation", {timeout:150000}, async t=>{
  assert.equal(plugins.length,50);
  assert.equal(themes.length,30);
  const site=await fixtureCms(t);
  const other=await fixtureCms(t);
  const pluginAdmin=await user(site,"plugin_scope",["cms.read","admin.plugins"]);
  const themeAdmin=await user(site,"theme_scope",["cms.read","admin.settings"]);
  const unrelated=await user(other,"other_scope",["cms.read","admin.plugins","admin.settings"]);
  const paths=[];
  async function expect(path,token,status,method="GET"){
    const response=await fetch(site.base+path,{method,headers:token?{"X-CMS-Session":token}:{}});
    await response.body?.cancel();
    assert.equal(response.status,status,method+" "+path);
  }
  for (const {artifacts,kind} of [...plugins,...themes]) {
    const manifest=JSON.parse(await readFile(new URL("../"+artifacts[0],import.meta.url)));
    const installed=await site.request("/v1/"+kind+"s/install",{payload:{manifest}});
    const id=installed[kind]?.id ?? installed.id ?? installed.extension?.id;
    assert.ok(Number.isSafeInteger(id),manifest.key+" "+Object.keys(installed));
    const targets=["/v1/extensions/settings/"+kind+"/"+id];
    if(kind==="plugin") targets.push("/v1/extensions/plugins/"+manifest.key);
    for (const path of targets) {
      const authorized=kind==="plugin"?pluginAdmin:themeAdmin;
      await expect(path,authorized,200);
      await expect(path,kind==="plugin"?themeAdmin:pluginAdmin,403);
      await expect(path,unrelated,401);
      await expect(path,null,401);
      paths.push({path,authorized});
    }
  }
  for (const token of [pluginAdmin,themeAdmin]) await expect("/v1/auth/session",token,200,"DELETE");
  for (const {path,authorized} of paths) await expect(path,authorized,401);
});

test("native activity separates review from export and excludes private audit data",async t=>{
  const site=await fixtureCms(t);
  const token=await user(site,"activity_view",["activity.read"]);
  const exporter=await user(site,"activity_extract",["activity.export"]);
  const read=(suffix,session)=>fetch(site.base+"/v1/activity"+suffix,{headers:session?{"X-CMS-Session":session}:{}});
  assert.equal((await read("")).status,401);
  assert.equal((await read("?export=1",token)).status,403);
  assert.equal((await read("?export=1",exporter)).status,200);
  assert.equal((await read("?before=bad",token)).status,400);
  const response=await read("",token);
  assert.equal(response.status,200);
  const {data}=await response.json();
  assert.ok(data.records.length);
  for(const record of data.records)assert.deepEqual(Object.keys(record).sort(),["action","actor","id","status","target_id","target_type","time"]);
  const older=(await (await read("?before="+data.records[0].id,token)).json()).data;
  assert.ok(older.records.every(row=>row.id<data.records[0].id));
});

test("published slug history is opt-in, direct, and never overrides a current entry",async t=>{
  const {request,base,env}=await fixtureCms(t);
  const entry={content_type_key:"page",title:"Original page",slug:"initial",body:"Public page",status:"published"};
  const created=await request("/v1/entries",{payload:entry});
  async function save(slug,status,enabled){
    const response=await fetch(base+"/v1/entries/"+created.id+"/compose",{
      method:"PATCH",headers:{Authorization:"Bearer "+env.CMS_API_TOKEN,"Content-Type":"application/json"},
      body:JSON.stringify({entry:{slug,status,meta:{redirect_previous_slugs:enabled}},term_ids:[]})});
    assert.equal(response.status,200,await response.text());
  }
  const old=base+"/v1/entries/by-slug/page/initial";
  const alias=old+"?resolve_previous=1";
  await save("second","published",false);
  assert.equal((await fetch(alias)).status,404);
  await save("third","published",true);
  assert.equal((await fetch(old)).status,404);
  assert.equal((await (await fetch(alias)).json()).data?.slug,"third");
  await save("private","draft",true);
  assert.equal((await fetch(alias)).status,404);
  await save("final","published",true);
  assert.equal((await fetch(alias.replace("initial","private"))).status,404);
  await request("/v1/entries",{payload:{...entry,status:"draft"}});
  assert.equal((await fetch(alias)).status,404);
});

test("entry and SEO searches decode multiword phrases and projected fields once",async t=>{
  const {request,base}=await fixtureCms(t);
  const entry=await request("/v1/entries",{payload:{content_type_key:"article",title:"Blue river & hills",slug:"blue-river",body:"Details",status:"published"}});
  const params=new URLSearchParams({q:"Blue river & hills",fields:"id,slug"});
  const list=await (await fetch(base+"/v1/entries?"+params)).json();
  assert.deepEqual(list.data.items,[{id:entry.id,slug:entry.slug}]);
  const seo=await request("/v1/seo/entries?"+params);
  assert.deepEqual(seo.items.map(row=>row.id),[entry.id]);
});
