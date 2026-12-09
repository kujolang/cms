import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Foundation renders business services, team, locations, testimonials and FAQs",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
    ["/",/Good furniture deserves another life[\s\S]*What we do[\s\S]*Our team[\s\S]*Visit our workshop/],
    ["/services",/Chair and table repair/], ["/team",/Celia Ellis/], ["/reviews",/Robin \(fictional\)/],
    ["/location/northbank-workshop",/16 Ash Lane[\s\S]*Monday–Thursday/],
    ["/faq",/<summary>Can you collect larger furniture/], ["/page/foundation-contact",/mailto:workshop@example.com/]
  ]) {
    const response=await fetch(url+path,{headers:{Cookie:"private=ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/service/missing")).status,404);
});
