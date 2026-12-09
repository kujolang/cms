import assert from "node:assert/strict";
import {test} from "node:test";
import {theme} from "../app/theme.mjs";
import {kitPath} from "../kit.mjs";
const {themeFixture}=await import(new URL("testing.mjs",kitPath));
const root=new URL("../",import.meta.url);

test("Index exposes versioned guides, search, nesting, headings and code samples",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root});
  for (const [path,pattern] of [
    ["/",/Keel documentation[\s\S]*Documentation versions[\s\S]*Start reading/],
    ["/docs?version=0.9",/Getting started with 0.9/],
    ["/docs?version=1.0&q=export",/Exporting content/],
    ["/document/getting-started-v1",/On this page[\s\S]*Create a starter directory[\s\S]*<pre tabindex="0"[\s\S]*Related guides/],
    ["/versions",/Documentation versions[\s\S]*0.9/]
  ]) {
    const response=await fetch(url+path,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,path);
    assert.match(await response.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
  assert.equal((await fetch(url+"/document/missing")).status,404);
});
