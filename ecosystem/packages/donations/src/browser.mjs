const storageKey = "kujo.sandbox.contributions";
const form = document.querySelector("form[data-campaign]");
const receipt = document.querySelector("[data-receipt]");

function toMinorUnits(value) {
  const parts = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!parts) throw new Error("Enter a positive amount with up to two decimal places.");
  return Number(parts[1]) * 100 + Number((parts[2] ?? "").padEnd(2, "0"));
}
function history() {
  return JSON.parse(sessionStorage.getItem(storageKey) || "[]");
}
function privateRequest(campaign, amount) {
  const entry = {
    campaign, amount, id: crypto.randomUUID(),
    token: Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    date: new Date().toISOString(),
  };
  sessionStorage.setItem(storageKey, JSON.stringify([entry, ...history()].slice(0, 20)));
  return entry;
}
async function json(response) {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "The service is temporarily unavailable.");
  return body;
}
if (form) {
  const status = form.querySelector("[role=status]");
  const submit = form.querySelector("button[type=submit]");
  const frequency = form.elements.interval;
  let attempt;
  for (const button of form.querySelectorAll("[data-amount]")) {
    button.addEventListener("click", () => {
      if (!frequency?.value) form.elements.amount.value = button.dataset.amount;
    });
  }
  frequency?.addEventListener("change", () => {
    form.elements.amount.readOnly = Boolean(frequency.value);
    if (frequency.value) form.elements.amount.value = (Number(frequency.dataset.monthly) / 100).toFixed(2);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    status.textContent = "Opening test checkout…";
    try {
      const campaign = form.dataset.campaign;
      const amount = toMinorUnits(form.elements.amount.value);
      const name = form.elements.donor_name.value.trim();
      const interval = frequency?.value ?? "";
      if (!attempt || attempt.entry.amount !== amount || attempt.name !== name || attempt.interval !== interval) {
        attempt = { entry: privateRequest(campaign, amount), name, interval };
      }
      const { entry } = attempt;
      const body = await json(await fetch("/v1/campaigns/" + campaign + "/contribute", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          request_id: entry.id, receipt_secret: entry.token, amount_minor: amount, donor_name: name,
          website: form.elements.website.value, ...(interval && { interval }),
        }),
      }));
      location.assign(body.checkout_url || "/receipt");
    } catch (error) {
      status.textContent = error.message;
      submit.disabled = false;
    }
  });
}
if (receipt) {
  const status = receipt.querySelector("[role=status]");
  const details = receipt.querySelector("dl");
  const print = receipt.querySelector("[data-print]");
  const refresh = receipt.querySelector("[data-refresh]");
  const picker = receipt.querySelector("select");
  try {
    for (const entry of history()) {
      picker.add(new Option(entry.campaign + " · " + new Date(entry.date).toLocaleString(), entry.id));
    }
  } catch {}
  async function check() {
    refresh.disabled = true;
    print.hidden = true;
    details.replaceChildren();
    try {
      const entry = history().find((item) => item.id === picker.value);
      if (!entry) {
        status.textContent = "There is no private receipt in this browser tab.";
        return;
      }
      const body = await json(await fetch("/v1/contributions/" + entry.id, {
        headers: { authorization: "Bearer " + entry.token },
      }));
      const messages = {
        held: "Waiting for a verified test payment.",
        paid: "Test-mode contribution acknowledgement",
        expired: "This test checkout has expired.",
        payment_review: "The test payment arrived after the hold expired and is awaiting operator review.",
      };
      status.textContent = messages[body.status] || "Contribution status is unavailable.";
      const money = new Intl.NumberFormat("en-US", { style: "currency", currency: body.currency, currencyDisplay: "code" }).format(body.amount_minor / 100);
      const fields = [["Reference", body.contribution_id], ["Purpose", body.purpose], ["Amount", money]];
      if (body.interval === "month") {
        fields.push(["Billing terms", money + " monthly in test mode"]);
        for (const invoice of body.invoices) {
          fields.push(["Verified contribution", new Date(invoice.paid_at * 1000).toLocaleDateString() + " · " + invoice.invoice_id]);
        }
      }
      if (body.donor_name) fields.push(["Name", body.donor_name]);
      if (body.confirmed_at) fields.push(["Verified payment received", new Date(body.confirmed_at).toLocaleString()]);
      for (const [label, value] of fields) {
        const term = document.createElement("dt");
        const definition = document.createElement("dd");
        term.textContent = label;
        definition.textContent = value;
        details.append(term, definition);
      }
      print.hidden = body.status !== "paid";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      refresh.disabled = false;
    }
  }
  picker.addEventListener("change", check);
  refresh.addEventListener("click", check);
  print.addEventListener("click", () => window.print());
  void check();
}
