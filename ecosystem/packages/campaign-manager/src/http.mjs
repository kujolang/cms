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
    await response.body?.cancel();
    return { status: response.status, data: null };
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
