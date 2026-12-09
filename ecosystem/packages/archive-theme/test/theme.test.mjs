import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Archive presents published collections, ordered images and project notes",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for (const [path,pattern] of [
    ["/",/North Window Archive[\s\S]*Collections[\s\S]*Project notes/],
    ["/collections",/Water Marks/],
    ["/photo_collection/water-marks",/Photographs[\s\S]*Ebb[\s\S]*Driftline/],
    ["/project/dark-beach-notes",/Photographs[\s\S]*Driftline/],
    ["/photograph/ebb",/Aerial study[\s\S]*View full image[\s\S]*Photo navigation[\s\S]*Driftline/]
  ]) {
    const response=await fetch(url+path,{headers:{Cookie:"private=ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/photograph/missing")).status,404);
});
