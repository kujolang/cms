import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Studio displays project galleries, work history, services, testimonial and contact routes",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
    ["/",/Notes on design, reading and making[\s\S]*Selected work[\s\S]*Testimonials/],
    ["/work",/Print Room Notes/],[ "/project/print-room-notes",/Project images[\s\S]*Edition on the worktop/],
    ["/services",/Publication design/],["/experience",/2021–present/],
    ["/testimonials",/typography system made revisions easy/],["/page/studio-contact",/mailto:tess@example.com/]
  ]){
    const r=await fetch(url+path,{headers:{Cookie:"private=ignored"}});
    assert.equal(r.status,200,path);
    assert.match(await r.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/project/missing")).status,404);
});
