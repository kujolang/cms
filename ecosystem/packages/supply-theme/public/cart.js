const storeKey=`kujo-cart:${document.querySelector(".brand").textContent.trim().slice(0,120)}`;
const key=/^[a-z0-9][a-z0-9_-]{1,63}$/u;

function valid(item) {
  return item && typeof item.product==="string" && key.test(item.product) &&
    typeof item.sku==="string" && key.test(item.sku) && typeof item.title==="string" &&
    item.title.length<=200 && typeof item.label==="string" && item.label.length<=120 &&
    Number.isInteger(item.quantity) && item.quantity>=1 && item.quantity<=100;
}
function read() {
  try {
    const payload=JSON.parse(localStorage.getItem(storeKey)||"[]");
    return Array.isArray(payload)?payload.filter(valid).slice(0,25):[];
  } catch {
    return [];
  }
}
function write() {
  try {
    localStorage.setItem(storeKey,JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}
const items=read();
const status=document.querySelector("[data-cart-status]");
const list=document.querySelector("[data-cart-list]");
const checkout=document.querySelector("[data-checkout]");

function render() {
  if (!list) return;
  list.replaceChildren();
  document.querySelector("[data-cart-empty]").hidden=Boolean(items.length);
  for (const item of items) {
    const row=document.createElement("li");
    const link=document.createElement("a");
    link.href=`/product/${encodeURIComponent(item.product)}?sku=${encodeURIComponent(item.sku)}`;
    link.textContent=`${item.title} · ${item.label} × ${item.quantity}`;
    const remove=document.createElement("button");
    remove.type="button";
    remove.textContent="Remove";
    remove.setAttribute("aria-label",`Remove ${item.title}, ${item.label}`);
    remove.addEventListener("click",()=>{
      items.splice(items.indexOf(item),1);
      const saved=write();
      render();
      status.textContent=saved?"Item removed.":"Changes apply only to this page because cart storage is unavailable.";
      (list.querySelector("button")||document.querySelector(".cart .text-link")).focus();
    });
    row.append(link,remove);
    list.append(row);
  }
  if (checkout) checkout.querySelector("button").disabled=items.length===0;
}

document.querySelector("[data-add]")?.addEventListener("click",(event)=>{
  const item={...JSON.parse(event.currentTarget.dataset.add),quantity:1};
  if (!valid(item)) return;
  const previous=items.find((value)=>value.sku===item.sku);
  if (previous && previous.product!==item.product) {
    status.textContent="This option conflicts with an item already in your cart.";
    return;
  }
  if (previous?.quantity===100 || (!previous && items.length===25)) {
    status.textContent="Your cart has reached its limit.";
    return;
  }
  if (previous) previous.quantity+=1;
  else items.push(item);
  status.textContent=write()?"Added to cart.":"Cart storage is unavailable in this browser.";
});
checkout?.addEventListener("submit",()=>{
  checkout.elements.cart.value=JSON.stringify(items.map(({product,sku,quantity})=>({product,sku,quantity})));
});
render();
