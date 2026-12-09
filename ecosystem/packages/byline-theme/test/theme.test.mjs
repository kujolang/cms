import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Byline serves its public publishing routes and protects CMS authority",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{"newsletter_url":"https://newsletter.example/subscribe"}});
  for (const [path,pattern] of [
  [
    "/",
    "Iris Naylor[\\s\\S]*Author biography[\\s\\S]*Books[\\s\\S]*Appearances"
  ],
  [
    "/books",
    "A Map of Low Water"
  ],
  [
    "/page/biography",
    "fictional author"
  ],
  [
    "/book/a-map-of-low-water",
    "<h2>Excerpt[\\s\\S]*Reviews[\\s\\S]*Willow Book Review"
  ],
  [
    "/speaking",
    "A reading at the library[\\s\\S]*Fictional Northbank Library"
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
