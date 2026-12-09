const slug = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);

export const demoArticle = { slug: "starter-article", title: "Field guide", excerpt: "A published demo article." };
export const demoProduct = { slug: "starter-product", title: "Field notebook", excerpt: "A recorded demo product.", commerce: {
  schema: "kujo.cms.commerce.product/v1", currency: "USD", kind: "physical",
  variants: [{ sku: "notebook", label: "Notebook", price_minor: 1200 }],
} };

export function createFeature({ name, profile, env, html }) {
  const commerce = profile === "commerce-theme";
  const contentType = commerce ? "product" : "article";
  const namespace = commerce ? "shop" : "articles";
  const demo = commerce ? demoProduct : demoArticle;
  async function load(path) {
    if (!env.EXTENSION_CMS_URL) return null;
    const base = new URL(env.EXTENSION_CMS_URL);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) throw new Error("Invalid CMS URL.");
    const response = await fetch(new URL(path, base), { redirect: "error", signal: AbortSignal.timeout(3000) });
    if (response.status === 404) return {};
    if (!response.ok) throw new Error("Could not read published CMS content.");
    const payload = await response.json();
    if (!payload.ok) throw new Error("Invalid CMS response.");
    return payload.data;
  }
  function article(row) {
    if (!row || !slug.test(row.slug ?? "") || typeof row.title !== "string") return null;
    if (!commerce) return row;
    let product = row.commerce;
    if (!product && typeof row.meta_json === "string") {
      try { product = JSON.parse(row.meta_json)?.commerce; } catch { return null; }
    }
    if (product?.schema !== "kujo.cms.commerce.product/v1" || !/^[A-Z]{3}$/u.test(product.currency ?? "") ||
        !Array.isArray(product.variants) || product.variants.length > 25 || product.variants.length === 0 ||
        product.variants.some(variant => !Number.isSafeInteger(variant?.price_minor) || variant.price_minor < 1 || typeof variant.label !== "string")) return null;
    return { ...row, commerce: product };
  }
  return async (req, res, url) => {
    if (req.method !== "GET") return false;
    if (url.pathname === "/" || url.pathname === "/" + namespace) {
      const result = await load("/v1/entries?limit=30&status=published&content_type=" + contentType);
      const query = (url.searchParams.get("q") ?? "").slice(0, 80).toLowerCase();
      const items = (result?.items ?? (result ? [] : [demo])).slice(0, 30).map(article).filter(Boolean)
        .filter(item => (item.title + " " + item.excerpt).toLowerCase().includes(query));
      html(res, name, '<h1>' + escape(name) + '</h1><form action="/' + namespace +
        '"><label>Search <input name="q"></label><button>Search</button></form><ul>' + items.map(item =>
          '<li><a href="/' + namespace + "/" + item.slug + '">' + escape(item.title) + "</a><p>" + escape(item.excerpt) + "</p></li>").join("") + "</ul>");
      return true;
    }
    const prefix = "/" + namespace + "/";
    if (!url.pathname.startsWith(prefix)) return false;
    const key = url.pathname.slice(prefix.length);
    if (!slug.test(key)) return false;
    const result = await load("/v1/entries/by-slug/" + contentType + "/" + key);
    const item = article(result ?? (key === demo.slug ? demo : null));
    if (!item) return false;
    const variants = item.commerce ? '<ul>' + item.commerce.variants.map(variant => {
      const formatter = new Intl.NumberFormat("en", { style: "currency", currency: item.commerce.currency });
      const amount = variant.price_minor / 10 ** formatter.resolvedOptions().maximumFractionDigits;
      return "<li>" + escape(variant.label) + " " + formatter.format(amount) + "</li>";
    }).join("") + "</ul>" : "";
    html(res, item.title, '<a href="/' + namespace + '">Back to listing</a><h1>' + escape(item.title) +
      "</h1><p>" + escape(item.body || item.excerpt) + "</p>" + variants);
    return true;
  };
}
