import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Ledger renders domain content and limits operations to the public surface",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [pathname,pattern] of [
  [
    "/",
    "Put your records in order[\\s\\S]*For individuals[\\s\\S]*For businesses"
  ],
  [
    "/services",
    "Business records review"
  ],
  [
    "/service/business-records",
    "Advisors who offer this service[\\s\\S]*Alyssa Holt"
  ],
  [
    "/advisors",
    "Alyssa Holt"
  ],
  [
    "/resources",
    "Preparing to share records"
  ],
  [
    "/faq",
    "<summary>How does a consultation start"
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
