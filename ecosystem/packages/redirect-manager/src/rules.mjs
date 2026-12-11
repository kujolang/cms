export const MAX_BODY_BYTES = 128 * 1024;
export const MAX_PATH_BYTES = 512;
export const MAX_IMPORT_ROWS = 100;
export const MAX_RULES = 5_000;
// Canonical paths contain only ASCII. Each row adds two delimiters, the status and CRLF.
export const MAX_EXPORT_BYTES = "source,target,status\r\n".length + MAX_RULES * (2 * MAX_PATH_BYTES + 7);
export const STATUSES = [301, 302, 307, 308];

export class RuleError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const protectedPrefixes = new Set(["api", "cms", "_next", "_assets", ".well-known", "v1"]);

export function canonicalPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.length > MAX_PATH_BYTES) {
    throw new RuleError("invalid_path", "Use a site-relative absolute path of at most 512 bytes.");
  }
  if (/[?#\\\u0000-\u0020\u007f]/u.test(value)) {
    throw new RuleError("invalid_path", "Paths cannot contain queries, fragments, backslashes or whitespace.");
  }

  const segments = value.slice(1).split("/").map((part) => {
    let decoded;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      throw new RuleError("invalid_path", "Paths must use valid UTF-8 percent encoding.");
    }
    if (decoded === "." || decoded === ".." || /[/?#%\\\u0000-\u0020\u007f]/u.test(decoded)) {
      throw new RuleError("invalid_path", "Encoded separators, double encoding and dot segments are unsupported.");
    }
    try {
      return encodeURIComponent(decoded);
    } catch {
      throw new RuleError("invalid_path", "The decoded path must be valid Unicode.");
    }
  });

  if (protectedPrefixes.has(segments[0].toLowerCase())) {
    throw new RuleError("reserved_path", "Application and discovery routes are reserved.");
  }

  const canonical = "/" + segments.join("/");
  if (canonical.length > MAX_PATH_BYTES) {
    throw new RuleError("invalid_path", "The encoded path exceeds 512 bytes.");
  }
  return canonical;
}

export function readRulesCsv(csv) {
  if (typeof csv !== "string" || Buffer.byteLength(csv) > MAX_BODY_BYTES) {
    throw new RuleError("invalid_csv", "CSV must be UTF-8 text of at most 128 KiB.");
  }
  const rows = csv.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  if (rows.at(-1) === "") rows.pop();
  if (rows.shift() !== "source,target,status") {
    throw new RuleError("invalid_csv", "CSV must start with source,target,status.");
  }
  if (!rows.length || rows.length > MAX_IMPORT_ROWS) {
    throw new RuleError("invalid_csv", "CSV imports require 1 to 100 rules.");
  }

  const seen = new Set();
  const cell = '(?:"((?:[^"]|"")*)"|([^",]*))';
  const linePattern = new RegExp("^" + [cell, cell, cell].join(",") + "$", "u");
  const readCell = (quoted, plain) => quoted?.replaceAll('""', '"') ?? plain;

  return rows.map((row, index) => {
    const line = index + 2;
    if (row.length > MAX_PATH_BYTES * 4 + 16) {
      throw new RuleError("invalid_csv", "CSV columns exceed the path length limit at line " + line + ".");
    }
    const matches = linePattern.exec(row);
    if (!matches) throw new RuleError("invalid_csv", "Invalid CSV columns at line " + line + ".");
    const source = canonicalPath(readCell(matches[1], matches[2]));
    const target = canonicalPath(readCell(matches[3], matches[4]));
    const rawStatus = readCell(matches[5], matches[6]);
    const status = Number(rawStatus);
    if (!STATUSES.includes(status) || String(status) !== rawStatus) {
      throw new RuleError("invalid_status", "Unsupported redirect status at line " + line + ".");
    }
    if (seen.has(source)) {
      throw new RuleError("duplicate_source", "Multiple rules share a source at line " + line + ".", 409);
    }
    seen.add(source);
    return { source, target, status };
  });
}

export function writeRulesCsv(rules) {
  return ["source,target,status", ...rules.map(({ source, target, status }) => [source, target, status].join(",")), ""].join("\r\n");
}

export function rejectLoops(rules) {
  const verified = new Set();
  for (const source of rules.keys()) {
    const trail = new Set();
    let next = source;
    while (rules.has(next) && !verified.has(next)) {
      if (trail.has(next)) {
        throw new RuleError("redirect_loop", "The proposed rules create a redirect loop at " + next + ".", 409);
      }
      trail.add(next);
      next = rules.get(next).target;
    }
    for (const visited of trail) verified.add(visited);
  }
}

export function page(value, fallback, maximum, name) {
  if (value === null) return fallback;
  if (!/^\d+$/u.test(value) || Number(value) > maximum) {
    throw new RuleError("invalid_pagination", name + " is outside the supported range.");
  }
  return Number(value);
}
