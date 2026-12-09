import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Practice renders domain content and limits operations to the public surface",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [pathname,pattern] of [
  [
    "/",
    "A clearer path to your visit[\\s\\S]*Plan your visit[\\s\\S]*Services"
  ],
  [
    "/providers",
    "Ren Liu"
  ],
  [
    "/provider/ren-liu",
    "Office: [\\s\\S]*Alder Grove office"
  ],
  [
    "/location/alder-grove-office",
    "Office information[\\s\\S]*12 Orchard Walk"
  ],
  [
    "/patient-resources",
    "Arriving for a visit"
  ],
  [
    "/page/practice-appointments",
    "does not collect contact details"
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
