import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Collective renders tiers, events and public community content",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{
    join_url:"https://membership.example/join",account_url:"https://membership.example/account"
  }});
  for (const [route,pattern] of [
    ["/",/A room for the work in progress[\s\S]*Membership[\s\S]*Community events/],
    ["/membership",/Compare membership tiers[\s\S]*Monthly draft swap[\s\S]*Join Reading Circle/],
    ["/resources",/Members only/], ["/community",/Open writing room/],
    ["/discussion-board",/This month&#39;s draft swap/],
    ["/resource/ten-minute-prompt",/whose use has changed/],
    ["/resource/critique-notes",/Continue with your membership[\s\S]*https:\/\/membership.example\/account/],
  ]) {
    const response=await fetch(url+route,{headers:{Cookie:"private=ignored"}});
    assert.equal(response.status,200,route);
    const html=await response.text();
    assert.match(html,pattern);
    assert.doesNotMatch(html,/Fixture placeholder without protected material/);
  }
  assert.equal(sawCredentials(),false);
});

test("Collective omits gated teaser body and unsafe destinations",async(t)=>{
  const {url}=await themeFixture(t,{theme,root,settings:{account_url:"javascript:alert(1)"}});
  const response=await fetch(url+"/discussion/this-months-draft-swap");
  const html=await response.text();
  assert.match(html,/noindex,follow/);
  assert.doesNotMatch(html,/javascript|No protected discussion content|>Open member account</);
  assert.equal((await fetch(url+"/resource/missing")).status,404);
  assert.equal((await fetch(url+"/v1/entries")).status,404);
  assert.equal((await fetch(url+"/membership",{method:"POST"})).status,405);
});
