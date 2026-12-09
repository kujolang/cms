import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Counsel renders domain content and limits operations to the public surface",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [pathname,pattern] of [
  [
    "/",
    "Counsel for work that matters[\\s\\S]*Practice areas[\\s\\S]*Meet|Counsel for work that matters[\\s\\S]*Practice areas[\\s\\S]*Attorneys"
  ],
  [
    "/practice-areas",
    "Organization support"
  ],
  [
    "/practice_area/organization-support",
    "Related attorneys[\\s\\S]*Avery Pine"
  ],
  [
    "/attorney/avery-pine",
    "Founding partner"
  ],
  [
    "/resources",
    "Preparing for a first meeting"
  ],
  [
    "/page/counsel-contact",
    "mailto:office@example.com"
  ]
]){
    const response=await fetch(url+pathname,{headers:{Cookie:"private=ignored"}});
    assert.equal(response.status,200,pathname);
    const html=await response.text();
    assert.match(html,new RegExp(pattern,"u"));
    assert.doesNotMatch(html,/<form/);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/page/missing")).status,404);
  assert.equal((await fetch(url+"/v1/entries")).status,404);
  assert.equal((await fetch(url+"/v1/entries",{method:"POST"})).status,405);
});
