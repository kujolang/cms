import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Signal serves its public publishing routes and protects CMS authority",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{"newsletter_url":"https://newsletter.example/subscribe","member_url":"https://member.example/account"}});
  for (const [path,pattern] of [
  [
    "/",
    "Sunday Signal[\\s\\S]*Featured edition[\\s\\S]*Going the long way"
  ],
  [
    "/issues",
    "Where we keep the lists"
  ],
  [
    "/issue/going-the-long-way",
    "crossed the bridge"
  ],
  [
    "/issue/the-subscriber-notes",
    "Continue in the subscriber edition[\\s\\S]*https://member.example/account"
  ],
  [
    "/page/about-signal",
    "fictional newsletter"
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
