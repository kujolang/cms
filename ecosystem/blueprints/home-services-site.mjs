import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSiteGateway } from "./site-gateway.mjs";

export function createHomeServicesSite({ siteOrigin, theme, forms, bookings, reviews }) {
  const route = (path, service, methods = ["GET", "HEAD"]) => ({ path, targetPath: path, service, methods });
  return createSiteGateway({ siteOrigin, theme, routes: [
    route("/forms/service-inquiry", forms),
    route("/v1/forms/service-inquiry", forms, ["GET"]),
    route("/v1/forms/service-inquiry/submissions", forms, ["POST"]),
    ...["forms.css", "forms.mjs", "form.mjs"].map(file => route("/assets/" + file, forms)),
    route("/book", bookings),
    route("/v1/availability", bookings, ["GET"]),
    route("/v1/bookings", bookings, ["POST"]),
    route("/cancel", bookings, ["GET", "POST"]),
    route("/reschedule", bookings, ["GET", "POST"]),
    route("/testimonials/service-reviews", reviews),
    route("/v1/reviews/service-reviews", reviews, ["POST"]),
  ] });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const configuration = JSON.parse(await readFile(process.argv[2], "utf8"));
  const port = Number(configuration.port ?? 4386);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Configure a valid home services site port");
  const server = createHomeServicesSite(configuration);
  server.listen(port, "127.0.0.1", () => console.log("Home services site listening on 127.0.0.1:" + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
