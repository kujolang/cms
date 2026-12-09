import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Table renders its CMS public routes and preserves the admin boundary",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
  [
    "/",
    "A place at the table[\\s\\S]*Reserve a table[\\s\\S]*Hours and location"
  ],
  [
    "/menu",
    "Starters[\\s\\S]*Roasted leek toast[\\s\\S]*\\$13\\.00"
  ],
  [
    "/visit",
    "2 Ferry Street[\\s\\S]*Tuesday–Saturday"
  ],
  [
    "/location/riverside-dining-room",
    "Opening hours[\\s\\S]*Tuesday"
  ],
  [
    "/events",
    "Late harvest supper[\\s\\S]*<time datetime=\"2027-11-14T18:30:00.000Z\">[^<]*6:30[^<]*UTC"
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
