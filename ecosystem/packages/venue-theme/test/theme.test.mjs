import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);
test("Venue renders its CMS public routes and preserves the admin boundary",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for(const [path,pattern] of [
  [
    "/",
    "A stage for the city[\\s\\S]*Event calendar[\\s\\S]*Performers[\\s\\S]*Speakers"
  ],
  [
    "/calendar",
    "<time datetime=\"2027-07-18T17:30:00.000Z\">[^<]*5:30[^<]*UTC[\\s\\S]*Evening in the small room[\\s\\S]*Design reading room"
  ],
  [
    "/event/evening-in-the-small-room",
    "<time datetime=\"2027-07-18T17:30:00.000Z\">[^<]*5:30[^<]*UTC[\\s\\S]*Lineup[\\s\\S]*Windrow Quartet[\\s\\S]*Lena Ives"
  ],
  [
    "/speakers",
    "Public space"
  ],
  [
    "/page/venue-information",
    "public entrances|Public entrances"
  ]
]){
    const response=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),new RegExp(pattern,"u"));
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/page/missing")).status,404);
  assert.equal((await fetch(url+"/v1/entries")).status,404);
});
