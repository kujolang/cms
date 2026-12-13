const schemas = {
  Article: {
    headline: ["text", true], description: ["text"], image: ["urls"], author: ["author", true],
    datePublished: ["date", true], dateModified: ["date"], mainEntityOfPage: ["url", true], inLanguage: ["language"],
  },
  Organization: {
    name: ["text", true], description: ["text"], url: ["url", true], logo: ["url"], sameAs: ["urls"],
  },
  Product: {
    name: ["text", true], description: ["text"], image: ["urls"], sku: ["text"],
    brand: ["brand"], offers: ["offer", true],
  },
  Event: {
    name: ["text", true], description: ["text"], startDate: ["date", true], endDate: ["date"],
    image: ["urls"], location: ["place", true], organizer: ["organization"], offers: ["offer"], eventStatus: ["eventStatus"],
  },
  Course: {
    name: ["text", true], description: ["text", true], provider: ["organization", true], url: ["url"], inLanguage: ["language"],
  },
  LocalBusiness: {
    name: ["text", true], url: ["url", true], telephone: ["text"], image: ["urls"],
    address: ["address", true], sameAs: ["urls"], description: ["text"], openingHoursSpecification: ["hours"],
  },
  FAQPage: { mainEntity: ["questions", true] },
  BreadcrumbList: { itemListElement: ["breadcrumbs", true] },
};
const extraTypes = {
  author: ["Person", { name: ["text", true], url: ["url"] }],
  question: ["Question", { name: ["text", true], acceptedAnswer: ["answer", true] }],
  answer: ["Answer", { text: ["text", true] }],
  businessHours: ["OpeningHoursSpecification", { dayOfWeek: ["weekdays", true], opens: ["time", true], closes: ["time", true] }],
  organization: ["Organization", { name: ["text", true], url: ["url"] }],
  brand: ["Brand", { name: ["text", true] }],
  place: ["Place", { name: ["text", true], address: ["address", true] }],
  address: ["PostalAddress", {
    streetAddress: ["text", true], addressLocality: ["text", true], addressRegion: ["text"],
    postalCode: ["text", true], addressCountry: ["country", true],
  }],
  offer: ["Offer", {
    url: ["url", true], price: ["money", true], priceCurrency: ["currency", true], availability: ["availability"],
  }],
};

function fail(path, expected) {
  throw new TypeError(`${path}: expected ${expected}`);
}
function object(value, props, path) {
  const prototype = value && typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if (prototype !== Object.prototype && prototype !== null) fail(path, "object");
  for (const key of Object.keys(value)) if (!Object.hasOwn(props, key)) fail(`${path}.${key}`, "supported property");
}

const validDate = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/u;
const availabilities = new Set(["InStock", "OutOfStock", "PreOrder", "Discontinued", "SoldOut", "LimitedAvailability"]);

