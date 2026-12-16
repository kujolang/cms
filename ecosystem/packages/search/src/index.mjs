import { DatabaseSync } from "node:sqlite";
import { fetchJson, origin } from "./http.mjs";

const slug = /^[a-z0-9_-]{1,128}$/u;
const language = /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,3}$/iu;
const whitespace = /[\u0000-\u001f\u007f]/u;
const PAGE_SIZE = 100;
const MAX_RANKED = 25;
const VERIFY_CONCURRENCY = 5;
const defaultWeights = [5, 2, 1, 2];
const fields = new Set(["q", "type", "lang", "taxonomy", "term", "limit"]);

export class InvalidSearch extends Error {}

function safeText(value, limit) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, limit);
}

function normalizeTerm(value) {
  return value.trim().normalize("NFKC").toLowerCase();
}

export function searchInput(params) {
  for (const key of params.keys()) {
    if (!fields.has(key) || params.getAll(key).length > 1) throw new InvalidSearch("Use each documented search parameter at most once.");
  }
  const raw = params.get("q")?.trim() ?? "";
  const words = raw.normalize("NFKC").match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  if (raw.length > 200 || whitespace.test(raw) || !words.length || words.length > 12) {
    throw new InvalidSearch("Enter a search with 1 to 12 words and at most 200 characters.");
  }
  const type = params.get("type") ?? "";
  const lang = params.get("lang")?.toLowerCase() ?? "";
  const taxonomy = params.get("taxonomy") ?? "";
  const term = params.get("term")?.trim() ?? "";
  const rawLimit = params.get("limit") ?? "10";
  if ((type && !slug.test(type)) || (lang && !language.test(lang)) || Boolean(taxonomy) !== Boolean(term) ||
      (taxonomy && !slug.test(taxonomy)) || term.length > 128 || whitespace.test(term) ||
      !/^(?:[1-9]|1[0-9]|20)$/u.test(rawLimit)) {
    throw new InvalidSearch("Invalid filter or limit.");
  }
  return { expression: [...new Set(words)].map((word) => '"' + word + '"').join(" AND "),
    type, lang, taxonomy, term: normalizeTerm(term), limit: Number(rawLimit) };
}

export function previewInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.synthetic !== true) {
    throw new InvalidSearch("Supply a JSON search marked synthetic.");
  }
  const { synthetic, expected_top_id, within, required_ids, blocked_ids, min_results, max_results, require_complete, ...query } = body;
  const id = /^[a-z0-9_-]{1,128}:[a-z0-9_-]{1,128}$/u;
  const validIds = values => values === undefined || (Array.isArray(values) && values.length > 0 && values.length <= 10 &&
    Array.from(values).every(value => typeof value === "string" && id.test(value)) && new Set(values).size === values.length);
  if (!validIds(required_ids) || !validIds(blocked_ids) || required_ids?.some(value => blocked_ids?.includes(value)) ||
      (require_complete !== undefined && typeof require_complete !== "boolean")) {
    throw new InvalidSearch("Supply disjoint, unique preview ID lists and a boolean completeness setting.");
  }
  if (expected_top_id !== undefined && expected_top_id !== null &&
      (typeof expected_top_id !== "string" || !/^[a-z0-9_-]{1,128}:[a-z0-9_-]{1,128}$/u.test(expected_top_id))) {
    throw new InvalidSearch("Expected top ID must be a type:slug identifier or null.");
  }
  const params = new URLSearchParams();
  for (const [field, value] of Object.entries(query)) {
    const valid = field === "limit" ? Number.isInteger(value) && value >= 1 && value <= 10 : typeof value === "string";
    if (!valid) throw new InvalidSearch("Use text search fields and a preview limit of 1 to 10.");
    params.set(field, value);
  }
  const input = searchInput(params);
  if (within !== undefined && (typeof expected_top_id !== "string" || !Number.isInteger(within) ||
      within < 1 || within > input.limit)) throw new InvalidSearch("Use within from 1 to the preview limit with an expected ID.");
  const validCount = value => value === undefined || (Number.isInteger(value) && value >= 0 && value <= input.limit);
  if (!validCount(min_results) || !validCount(max_results) ||
      (max_results !== undefined && min_results !== undefined && max_results < min_results) ||
      (required_ids?.length ?? 0) > (max_results ?? input.limit)) throw new InvalidSearch("Preview result bounds conflict with the requested limit or ID list.");
  return { input, expectedTopId: expected_top_id, within,
    constraints: { required_ids, blocked_ids, min_results, max_results, require_complete } };
}

