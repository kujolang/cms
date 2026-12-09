const key = "kujo.thread.cart.v1";
const codes = new Set(["USD","CAD","GBP","EUR"]);
const isSlug = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9_-]{1,63}$/u.test(value);

export function validCartItem(item) {
  return item && typeof item.path === "string" && /^\/product\/[a-z0-9][a-z0-9_-]{1,63}$/u.test(item.path) &&
    typeof item.title === "string" && item.title.length <= 300 && typeof item.label === "string" && item.label.length <= 96 &&
    isSlug(item.variant) && Number.isSafeInteger(item.priceCents) && item.priceCents >= 0 && item.priceCents <= 100_000_000_000 &&
    codes.has(item.currency);
}

export function addCartItem(items, selected) {
  if (!validCartItem(selected)) return items;
  const existing = items.find((item) => item.path === selected.path && item.variant === selected.variant);
  if (existing) return items.map((item) => item === existing
    ? { ...selected, count: Math.min(existing.count + 1, 20) }
    : item);
  return items.length >= 30 ? items : [...items, { ...selected, count:1 }];
}

function load() {
  try {
    const data = JSON.parse(window.localStorage.getItem(key));
    return Array.isArray(data) ? data.filter((item) => validCartItem(item) && Number.isInteger(item.count) && item.count >= 1 && item.count <= 20).slice(0,30) : [];
  } catch { return []; }
}

function save(items) {
  try { window.localStorage.setItem(key,JSON.stringify(items)); return true; } catch { return false; }
}
function money(cents,currency) {
  return new Intl.NumberFormat("en-US",{style:"currency",currency}).format(cents/100);
}
function paragraph(text) {
  const p = document.createElement("p");
  p.textContent=text;
  return p;
}
function renderCart(items) {
  const list=document.querySelector("[data-cart-list]");
  if (!list) return;
  list.replaceChildren();
  document.querySelector("[data-cart-empty]").hidden=items.length>0;
  const summary=document.querySelector("[data-cart-summary]");
  summary.textContent="";
  const totals=new Map();
  items.forEach((item,index) => {
    const row=document.createElement("li");
    const anchor=document.createElement("a");
    anchor.href=`${item.path}?variant=${encodeURIComponent(item.variant)}`;
    anchor.textContent=item.title;
    const change=document.createElement("button");
    change.type="button";
    change.textContent="Remove";
    change.setAttribute("aria-label",`Remove ${item.title}, ${item.label}`);
    change.addEventListener("click",() => {
      const remaining=items.filter((_,current)=>current !== index);
      if (save(remaining)) renderCart(remaining);
      else summary.textContent="The browser could not update your bag.";
    });
    row.append(anchor,paragraph(`${item.label} · ${item.count} × ${money(item.priceCents,item.currency)}`),change);
    list.append(row);
    totals.set(item.currency,(totals.get(item.currency) || 0) + item.priceCents*item.count);
  });
  if (totals.size) summary.textContent=`Estimated subtotal: ${[...totals].map(([currency,cents]) => money(cents,currency)).join(" + ")}`;
}

if (typeof document !== "undefined") {
  let items=load();
  renderCart(items);
  document.querySelectorAll("[data-add-item]").forEach((button) => {
    button.addEventListener("click",() => {
      const updated=addCartItem(items,JSON.parse(button.dataset.addItem));
      const status=document.querySelector("[data-cart-status]");
      if (updated === items || !save(updated)) {
        status.textContent="The item could not be added to your bag.";
        return;
      }
      items=updated;
      status.textContent="Added to your bag.";
    });
  });
}
