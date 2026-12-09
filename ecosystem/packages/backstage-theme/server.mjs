import { readFile } from "node:fs/promises";
import { kit } from "./kit.mjs";
import { theme } from "./app/theme.mjs";

const port = Number(process.env.THEME_PORT || 4320);
const host = process.env.THEME_HOST || "127.0.0.1";
const preview = await readFile(new URL("./public/harbor-lights.mp3", import.meta.url));
const server = kit.createThemeServer({
  root: new URL("./", import.meta.url), theme, cmsOrigin: process.env.CMS_BASE_URL || "http://127.0.0.1:4200",
  siteOrigin: process.env.THEME_SITE_URL || `http://127.0.0.1:${port}`,
  webmcp: process.env.THEME_WEBMCP !== "false",
  onError: (error) => console.error(`Backstage: ${error.message}`),
});
const [themeHandler] = server.listeners("request");
server.off("request", themeHandler);
server.on("request", (request, response) => {
  if (request.url?.split("?")[0] !== "/audio/harbor-lights.mp3") return themeHandler(request, response);
  if (!["GET", "HEAD"].includes(request.method)) {
    response.writeHead(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" }).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": "audio/mpeg", "Content-Length": preview.byteLength, "Cache-Control": "public, max-age=300",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  });
  response.end(request.method === "HEAD" ? undefined : preview);
});
server.listen(port, host, () => console.log(`Backstage serving http://${host}:${port}`));
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
