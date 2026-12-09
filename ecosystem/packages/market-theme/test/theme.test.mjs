import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Market renders published CMS routes and preserves private boundaries",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
  [
    "/",
    "Meet the people behind the stall"
  ],
  [
    "/vendors?q=Juniper",
    "Juniper Orchard"
  ],
  [
    "/listings?category=homewares",
    "Brickhouse ceramic cup"
  ],
  [
    "/vendor/juniper-orchard",
    "North hall[\\s\\S]*Orchard apple box"
  ],
  [
    "/product_listing/orchard-apple-box",
    "Juniper Orchard[\\s\\S]*Ask about this listing"
  ]
]){
    const response=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),new RegExp(pattern,"u"),path);
  }
  for(const [path,pattern] of [
  [
    "/vendors?q=Juniper",
    "Brickhouse Studio"
  ],
  [
    "/listings?category=homewares",
    "Orchard apple box"
  ]
]) {
    const response=await fetch(url+path);
    assert.doesNotMatch(await response.text(),new RegExp(pattern,"u"),path);
  }
  for(const path of ["/page/missing","/v1/entries","/cart"]) assert.equal((await fetch(url+path)).status,404,path);

  assert.equal(sawCredentials(),false);
});
