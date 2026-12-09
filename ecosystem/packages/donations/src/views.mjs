const html = (value) => String(value).replace(/[&<>"']/g, (mark) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[mark]);
const money = (minor, currency) => new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" }).format(minor / 100);
const amount = (minor) => (minor / 100).toFixed(2);
function page(title, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${html(title)}</title><link rel="stylesheet" href="/assets/donations.css"><script type="module" src="/assets/donations.mjs"></script></head><body><header><a href="/campaigns">Sandbox Donations</a><a href="/receipt">Private receipt</a></header><main>${content}</main><footer>Test mode. No real money moves.</footer></body></html>`;
}
function progress(plan) {
  return '<p>' + html(money(plan.confirmed_minor, plan.currency)) + ' in confirmed test contributions toward ' + html(money(plan.goal_minor, plan.currency)) + '</p><progress value="' + Math.min(plan.confirmed_minor, plan.goal_minor) + '" max="' + plan.goal_minor + '" aria-label="Campaign progress"></progress>';
}
export function indexPage(plans) {
  return page("Donation campaigns", '<h1>Donation campaigns</h1><section class="campaigns" aria-label="Campaigns">' + plans.map((plan) => '<article><h2><a href="/campaigns/' + html(plan.key) + '">' + html(plan.title) + '</a></h2><p>' + html(plan.purpose) + '</p>' + progress(plan) + '</article>').join("") + "</section>");
}
export function campaignPage(plan) {
  const prepared = plan.presets_minor.map((minor) => '<button type="button" data-amount="' + amount(minor) + '">' + html(money(minor, plan.currency)) + '</button>').join("");
  const frequency = plan.monthly_minor === undefined ? "" :
    '<label>Frequency<select name="interval" data-monthly="' + plan.monthly_minor + '"><option value="">One time</option>' +
    '<option value="month">Monthly · ' + html(money(plan.monthly_minor, plan.currency)) + '</option></select></label>';
  const form = '<form data-campaign="' + html(plan.key) + '"><div class="amounts" aria-label="Suggested amounts">' + prepared + '</div>' + frequency + '<label>Amount in ' + html(plan.currency) + '<input name="amount" inputmode="decimal" maxlength="12" required></label><small>Choose between ' + html(money(plan.minimum_minor, plan.currency)) + ' and ' + html(money(plan.maximum_minor, plan.currency)) + '.</small><label>Name for your private receipt (optional)<input name="donor_name" maxlength="80" autocomplete="name"></label><div hidden><label>Leave blank<input tabindex="-1" name="website" autocomplete="off"></label></div><button type="submit">Go to test checkout</button><p role="status" aria-live="polite"></p><noscript>Enable JavaScript to open the test checkout and save your private receipt in this tab.</noscript></form>';
  return page(plan.title, '<h1>' + html(plan.title) + '</h1><p>' + html(plan.purpose) + '</p>' + progress(plan) + (plan.accepting ? form : '<p>This campaign is closed.</p>'));
}
export const receiptPage = page("Private contribution receipt", '<h1>Private contribution receipt</h1><section data-receipt><label>Contribution history in this tab<select name="history"></select></label><p role="status" aria-live="polite">Looking for your receipt in this browser tab.</p><dl></dl><button type="button" data-refresh>Check status</button><button type="button" data-print hidden>Print acknowledgement</button><noscript>Enable JavaScript to read the receipt saved in this tab.</noscript></section>');
