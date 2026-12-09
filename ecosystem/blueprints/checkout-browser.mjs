const form = document.getElementById("checkout");
const output = document.getElementById("summary");
const purchase = document.getElementById("purchase");
const simple = document.querySelector("[data-checkout-mode]").dataset.checkoutMode === "simple";
for (const section of document.querySelectorAll("[data-advanced]")) {
  section.hidden = simple;
  if (simple) for (const input of section.querySelectorAll("input")) input.disabled = true;
}
let reviewed = null;
let requestId = crypto.randomUUID();

function invalidate() {
  reviewed = null;
  purchase.disabled = true;
  requestId = crypto.randomUUID();
}
form.addEventListener("input", invalidate);
function items() {
  if (simple) {
    const input = new URLSearchParams(location.search);
    const product = input.get("product");
    const sku = input.get("sku");
    if (![product, sku].every(value => /^[a-z0-9][a-z0-9_-]{1,63}$/u.test(value ?? ""))) {
      throw new Error("Choose a published product before checking out.");
    }
    return [{ product, sku, quantity: 1 }];
  }
  let bag;
  try { bag = JSON.parse(localStorage.getItem("kujo.thread.cart.v1")); } catch { bag = null; }
  if (!Array.isArray(bag) || !bag.length || bag.length > 25) throw new Error("Add up to 25 different variants to your bag.");
  return bag.map(item => ({ product: item.path?.split("/").at(-1), sku: item.variant, quantity: item.count }));
}
async function post(path, data) {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "Could not continue checkout.");
  return value;
}
function display(quote) {
  const format = value => new Intl.NumberFormat(undefined, { style: "currency", currency: quote.currency }).format(value / 100);
  return ["Items " + format(quote.subtotal_minor), "Discount " + format(quote.discount_minor),
    "Shipping " + format(quote.shipment?.amount_minor ?? 0), "Tax " + format(quote.tax_minor), "Total " + format(quote.total_minor)].join(" · ");
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  reviewed = null;
  purchase.disabled = true;
  const quoteRequestId = requestId;
  try {
    const data = new FormData(form);
    const values = simple ? undefined : { country: data.get("country").toUpperCase(), method: data.get("method"),
      ...(data.get("region") && { region: data.get("region").toUpperCase() }),
      ...(data.get("coupon") && { coupon: data.get("coupon").toUpperCase() }),
    };
    const cart = { request_id: quoteRequestId, items: items(), ...(values && { checkout: values }) };
    const quote = await post("/checkout/quote", cart);
    if (quoteRequestId !== requestId) return;
    reviewed = { ...cart, ...(simple ? { quote: quote.quote } : { checkout: { ...values, quote: quote.quote } }) };
    output.textContent = display(quote);
    purchase.disabled = false;
  } catch (error) {
    if (quoteRequestId === requestId) output.textContent = error.message;
  }
});
purchase.addEventListener("click", async () => {
  if (!reviewed) return;
  purchase.disabled = true;
  try { location.assign((await post("/checkout/order", reviewed)).checkout_url); }
  catch (error) { output.textContent = error.message; purchase.disabled = false; }
});
