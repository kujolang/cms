import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Merchant renders published CMS routes and preserves private boundaries",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{checkout_path:"/checkout/submit",account_url:"/account"}});
  for(const [path,pattern] of [
  [
    "/",
    "Objects that carry a story[\\s\\S]*The morning table"
  ],
  [
    "/makers",
    "Nia Calder"
  ],
  [
    "/collection/morning-table",
    "Ash breakfast bowl"
  ],
  [
    "/product/ash-breakfast-bowl",
    "Materials[\\s\\S]*Ash glaze|[Mm]aterials[\\s\\S]*ash glaze"
  ],
  [
    "/artisan/nia-calder",
    "Calder Kiln Studio[\\s\\S]*Ash breakfast bowl"
  ]
]){
    const response=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),new RegExp(pattern,"u"),path);
  }

  for(const path of ["/page/missing","/v1/entries"]) assert.equal((await fetch(url+path)).status,404,path);
  const checkout=await fetch(url+"/cart");
  assert.match(await checkout.text(),/method="post" action="\/checkout\/submit"/u);
  assert.equal((await fetch(url+"/checkout/submit",{method:"POST"})).status,405);
  assert.equal(sawCredentials(),false);
});

test("A cross-origin checkout target remains unavailable",async(t)=>{
  const {url}=await themeFixture(t,{theme,root,settings:{checkout_path:"https://checkout.example/submit"}});
  const response=await fetch(url+"/cart");
  const html=await response.text();
  assert.match(html,/Checkout is unavailable/u);
  assert.doesNotMatch(html,/checkout\.example/u);
});
