import { json, origin, readBytes, SocialError } from "./contracts.mjs";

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
      await response.body?.cancel();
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
