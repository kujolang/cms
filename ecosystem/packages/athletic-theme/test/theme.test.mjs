import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Athletic renders its CMS public routes and preserves the admin boundary",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
  [
    "/",
    "Make room to move[\\s\\S]*Find a class[\\s\\S]*Class schedule[\\s\\S]*Training programs"
  ],
  [
    "/classes",
    "Tuesday starter session[\\s\\S]*Friday circuit session"
  ],
  [
    "/class_session/tuesday-starter",
    "Session details[\\s\\S]*Sky Dawson[\\s\\S]*Studio A"
  ],
  [
    "/trainers",
    "Introductory group sessions"
  ],
  [
    "/memberships",
    "\\$35 / month"
  ]
]){
    const response=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),new RegExp(pattern,"u"));
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/page/missing")).status,404);
  assert.equal((await fetch(url+"/v1/entries")).status,404);
});
