import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readConfig } from "../src/model.mjs";
import { createClientPortal } from "../src/server.mjs";

const data = Buffer.from("Project materials for authorized fixture accounts\n");
const file = { key: "client-outline", label: "Outline", filename: "outline.txt", bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
const projectConfig = {
  accounts: [{ id: "alpha-account", name: "Alpha", members: [11,12,13] }, { id: "beta-account", name: "Beta", members: [21] }],
  projects: [
    { id: "alpha-work", account: "alpha-account", title: "Alpha work", description: "First project", grants: [{ user_id: 11, role: "client" },{ user_id: 12, role: "staff" }], files: [file] },
    { id: "beta-work", account: "beta-account", title: "Beta work", description: "Second project", grants: [{ user_id: 21, role: "client" }], files: [] },
  ],
};
const tokens = Object.fromEntries([11,12,13,21].map((id) => [id, "local-fixture-session-"+id]));

async function listen(t) {
  const work = await mkdtemp(join(tmpdir(),"portal-fixture-"));
  const path = join(work,file.filename);
  await writeFile(path,data,{ mode: 0o600 });
  let allowed = true, remoteFailure = false;
  const remaining = new Set(Object.values(tokens));
  let forwarded = [];
  const portal = await createClientPortal({
    cmsOrigin: "https://cms.example",
    config: projectConfig, filesDirectory: work, database: join(work,"fixture.sqlite"),
    now: () => 1_800_000_000_000,
    fetcher: async (address, options) => {
      forwarded.push({address, options});
      if (remoteFailure) return new Response(null,{status:503});
      if (address.endsWith("/v1/extensions/catalog")) {
        return Response.json({ok:true,data:{plugins: allowed ? [{status:"active",manifest:{key:"client-portal"}}] : []}});
      }
      const raw = options.headers["x-cms-session"];
      const found = Object.entries(tokens).find(([,value]) => raw === value);
      if (!found || !remaining.has(raw)) return new Response(null,{status:401});
      return Response.json({ok:true,data:{authenticated:true,user:{id:Number(found[0]),status:"active",permissions:["admin.settings"]}}});
    },
  });
  portal.listen(0,"127.0.0.1");
  await once(portal,"listening");
  t.after(async () => {
    await new Promise((resolve) => portal.close(resolve));
    await rm(work,{recursive:true,force:true});
  });
  const base = "http://127.0.0.1:" + portal.address().port + "/v1/projects";
  async function get(suffix, id, method = "GET", body) {
    return fetch(base+suffix,{
      method,
      headers: { ...(id ? { Authorization: "Bearer "+tokens[id] } : {}), ...(body ? {"Content-Type":"application/json"} : {}) },
      body: Buffer.isBuffer(body) ? body : body ? JSON.stringify(body) : undefined,
    });
  }
  return { get,path,work,forwarded:()=>forwarded,clear:()=>{forwarded=[];},inactive:()=>{allowed=false;},
    unavailable:()=>{remoteFailure=true;},revoke:(id)=>remaining.delete(tokens[id]) };
}
const postId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("Account membership and an explicit project grant are both required",async(t)=>{
  const {get,forwarded,clear,revoke,inactive,unavailable}=await listen(t);
  assert.equal((await get("",null)).status,401);
  assert.deepEqual((await (await get("",11)).json()).items.map(({id})=>id),["alpha-work"]);
  assert.deepEqual((await (await get("",13)).json()).items,[]);
  assert.deepEqual((await (await get("",21)).json()).items.map(({id})=>id),["beta-work"]);
  for (const id of [13,21]) {
    for (const route of ["/alpha-work","/alpha-work/messages","/alpha-work/updates","/alpha-work/files/client-outline"]) {
      assert.equal((await get(route,id)).status,404,route);
    }
    assert.equal((await get("/alpha-work/messages",id,"POST",{request_id:postId,body:"Denied"})).status,404);
  }
  const allowed=await get("/alpha-work",11);
  assert.equal(allowed.headers.get("cache-control"),"private, no-store");
  assert.deepEqual((await allowed.json()).files,[{key:"client-outline",label:"Outline",bytes:file.bytes}]);
  clear();
  await get("",11);
  assert.equal(forwarded()[0].options.headers["x-cms-session"],undefined);
  assert.equal(forwarded()[1].options.headers["x-cms-session"],tokens[11]);
  assert.ok(forwarded().every(({options})=>options.headers.Authorization===undefined));
  assert.ok(forwarded().every(({options})=>options.redirect==="error" && options.credentials==="omit"));
  revoke(11);
  assert.equal((await get("",11)).status,401);
  inactive();
  assert.equal((await get("",12)).status,404);
  unavailable();
  assert.equal((await get("",12)).status,503);
});

test("Messages and staff updates remain private and retries are idempotent",async(t)=>{
  const {get}=await listen(t);
  const details={request_id:postId,body:"Private project communication"};
  const malformed=Buffer.from(JSON.stringify(details));
  malformed[malformed.indexOf("communication")]=0xff;
  assert.equal((await get("/alpha-work/messages",11,"POST",malformed)).status,400);
  const accepted=await get("/alpha-work/messages",11,"POST",details);
  assert.equal(accepted.status,201);
  const first=await accepted.json();
  const repeated=await get("/alpha-work/messages",11,"POST",details);
  assert.equal(repeated.status,200);
  assert.deepEqual(await repeated.json(),first);
  assert.equal((await get("/alpha-work/messages",11,"POST",{...details,body:"Different text"})).status,409);
  assert.deepEqual((await (await get("/alpha-work/messages",12)).json()).items,[first]);
  assert.deepEqual((await (await get("/beta-work/messages",21)).json()).items,[]);
  assert.equal((await get("/alpha-work/messages?before=0",11)).status,400);
  assert.equal((await get("/alpha-work/messages",11,"POST",{...details,user_id:21})).status,400);
  assert.equal((await get("/alpha-work/messages",11,"POST",{...details,body:"a".repeat(9000)})).status,413);
  const update={...details,title:"Private project update"};
  assert.equal((await get("/alpha-work/updates",11,"POST",update)).status,403);
  assert.equal((await get("/alpha-work/updates",12,"POST",update)).status,201);
  assert.equal((await (await get("/alpha-work/updates",11)).json()).items[0].role,"staff");
  assert.equal((await get("/alpha-work/updates",21)).status,404);
  const activity = await (await get("/alpha-work/activity",11)).json();
  assert.deepEqual(activity.items.map(({kind})=>kind),["update","message"]);
  assert.equal((await (await get("/alpha-work/activity?before="+activity.items[0].id,12)).json()).items[0].id,first.id);
  for (const id of [13,21]) assert.equal((await get("/alpha-work/activity",id)).status,404);
  assert.equal((await get("/alpha-work/activity",12,"POST",update)).status,405);
  const latest = activity.items[0].id;
  assert.deepEqual((await (await get("/alpha-work/activity?kind=message",11)).json()).items.map(({kind})=>kind),["message"]);
  assert.deepEqual((await (await get("/alpha-work/activity?role=staff",11)).json()).items.map(({role})=>role),["staff"]);
  const firstPage = await (await get("/alpha-work/activity?limit=1",11)).json();
  assert.equal(firstPage.items.length,1);
  assert.equal(firstPage.next_before,latest);
  const polling = await (await get("/alpha-work/activity?after=0&limit=1",12)).json();
  assert.equal(polling.items[0].id,first.id);
  assert.deepEqual(await (await get("/alpha-work/activity?after="+polling.checkpoint,12)).json(), {items:[activity.items[0]],checkpoint:latest,has_more:false});
  assert.equal((await get("/alpha-work/activity?before=1&after=0",12)).status,400);
  assert.deepEqual(await (await get("/alpha-work/activity-summary",11)).json(),{counts:{update:1,message:1},newest_id:latest});
  assert.equal((await get("/alpha-work/activity-summary",21)).status,404);
});

test("Private downloads preserve HEAD and fail closed on changed bytes, permissions and links",async(t)=>{
  const {get,path,work}=await listen(t);
  const resource="/alpha-work/files/client-outline";
  assert.equal((await get(resource,21)).status,404);
  const head=await get(resource,12,"HEAD");
  assert.equal(head.status,200);
  assert.equal(head.headers.get("content-length"),String(file.bytes));
  assert.equal(await head.text(),"");
  const allowed=await get(resource,11);
  assert.match(allowed.headers.get("content-disposition"),/^attachment; filename="outline\.txt"$/u);
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()),data);
  await chmod(path,0o644);
  assert.equal((await get(resource,11)).status,404);
  await chmod(path,0o600);
  await writeFile(path,Buffer.alloc(data.length,0x78));
  assert.equal((await get(resource,11)).status,404);
  const other=join(work,"other.txt");
  await writeFile(other,data,{mode:0o600});
  await unlink(path);
  await symlink(other,path);
  assert.equal((await get(resource,11)).status,404);
});

test("Configuration cannot grant a project to an actor outside of its account",()=>{
  const invalid=structuredClone(projectConfig);
  invalid.projects[0].grants.push({user_id:21,role:"staff"});
  assert.throws(()=>readConfig(invalid),/Invalid project grant/u);
});
