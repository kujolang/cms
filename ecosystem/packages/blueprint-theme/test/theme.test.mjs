import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Blueprint renders its CMS public routes and preserves the admin boundary",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
  [
    "/",
    "Rooms for the lives around them[\\s\\S]*Featured project"
  ],
  [
    "/collections",
    "Public interiors"
  ],
  [
    "/project_collection/public-interiors",
    "Projects in this collection[\\s\\S]*Courtyard reading room"
  ],
  [
    "/project/courtyard-reading-room",
    "320 m²[\\s\\S]*Brief[\\s\\S]*Materials[\\s\\S]*Project gallery"
  ],
  [
    "/page/blueprint-contact",
    "mailto:works@example.com"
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
