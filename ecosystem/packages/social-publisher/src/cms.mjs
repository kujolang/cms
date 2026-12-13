import { json, origin, readBytes, SocialError } from "./contracts.mjs";

export class DeliveryGateError extends SocialError {}

export function cmsDeliveryGate(address, fetchImpl = fetch) {
  const base = origin(address);
  return async function assertActive() {
    let catalog;
    try {
      const response = await fetchImpl(base + "/v1/extensions/catalog", {
        headers: { accept: "application/json" }, credentials: "omit",
        redirect: "error", signal: AbortSignal.timeout(4500),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error("CMS catalog unavailable.");
      }
      catalog = json(await readBytes(response.body, 4 * 1024 * 1024));
    } catch {
      throw new DeliveryGateError(503, "CMS could not confirm Social Publisher activation.");
    }
    if (catalog?.ok !== true || !Array.isArray(catalog.data?.plugins)) {
      throw new DeliveryGateError(503, "CMS could not confirm Social Publisher activation.");
    }
    if (!catalog.data.plugins.some(item => item?.status === "active" && item.manifest?.key === "social_publisher")) {
      throw new DeliveryGateError(409, "Social Publisher delivery is paused while the plugin is inactive.");
    }
  };
}

function permits(permissions, need) {
  return permissions.some((value) => typeof value === "string" &&
    (value === "*" || value === need || value.endsWith(".*") && need.startsWith(value.slice(0, -1))));
}

export function cmsAuth(address, fetchImpl = fetch) {
  const base = origin(address);
  return async function operator(session) {
    let response;
    try {
      response = await fetchImpl(base + "/v1/auth/me", {
        headers: { "x-cms-session": session }, redirect: "error", signal: AbortSignal.timeout(4500),
      });
    } catch { throw new SocialError(503, "CMS identity service unavailable."); }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new SocialError([401, 403].includes(response.status) ? 401 : 503, "CMS identity service refused the request.");
    }
    let envelope;
    try { envelope = json(await readBytes(response.body, 128 * 1024)); }
    catch { throw new SocialError(503, "CMS returned invalid identity data."); }
    const actor = envelope?.data?.user;
    if (envelope?.ok !== true || envelope.data?.authenticated !== true || !Number.isSafeInteger(actor?.id) ||
        actor.id <= 0 || actor.status !== "active" || !Array.isArray(actor.permissions)) throw new SocialError(401, "An active CMS session is required.");
    const edit = permits(actor.permissions, "social.edit");
    const approve = permits(actor.permissions, "social.approve");
    if (!edit && !approve) throw new SocialError(403, "The CMS session has no social publishing permission.");
    return { id: actor.id, edit, approve };
  };
}
