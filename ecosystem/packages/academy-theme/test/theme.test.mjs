import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Academy provides courses, instructor profiles and lesson navigation",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{learning_url:"https://learning.example/account"}});
  for (const [route,pattern] of [
    ["/",/Make time to learn by doing[\s\S]*Courses[\s\S]*Meet your instructors/],
    ["/courses?q=drawing+as",/Drawing as observation/],
    ["/course/drawing-as-observation",/Inez Sato[\s\S]*Course lessons[\s\S]*A line for shadow[\s\S]*Two views of the same room/],
    ["/instructor/inez-sato",/Courses[\s\S]*Drawing as observation/],
    ["/lesson/a-line-for-shadow",/Mark complete on this device[\s\S]*Lesson navigation/],
    ["/lesson/review-work",/noindex,follow[\s\S]*Continue in your learning account[\s\S]*https:\/\/learning.example\/account/]
  ]) {
    const response=await fetch(url+route,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,route);
    const html=await response.text();
    assert.match(html,pattern);
    if(route==="/lesson/review-work") assert.doesNotMatch(html,/This body contains no protected lesson material|data-complete=/);
  }
  assert.equal(sawCredentials(),false);
});

test("Academy rejects private routes and invalid account destinations",async(t)=>{
  const {url}=await themeFixture(t,{theme,root,settings:{learning_url:"javascript:alert(1)"}});
  const restricted=await fetch(url+"/lesson/review-work");
  assert.doesNotMatch(await restricted.text(),/javascript|Open learning account/);
  assert.equal((await fetch(url+"/lesson/missing")).status,404);
  assert.equal((await fetch(url+"/v1/entries")).status,404);
});
