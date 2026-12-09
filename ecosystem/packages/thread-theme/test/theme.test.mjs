import assert from "node:assert/strict";
import { test } from "node:test";
import { theme } from "../app/theme.mjs";
import { kitPath } from "../kit.mjs";
import { addCartItem, validCartItem } from "../public/cart.js";
const { themeFixture } = await import(new URL("testing.mjs", kitPath));
const root=new URL("../",import.meta.url);

test("Thread publishes collections, product variants, bag and size guide",async(t)=>{
  const {url,sawCredentials}=await themeFixture(t,{theme,root,settings:{account_url:"https://checkout.example/account"}});
  for(const [route,pattern] of [
    ["/",/Layers for the long way home[\s\S]*Latest pieces/], ["/shop",/Dockside Overshirt/],
    ["/collection/everyday-layers",/Pieces in this collection[\s\S]*Dockside Overshirt/],
    ["/lookbook/field-fitting",/Field fitting[\s\S]*Pieces in this collection/],
    ["/product/dockside-overshirt?variant=ink-medium",/value="ink-medium" selected[\s\S]*Add to bag[\s\S]*Size guide/],
    ["/cart",/Your bag/],
  ]){
    const response=await fetch(url+route,{headers:{Authorization:"Bearer ignored"}});
    assert.equal(response.status,200,route);
    assert.match(await response.text(),pattern);
  }
  assert.equal(sawCredentials(),false);
  const blocked=await fetch(url+"/product/dockside-overshirt?variant=moss-medium");
  const html=await blocked.text();
  assert.match(html,/This option is unavailable/);
  assert.doesNotMatch(html,/>Add to bag</);
});

test("Cart limits and validates variants before persisting display state",()=>{
  const item={path:"/product/dockside-overshirt",title:"Dockside Overshirt",variant:"ink-small",label:"Ink · S",priceCents:9200,currency:"USD"};
  assert(validCartItem(item));
  assert(!validCartItem({...item,path:"//example.test"}));
  assert(!validCartItem({...item,priceCents:1.25}));
  let items=[];
  for(let index=0;index<30;index++) items=addCartItem(items,item);
  assert.equal(items.length,1);
  assert.equal(items[0].count,20);
});

test("Declared invalid variants cannot fall back to a standard purchase", async (t) => {
  const checkout = "https://checkout.example/direct";
  const item = (slug, meta) => ({
    content_type_key: "product", status: "published", title: slug, slug,
    meta_json: JSON.stringify({ price_cents: 9200, checkout_url: checkout, ...meta }),
  });
  const { url } = await themeFixture(t, {
    theme, root, extraEntries: [
      item("invalid-variant-list", { variants: [{ key: "pink", label: "Pink", available: "true" }] }),
      item("invalid-variant-shape", { variants: { key: "pink", label: "Pink", available: true } }),
      item("simple-purchase", {}),
      item("empty-variant-list", { variants: [] }),
    ],
  });
  for (const slug of ["invalid-variant-list", "invalid-variant-shape", "simple-purchase", "empty-variant-list"]) {
    const response = await fetch(url + "/product/" + slug);
    assert.equal(response.status, 200, slug);
    const html = await response.text();
    if (slug.startsWith("invalid-")) {
      assert.match(html, /No purchase options are available/u);
      assert.doesNotMatch(html, /data-add-item|Buy selected option|checkout\.example/u);
    } else {
      assert.match(html, /data-add-item/u);
      assert.match(html, /href="https:\/\/checkout\.example\/direct"[^>]*>Buy selected option/u);
    }
  }
});
