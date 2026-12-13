export function origin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new Error("Expected an HTTPS origin or loopback HTTP for development.");
  }
  return url.origin;
}

export async function fetchJson(url, { maxBytes = 32768, signal = AbortSignal.timeout(4000), ...options } = {}) {
  const headers = new Headers(options.headers);
  headers.set("accept", "application/json");
  if (!headers.has("connection")) headers.set("connection", "close");
  const response = await fetch(url, {
    ...options, signal, redirect: "error", credentials: "omit",
    headers,
  });
  if (!response.ok || !response.body) {
    // Discarding an unread body must not replace the HTTP status.
    void response.body?.cancel().catch(() => {});
    return { status: response.status, data: null };
  }
  const encoding = response.headers.get("content-encoding");
  const length = response.headers.get("content-length");
  // Compressed Content-Length describes transfer bytes. Keep enforcing the
  // decoded limit in the loop even when an identity length is available.
  if ((!encoding || encoding.toLowerCase() === "identity") && /^\d+$/u.test(length ?? "") &&
      Number(length) > maxBytes) {
    void response.body.cancel().catch(() => {});
    throw new Error("Response exceeds the configured response limit.");
  }
  let bytes = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("Response exceeds the configured response limit.");
    text += decoder.decode(chunk, { stream: true });
  }
  return { status: response.status, data: JSON.parse(text + decoder.decode()) };
}
