import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
const repository=resolve(process.env.CMS_REPOSITORY || fileURLToPath(new URL("../../../../",import.meta.url)));
const {fixtureCms,listen,patch}=await import(pathToFileURL(join(repository,"ecosystem/blueprints/fixture.mjs")));
const exec = promisify(execFile);

test("P40 exact archive uses active CMS account sessions and isolates all project data", {timeout:90000}, async (t) => {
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
  const installedRoot = added.storage.install_root;
  const { createClientPortal } = await import(pathToFileURL(join(installedRoot, "src/server.mjs")));
  const { createPortalWorkspace } = await import(pathToFileURL(join(installedRoot, "src/workspace.mjs")));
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
  const identities = new Map([user,staff,outsider].map(actor => [randomBytes(24).toString("hex"), actor.token]));
  const [clientId, staffId, outsiderId] = identities.keys();
  let workspace;
  const host = await listen(t, createServer(async (req, res) => {
    if (!await workspace(req, res)) res.writeHead(404).end();
  }));
  workspace = createPortalWorkspace({ siteOrigin: host, portalOrigin: site,
    resolveSession: req => identities.get(req.headers.cookie?.match(/(?:^|; )fixture_session=([a-f0-9]{48})(?:;|$)/u)?.[1]),
  });
  function browserRequest(path, account, form, origin = host) {
    return fetch(host + path, { method: form ? "POST" : "GET", redirect: "manual",
      headers: { ...(account && { Cookie: "fixture_session=" + account }),
        ...(form && { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" }) },
      ...(form && { body: typeof form === "string" || Buffer.isBuffer(form) ? form : new URLSearchParams(form) }),
    });
  }
  assert.equal((await browserRequest("/portal", null)).status, 401);
  const listing = await browserRequest("/portal", clientId);
  assert.equal(listing.headers.get("cache-control"), "private, no-store");
  assert.match(listing.headers.get("content-security-policy"), /frame-ancestors 'none'/u);
  const page = await listing.text();
  assert.match(page, /Client Project/u);
  assert.doesNotMatch(page, /Outside Project|cms_session_/u);
  const projectPath = "/portal/projects/client-project";
  assert.equal((await browserRequest(projectPath, outsiderId)).status, 404);
  assert.equal((await browserRequest(projectPath + "/files/outline", outsiderId)).status, 404);
  assert.equal((await browserRequest(projectPath + "/updates", clientId, update)).status, 403);
  const malformed = "request_id=" + randomUUID() + "&body=";
  for (const form of [malformed + "%C3", Buffer.concat([Buffer.from(malformed), Buffer.from([0xc3])])]) {
    const response = await browserRequest(projectPath + "/messages", clientId, form);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /valid UTF-8/u);
  }
  const message = { request_id: randomUUID(), body: "<img src=x onerror=alert(1)> browser message" };
  assert.equal((await browserRequest(projectPath + "/messages", clientId, message, "https://outside.example")).status, 403);
  for (let attempt = 0; attempt < 2; attempt++) {
    const posted = await browserRequest(projectPath + "/messages", clientId, message);
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.get("location"), projectPath + "#messages");
  }
  const projectPage = await (await browserRequest(projectPath, staffId)).text();
  assert.equal(projectPage.match(/&lt;img src=x onerror=alert\(1\)&gt; browser message/gu)?.length, 1);
  assert.match(projectPage, /Post update/u);
  assert.doesNotMatch(projectPage, /�/u);
  const received = await browserRequest(projectPath + "/files/outline", clientId);
  assert.equal(received.headers.get("content-disposition"), 'attachment; filename="outline.txt"');
  assert.deepEqual(Buffer.from(await received.arrayBuffer()), contents);
  if (process.env.PORTAL_RUN_BROWSER === "1") {
    await exec("python3", [join(installedRoot, "scripts/verify-browser.py")], { timeout: 60000, env: {
      ...process.env, PORTAL_TEST_ORIGIN: host, PORTAL_TEST_CLIENT: clientId, PORTAL_TEST_STAFF: staffId,
      PORTAL_TEST_OUTSIDER: outsiderId,
    } });
  }
  await patch(base,env,"/v1/plugins/"+added.extension.id,{status:"inactive"});
  assert.equal((await get("/v1/projects/client-project/files/outline",user)).status,404);
  assert.equal((await browserRequest(projectPath, clientId)).status,404);
  assert.equal((await browserRequest(projectPath + "/files/outline", clientId)).status,404);
});
