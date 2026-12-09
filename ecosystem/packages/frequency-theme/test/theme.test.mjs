import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Frequency serves its public publishing routes and protects CMS authority",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{}});
  for (const [path,pattern] of [
  [
    "/",
    "Listen closely[\\s\\S]*Latest episode[\\s\\S]*Shows[\\s\\S]*Hosts"
  ],
  [
    "/shows",
    "The Low Room"
  ],
  [
    "/show/the-low-room",
    "Episodes[\\s\\S]*Room tone"
  ],
  [
    "/host/mina-fox",
    "Shows[\\s\\S]*The Low Room"
  ],
  [
    "/episode/room-tone",
    "audio controls[\\s\\S]*Transcript[\\s\\S]*Before you record"
  ]
]) {
    const response=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,path);
    const body=await response.text();
    assert.match(body,new RegExp(pattern,"u"));
    assert.doesNotMatch(body,/This public preview has no restricted content/);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/page/nope")).status,404);
  assert.equal((await fetch(url+"/v1/entries")).status,404);
});
