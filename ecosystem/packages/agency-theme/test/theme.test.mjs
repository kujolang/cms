import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Agency serves case evidence, services, team and safe inquiries",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
    ["/",/Make public places easier to navigate[\s\S]*A clearer route through the museum[\s\S]*Selected work/],
    ["/work",/A clearer program calendar/], ["/case_study/museum-wayfinding",/Fictional Northbank Museum[\s\S]*Brief[\s\S]*Approach[\s\S]*Outcomes/],
    ["/services",/Identity systems/], ["/team",/Ari Lowe/], ["/page/agency-contact",/mailto:projects@example.com/]
  ]){
    const r=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(r.status,200,path);
    assert.match(await r.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/case_study/missing")).status,404);
});