function convert(kind, value, base, path) {
  if (Object.hasOwn(extraTypes, kind)) {
    const [type, props] = extraTypes[kind];
    return { "@type": type, ...fields(value, props, base, path) };
  }
  switch (kind) {
    case "questions":
      if (!Array.isArray(value) || !value.length || value.length > 20) fail(path, "1 to 20 questions");
      return Array.from(value, (item, index) => convert("question", item, base, `${path}[${index}]`));
    case "breadcrumbs":
      if (!Array.isArray(value) || !value.length || value.length > 12) fail(path, "1 to 12 breadcrumb items");
      return Array.from(value, (item, index) => {
        const at = `${path}[${index}]`;
        const row = fields(item, { name: ["text", true], item: ["url", true] }, base, at);
        if (new URL(row.item).origin !== base.origin) fail(at + ".item", "same-site breadcrumb URL");
        return { "@type": "ListItem", position: index + 1, ...row };
      });
    case "language": {
      if (typeof value !== "string" || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,3}$/iu.test(value)) fail(path, "language tag");
      try { return new Intl.Locale(value).toString(); } catch { fail(path, "language tag"); }
      break;
    }
    case "eventStatus": {
      const statuses = ["EventCancelled", "EventMovedOnline", "EventPostponed", "EventRescheduled", "EventScheduled"];
      if (!statuses.includes(value)) fail(path, "supported event status");
      return "https://schema.org/" + value;
    }
    case "hours":
      if (!Array.isArray(value) || !value.length || value.length > 14) fail(path, "1 to 14 opening hours specifications");
      return Array.from(value, (item, index) => {
        const at = `${path}[${index}]`;
        const interval = convert("businessHours", item, base, at);
        if (interval.opens === interval.closes) fail(at, "distinct opening and closing times");
        return interval;
      });
    case "weekdays": {
      const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
      if (!Array.isArray(value) || !value.length || value.length > 7 || new Set(value).size !== value.length ||
          Array.from(value).some(day => !names.includes(day))) fail(path, "distinct days of the week");
      return value.map(day => "https://schema.org/" + day);
    }
    case "time":
      if (typeof value !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)) fail(path, "24-hour time");
      return value;
    case "text":
      if (typeof value !== "string" || !value.trim() || value.length > 1000 || /[\u0000-\u001f\u007f]/u.test(value)) fail(path, kind);
      return value.trim();
    case "url": {
      if (typeof value !== "string" || value.length > 2048 || /[\s\\]/u.test(value) ||
          (!value.startsWith("https://") && !(value.startsWith("/") && !value.startsWith("//")))) fail(path, "HTTPS or site-relative URL");
      let url;
      try { url = new URL(value, base); }
      catch { fail(path, "valid HTTPS or site-relative URL"); }
      if (url.protocol !== "https:" || url.username || url.password) fail(path, "public HTTPS URL");
      return url.href;
    }
    case "urls":
      if (!Array.isArray(value) || !value.length || value.length > 8) fail(path, "1 to 8 URLs");
      return Array.from(value, (item, index) => convert("url", item, base, `${path}[${index}]`));
    case "date": {
      const parts = typeof value === "string" && validDate.exec(value);
      const day = parts && new Date(parts[1] + "T00:00:00Z");
      if (!parts || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== parts[1] ||
          !Number.isFinite(Date.parse(value))) fail(path, "ISO date or timestamp");
      return value;
    }
    case "money":
      if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/u.test(value)) fail(path, "exact decimal price string");
      return value;
    case "currency":
      if (typeof value !== "string" || !/^[A-Z]{3}$/u.test(value)) fail(path, "uppercase currency code");
      return value;
    case "country":
      if (typeof value !== "string" || !/^[A-Z]{2}$/u.test(value)) fail(path, "two-letter country code");
      return value;
    case "availability":
      if (!availabilities.has(value)) fail(path, "supported availability");
      return "https://schema.org/" + value;
  }
}

function fields(data, props, base, path) {
  object(data, props, path);
  return Object.fromEntries(Object.entries(props).flatMap(([name,[kind,required]]) => {
    if (!Object.hasOwn(data, name)) {
      if (required) fail(`${path}.${name}`, "required property");
      return [];
    }
    return [[name, convert(kind, data[name], base, `${path}.${name}`)]];
  }));
}

export function structuredData(configuration, siteOrigin) {
  object(configuration, { type: true, fields: true }, "configuration");
  const { type, fields: input } = configuration;
  if (typeof type !== "string" || !Object.hasOwn(schemas, type)) fail("type", "supported content type");
  let base;
  try { base = new URL(siteOrigin); }
  catch { fail("siteOrigin", "HTTPS origin"); }
  if (base.protocol !== "https:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) fail("siteOrigin", "HTTPS origin");
  const compiled = fields(input, schemas[type], base, "fields");
  if ((type === "Article" && compiled.dateModified && Date.parse(compiled.dateModified) < Date.parse(compiled.datePublished)) ||
      (type === "Event" && compiled.endDate && Date.parse(compiled.endDate) < Date.parse(compiled.startDate))) {
    fail("fields", "chronological dates");
  }
  return { "@context": "https://schema.org", "@type": type, ...compiled };
}

const escaped = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };

export function jsonLdScript(configuration, siteOrigin) {
  return script(structuredData(configuration, siteOrigin));
}

function script(data) {
  const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/gu, value => escaped[value]);
  return `<script type="application/ld+json">${json}</script>`;
}

export function previewEntrySchema(entry, siteOrigin) {
  let metadata;
  try {
    metadata = JSON.parse(entry?.meta_json ?? "{}");
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error();
  } catch { return { status: "invalid", error: "meta_json: expected an object" }; }
  if (!Object.hasOwn(metadata, "structured_data")) return { status: "missing" };
  try {
    return { status: "ready", public: entry.status === "published" && metadata.seo?.noindex !== true,
      data: structuredData(metadata.structured_data, siteOrigin) };
  } catch (error) { return { status: "invalid", error: error.message }; }
}

export function entryJsonLdScript(entry, siteOrigin) {
  if (entry?.status !== "published") return "";
  const result = previewEntrySchema(entry, siteOrigin);
  return result.public ? script(result.data) : "";
}