export function previewChecks(result, { required_ids, blocked_ids, min_results, max_results, require_complete }) {
  const ids = new Set(result.results.map(item => item.id));
  return {
    ...(required_ids && { required_present: required_ids.every(id => ids.has(id)) }),
    ...(blocked_ids && { blocked_absent: blocked_ids.every(id => !ids.has(id)) }),
    ...(min_results !== undefined && { minimum_met: ids.size >= min_results }),
    ...(max_results !== undefined && { maximum_met: ids.size <= max_results }),
    ...(require_complete && { complete: !result.truncated }),
  };
}

function project(record, siteOrigin) {
  if (record?.searchable !== true) return null;
  if (typeof record.type !== "string" || !slug.test(record.type) || typeof record.slug !== "string" ||
      !slug.test(record.slug) || record.id !== record.type + ":" + record.slug ||
      !Number.isSafeInteger(record.entry_id) || record.entry_id <= 0) {
    throw new Error("Invalid CMS site-index record.");
  }
  const expectedUrl = siteOrigin + "/" + record.type + "/" + record.slug;
  if (record.url !== expectedUrl) throw new Error("CMS site-index URL does not match the configured public origin.");
  const taxonomyEntries = Object.entries(record.taxonomies ?? {}).sort(([left], [right]) => left.localeCompare(right));
  if (taxonomyEntries.length > 50) throw new Error("CMS record exceeds the supported taxonomy count.");
  const terms = [];
  for (const [key, labels] of taxonomyEntries) {
    if (!slug.test(key) || !Array.isArray(labels) || labels.length > 100) throw new Error("Invalid CMS taxonomy projection.");
    const normalized = [...new Set(labels.map((label) => normalizeTerm(safeText(label, 128))).filter(Boolean))].sort();
    for (const label of normalized) terms.push([key, label]);
  }
  return {
    id: record.id,
    entryId: record.entry_id,
    type: record.type,
    url: expectedUrl,
    title: safeText(record.title, 160),
    description: safeText(record.description, 320),
    summary: safeText(record.summary, 2048),
    language: typeof record.language === "string" && language.test(record.language) ? record.language.toLowerCase() : "und",
    terms,
  };
}

