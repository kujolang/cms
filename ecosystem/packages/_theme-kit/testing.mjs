import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createThemeServer } from "./server.mjs";

async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

export const pngKey = "00000000000000000000000000000000.png";
export const unsafeKey = "00000000000000000000000000000001.png";
export const oversizedKey = "00000000000000000000000000000002.png";
export const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAgUBAwmy0n8AAAAASUVORK5CYII=", "base64");

export async function themeFixture(t, { theme, root, settings = {}, failed = false, extraEntries = [] }) {
  const fixture = JSON.parse(await readFile(new URL("demo/content.json", root), "utf8"));
  const terms = (fixture.terms.category || []).map((row, index) => ({ ...row, id: index + 1 }));
  const rows = fixture.entries.map(({ meta, terms: tags = [], ...entry }, index) => ({
    ...entry, id: index + 1, status: "published", published_at: "1752000000.0",
    meta_json: JSON.stringify(meta || {}), terms: terms.filter((term) => tags.includes(`category:${term.slug}`)),
  })).reverse();
  const draft = { id: 1000, status: "draft", slug: "secret", title: "Unpublished fixture", meta_json: "{}", content_type_key: "article" };
  rows.push(draft, ...extraEntries);
  let credentials = false;
  let mediaRequests = 0;
  const upstream = createServer((request, response) => {
    credentials ||= Boolean(request.headers.cookie || request.headers.authorization);
    const url = new URL(request.url, "http://upstream.test");
    const [, version, group, first, second] = url.pathname.split("/");
    const asList = (items) => ({ items, total: items.length });
    let result;
    if (version === "v1") {
      if (group === "media" && first === "files") {
        mediaRequests++;
        if ([pngKey, unsafeKey, oversizedKey].includes(second)) {
          result = {
            object_key: second,
            mime_type: second === unsafeKey ? "text/html" : "image/png",
            size_bytes: second === oversizedKey ? 5 * 1024 * 1024 : bytes.length,
            data_base64: bytes.toString("base64"),
          };
        }
      }
      if (group === "themes") result = { theme_key: theme.manifest.key, config_json: JSON.stringify({ settings }) };
      if (group === "menus") result = asList([]);
      if (group === "taxonomies") result = first ? asList(terms) : asList([{ id: 1, taxonomy_key: "category" }]);
      if (group === "entries") {
        if (!first) {
          const author = url.searchParams.get("author_id");
          result = asList(rows.filter((entry) => entry.content_type_key === url.searchParams.get("content_type") &&
            (!author || entry.author_id === author)));
        } else if (first === "by-slug") {
          const [, , , , , slug] = url.pathname.split("/");
          result = rows.find((row) => row.content_type_key === second && row.slug === slug);
        } else result = rows.find((row) => row.id === Number(first));
      }
    }
    response.writeHead(failed ? 500 : result ? 200 : 404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: Boolean(result) && !failed, data: result }));
  });
  const cmsOrigin = await listen(upstream, t);
  const themeServer = createThemeServer({ theme, cmsOrigin, root, siteOrigin: "https://editor.example", onError: () => {} });
  const url = await listen(themeServer, t);
  return { url, sawCredentials: () => credentials, mediaReads: () => mediaRequests };
}
