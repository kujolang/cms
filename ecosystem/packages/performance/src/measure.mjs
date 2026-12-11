import { createHash } from "node:crypto";

const validPath = /^\/(?:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*)?$/u;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

export function budgets(value) {
  if (!value || value.schema !== "kujo.cms.performance-budgets/v1" || !integer(value.samples, 2, 5) ||
      !Array.isArray(value.routes) || !integer(value.routes.length, 1, 8) || Object.keys(value).length !== 3 ||
      new Set(value.routes.map(item => item?.path)).size !== value.routes.length) throw new Error("Invalid performance budget profile");
  for (const route of value.routes) {
    if (!route || Object.keys(route).length !== 4 || typeof route.path !== "string" || route.path.length > 200 ||
        !validPath.test(route.path) || !integer(route.ttfb_ms, 1, 3500) || !integer(route.body_ms, route.ttfb_ms, 4500) ||
        !integer(route.decoded_bytes, 1, 4 * 1024 * 1024)) throw new Error("Invalid performance route budget");
  }
  return structuredClone(value);
}

const maximumBytes = 8 * 1024 * 1024;
const cap = value => value?.slice(0, 180) ?? null;
const p95 = numbers => [...numbers].sort((a, b) => a - b)[Math.ceil(numbers.length * 0.95) - 1];
const median = numbers => {
  const ordered = [...numbers].sort((left,right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
};
const statusCounts = values => {
  const counts = {};
  for (const value of values) counts[value.status] = (counts[value.status] ?? 0) + 1;
  return counts;
};

async function sample(site, route, request, clock) {
  const started = clock();
  const reply = await request(site + route, { method: "GET", credentials: "omit", redirect: "manual",
    signal: AbortSignal.timeout(5000), headers: { Accept: "*/*" },
  });
  const ttfb_ms = Math.max(0, Math.ceil(clock() - started));
  const reader = reply.body?.getReader();
  let decoded_bytes = 0;
  let capped = false;
  try {
    for (;;) {
      const result = reader && await reader.read();
      if (!result || result.done) break;
      decoded_bytes += result.value.length;
      if (decoded_bytes > maximumBytes) { capped = true; break; }
    }
  } finally {
    if (reader) {
      try {
        if (capped) await reader.cancel().catch(() => {});
      } finally {
        reader.releaseLock();
      }
    }
  }
  return {
    status: reply.status, ttfb_ms, body_ms: Math.max(0, Math.ceil(clock() - started)), decoded_bytes, capped,
    cache: { control: cap(reply.headers.get("cache-control")), age: cap(reply.headers.get("age")),
      revalidation: reply.headers.has("etag") || reply.headers.has("last-modified"),
      encoding: cap(reply.headers.get("content-encoding")), type: cap(reply.headers.get("content-type")),
    },
  };
}

function issues(route, values) {
  const latest = values.at(-1);
  const metrics = {
    ttfb_ms: p95(values.map(item => item.ttfb_ms)), body_ms: p95(values.map(item => item.body_ms)),
    decoded_bytes: Math.max(...values.map(item => item.decoded_bytes)),
  };
  const violations = Object.keys(metrics).filter(name => metrics[name] > route[name]);
  if (values.some(item => item.status < 200 || item.status >= 300)) violations.push("http_status");
  if (values.some(item => item.capped)) violations.push("sampling_size_limit");
  const recommendations = [];
  if (latest.cache.type?.startsWith("image/") && metrics.decoded_bytes > 200000 &&
      !["image/webp","image/avif"].some(value => latest.cache.type.startsWith(value))) {
    recommendations.push("Try a smaller responsive WebP or AVIF rendition.");
  }
  if (latest.cache.type?.match(/^(text\/|application\/javascript)/u) && metrics.decoded_bytes > 10240 && !latest.cache.encoding) {
    recommendations.push("Review text compression on the site ingress.");
  }
  if (route.path.startsWith("/assets/") && !latest.cache.revalidation && !latest.cache.control?.includes("max-age")) {
    recommendations.push("Review caching and validators for this public asset.");
  }
  return { path: route.path, budgets: route, measured: metrics, status: latest.status, cache: latest.cache, violations, recommendations,
    observed_samples: values.length, http_status_counts: statusCounts(values),
    median: { ttfb_ms: median(values.map(item => item.ttfb_ms)), body_ms: median(values.map(item => item.body_ms)) } };
}

export async function measure({ site, profile, request = fetch, clock = performance.now.bind(performance) }) {
  const results = [];
  for (const route of profile.routes) {
    const observations = [];
    try {
      for (let index = 0; index < profile.samples; index++) {
        observations.push(await sample(site, route.path, request, clock));
      }
    } catch {
      results.push({ path: route.path, budgets: route, measured: null, status: null,
        cache: null, violations: ["transport_error"], recommendations: [],
        observed_samples: observations.length, http_status_counts: statusCounts(observations), median: null });
      continue;
    }
    results.push(issues(route, observations));
  }
  const policy = [site, profile.samples, profile.routes.map(({path,ttfb_ms,body_ms,decoded_bytes}) => [path,ttfb_ms,body_ms,decoded_bytes])];
  return { schema: "kujo.cms.performance-report/v1", sampled_at: new Date().toISOString(), samples: profile.samples,
    profile_sha256: createHash("sha256").update(JSON.stringify(policy)).digest("hex"),
    passed: results.every(item => item.violations.length === 0), routes: results,
    route_totals: { within_budget: results.filter(item => item.violations.length === 0).length,
      violations: results.filter(item => item.measured && item.violations.length > 0).length,
      unavailable: results.filter(item => !item.measured).length } };
}

export function compareReports(previous, current) {
  if (!previous?.routes || !current?.routes) return null;
  if (previous.profile_sha256 !== current.profile_sha256) return null;
  const earlier = new Map(previous.routes.map(one => [one.path, one]));
  return { previous_at: previous.sampled_at, current_at: current.sampled_at, routes: current.routes.map(route => {
    const prior = earlier.get(route.path);
    const delta = prior?.measured && route.measured
      ? Object.fromEntries(["ttfb_ms", "body_ms", "decoded_bytes"].map(metric => [metric, route.measured[metric] - prior.measured[metric]]))
      : null;
    return { path: route.path, delta, added_violations: route.violations.filter(code => !prior?.violations.includes(code)),
      cleared_violations: (prior?.violations ?? []).filter(code => !route.violations.includes(code)) };
  }) };
}