export function openIndex({ cmsOrigin, siteOrigin = cmsOrigin, weights = defaultWeights, maxDocuments = 2_000 }) {
  const cms = origin(cmsOrigin);
  const site = origin(siteOrigin);
  if (!Array.isArray(weights) || weights.length !== 4 ||
      Array.from(weights).some(weight => !Number.isFinite(weight) || weight < 0.1 || weight > 20)) {
    throw new Error("Configure four search weights between 0.1 and 20.");
  }
  if (!Number.isInteger(maxDocuments) || maxDocuments < 1 || maxDocuments > 2_000) {
    throw new Error("SEARCH_MAX_DOCUMENTS must be 1 to 2,000.");
  }
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE VIRTUAL TABLE documents USING fts5(title, description, summary, term_text,
      id UNINDEXED, type UNINDEXED, language UNINDEXED, projection UNINDEXED, tokenize="unicode61 remove_diacritics 2 categories 'L* N* Co M*'");
    CREATE TABLE terms (id TEXT, taxonomy TEXT, label TEXT, PRIMARY KEY (id, taxonomy, label)) WITHOUT ROWID;
  `);
  const put = database.prepare("INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const putTerm = database.prepare("INSERT INTO terms VALUES (?, ?, ?)");
  const search = database.prepare(`
    SELECT id, projection FROM documents
    WHERE documents MATCH ? AND (? = '' OR type = ?) AND (? = '' OR language = ?)
      AND (? = '' OR EXISTS (SELECT 1 FROM terms
        WHERE terms.id = documents.id AND taxonomy = ? AND label = ?))
    ORDER BY bm25(documents, ?, ?, ?, ?), id
    LIMIT ?
  `);
  let state = { ready: false, indexed: 0, truncated: false, last_refresh: null, degraded: false };
  let inFlight;
  let batchEnabled = false;

  async function collect() {
    const records = new Map();
    const seen = new Set();
    let batch = true;
    const signal = AbortSignal.timeout(9_000);
    let offset = 0;
    let truncated = false;
    while (offset < maxDocuments) {
      const limit = Math.min(PAGE_SIZE, maxDocuments - offset);
      const { data } = await fetchJson(cms + "/.well-known/kujo-site-index.json?" + new URLSearchParams({ limit, offset }),
        { maxBytes: 4 * 1024 * 1024, signal });
      if (data?.schema !== "kujo-cms-site-index/v1" || !Array.isArray(data.items) || data.items.length > limit ||
          typeof data.pagination?.has_more !== "boolean" || data.pagination.offset !== offset) {
        throw new Error("Invalid CMS site-index response.");
      }
      batch &&= data.record_batch_limit === VERIFY_CONCURRENCY;
      for (const raw of data.items) {
        if (typeof raw?.id !== "string" || seen.has(raw.id)) throw new Error("The CMS site index changed while paging.");
        seen.add(raw.id);
        const record = project(raw, site);
        if (record) records.set(record.id, record);
      }
      truncated ||= data.truncated === true;
      if (!data.pagination.has_more) return { records, truncated, batch };
      const next = data.pagination.next_offset;
      if (next !== offset + data.items.length || next <= offset) throw new Error("Invalid CMS site-index pagination.");
      offset = next;
    }
    return { records, truncated: true, batch };
  }

  async function rebuild() {
    try {
      const { records, truncated, batch } = await collect();
      database.exec("BEGIN");
      try {
        database.exec("DELETE FROM documents; DELETE FROM terms;");
        for (const row of records.values()) {
          const termText = row.terms.map(([, term]) => term).join(" ");
          put.run(row.title.normalize("NFKC"), row.description.normalize("NFKC"), row.summary.normalize("NFKC"),
            termText, row.id, row.type, row.language, JSON.stringify(row));
          for (const [key, term] of row.terms) putTerm.run(row.id, key, term);
        }
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
      batchEnabled = batch;
      state = { ready: true, indexed: records.size, truncated, last_refresh: new Date().toISOString(), degraded: false };
      return state;
    } catch (error) {
      state = { ...state, degraded: true };
      throw error;
    }
  }

  return {
    refresh() {
      inFlight ??= rebuild().finally(() => { inFlight = undefined; });
      return inFlight;
    },
    status() { return { ...state }; },
    degrade() { state = { ...state, degraded: true }; },
    async active(signal) {
      const { data } = await fetchJson(cms + "/v1/extensions/catalog", { maxBytes: 4 * 1024 * 1024, signal });
      if (!Array.isArray(data?.data?.plugins)) throw new Error("CMS extension state is unavailable.");
      return data.data.plugins.some((entry) => entry.status === "active" && entry.manifest?.key === "search" &&
        /^1\./u.test(entry.manifest.version));
    },
    async query(input, signal) {
      const { expression, type, lang, taxonomy, term, limit } = input;
      const results = [];
      const snapshot = search.all(expression, type, type, lang, lang, taxonomy, taxonomy, term, ...weights, MAX_RANKED);
      let sawStale = false;
      for (let offset = 0; offset < snapshot.length && results.length < limit;) {
        const width = sawStale ? VERIFY_CONCURRENCY : Math.min(VERIFY_CONCURRENCY, limit - results.length);
        const candidates = snapshot.slice(offset, offset + width);
        let checked;
        if (batchEnabled && candidates.length > 1) {
          const ids = candidates.map(candidate => candidate.id);
          const { status, data } = await fetchJson(cms + "/v1/webmcp/record?" + new URLSearchParams({ ids: ids.join(",") }),
            { maxBytes: candidates.length * 128 * 1024, signal });
          const items = data?.data?.items;
          if (status !== 200 || data?.ok !== true || !Array.isArray(items) || items.length > ids.length) {
            throw new Error("CMS search eligibility cannot be verified.");
          }
          checked = new Map();
          for (const item of items) {
            if (!ids.includes(item?.id) || checked.has(item.id)) throw new Error("Invalid CMS candidate response.");
            checked.set(item.id, item);
          }
        }
        const batch = await Promise.all(candidates.map(async (candidate) => {
          let record = checked?.get(candidate.id);
          if (!checked) {
            const { status, data } = await fetchJson(cms + "/v1/webmcp/record?" + new URLSearchParams({ id: candidate.id }),
              { maxBytes: 128 * 1024, signal });
            if (status === 404) return null;
            if (status !== 200 || data?.ok !== true) throw new Error("CMS search eligibility cannot be verified.");
            record = data.data;
          }
          const current = project(record, site);
          if (!current || JSON.stringify(current) !== candidate.projection) return null;
          return { id: current.id, type: current.type, url: current.url, title: current.title,
            description: current.description, language: current.language };
        }));
        offset += candidates.length;
        sawStale ||= batch.includes(null);
        results.push(...batch.filter(Boolean));
      }
      return { results: results.slice(0, limit),
        truncated: state.truncated || state.degraded || sawStale || snapshot.length === MAX_RANKED };
    },
    async close() {
      try { await inFlight; } catch { /* Failed refreshes already left the index unchanged. */ }
      database.close();
    },
  };
}
