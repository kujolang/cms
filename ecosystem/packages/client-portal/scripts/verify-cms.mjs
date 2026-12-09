import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
const repository=resolve(process.env.CMS_REPOSITORY || fileURLToPath(new URL("../../../../",import.meta.url)));
const {fixtureCms,listen,patch}=await import(pathToFileURL(join(repository,"ecosystem/blueprints/fixture.mjs")));
import { createClientPortal } from "../src/server.mjs";

test("P40 exact archive uses active CMS account sessions and isolates all project data", {timeout:60000}, async (t) => {
  const {base,env,request,scratch}=await fixtureCms(t);
  const dist=new URL("../dist/",import.meta.url);
  const receipt=JSON.parse(await readFile(new URL("release.json",dist)));
  const bytes=await readFile(new URL(receipt.artifact,dist));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),receipt.sha256);
  const added=await request("/v1/extensions/packages/upload",{payload:{
    data_base64:bytes.toString("base64"),activate:false,expected_kind:"plugin",expected_sha256:receipt.sha256,
  }});
  assert.equal(added.extension.status,"inactive");
  assert.equal(added.package.sha256,receipt.sha256);
  async function actor(name,role_key) {
    const account=await request("/v1/users",{payload:{username:name,display_name:name,email:name+"@example.test",role_key,
      status:"active",password_hash:randomBytes(32).toString("hex"),password_salt:randomBytes(32).toString("hex")}});
    const {session}=await request("/v1/auth/sessions",{payload:{user_id:account.id}});
    return {id:account.id,token:session.token};
  }
  const user=await actor("portal-client","subscriber");
  const staff=await actor("portal-staff","subscriber");
  const outsider=await actor("portal-unassigned","super_admin");
  const privateDirectory=join(scratch,"portal-private");
  await mkdir(privateDirectory,{mode:0o700});
  const contents=Buffer.from("Fictional client portal fixture.\n");
  await writeFile(join(privateDirectory,"outline.txt"),contents,{mode:0o600});
  const config={
    accounts:[{id:"client-account",name:"Client Account",members:[user.id,staff.id]},{id:"outside-account",name:"Outside Account",members:[outsider.id]}],
    projects:[{
      id:"client-project",account:"client-account",title:"Client Project",description:"An isolated project",
      grants:[{user_id:user.id,role:"client"},{user_id:staff.id,role:"staff"}],
      files:[{key:"outline",label:"Project outline",filename:"outline.txt",bytes:contents.length,sha256:createHash("sha256").update(contents).digest("hex")}],
    },{
      id:"outside-project",account:"outside-account",title:"Outside Project",description:"A separate project",
      grants:[{user_id:outsider.id,role:"client"}],files:[],
    }],
  };
  const site=await listen(t,await createClientPortal({cmsOrigin:base,config,filesDirectory:privateDirectory,database:join(scratch,"portal.sqlite")}));
  function get(path,actor,payload) {
    return fetch(site+path,{method:payload?"POST":"GET",headers:{
      ...(actor?{Authorization:"Bearer "+actor.token}:{}),...(payload?{"Content-Type":"application/json"}:{}),
    },body:payload?JSON.stringify(payload):undefined});
  }
  assert.equal((await get("/v1/projects",user)).status,404);
  await patch(base,env,"/v1/plugins/"+added.extension.id,{status:"active"});
  assert.equal((await get("/v1/projects",null)).status,401);
  const projects=await (await get("/v1/projects",user)).json();
  assert.deepEqual(projects.items?.map(row=>row.id),["client-project"],JSON.stringify(projects));
  const update={request_id:randomUUID(),title:"Private project update",body:"A report for this project only."};
  assert.equal((await get("/v1/projects/client-project/updates",staff,update)).status,201);
  assert.equal((await get("/v1/projects/client-project/updates",user,update)).status,403);
  assert.equal((await (await get("/v1/projects/client-project/updates",user)).json()).items[0].body,update.body);
  assert.equal((await get("/v1/projects/client-project/messages",user,{request_id:randomUUID(),body:"Private message"})).status,201);
  assert.equal((await (await get("/v1/projects/client-project/messages",staff)).json()).items[0].body,"Private message");
  for (const path of ["", "/messages","/updates","/files/outline"]) {
    assert.equal((await get("/v1/projects/client-project"+path,outsider)).status,404);
  }
  const attachment=await get("/v1/projects/client-project/files/outline",user);
  assert.deepEqual(Buffer.from(await attachment.arrayBuffer()),contents);
  await patch(base,env,"/v1/plugins/"+added.extension.id,{status:"inactive"});
  assert.equal((await get("/v1/projects/client-project/files/outline",user)).status,404);
});
