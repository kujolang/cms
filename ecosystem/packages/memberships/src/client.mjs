import { fetchJson, origin } from "./http.mjs";

export function createMembershipClient(privateOrigin) {
  const base = origin(privateOrigin);
  return {
    async resource(key, cmsSession) {
      if (typeof key !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/u.test(key) ||
          typeof cmsSession !== "string" || !/^cms_session_[a-f0-9]{64}$/u.test(cmsSession)) return null;
      const reply = await fetchJson(base + "/v1/resources/" + key, {
        maxBytes: 128 * 1024, cache: "no-store", headers: { authorization: "Bearer " + cmsSession },
      });
      if ([401, 403, 404].includes(reply.status)) return null;
      if (reply.status !== 200 || reply.data?.key !== key || typeof reply.data.title !== "string" || typeof reply.data.body !== "string") {
        throw new Error("Private membership access could not be verified.");
      }
      return reply.data;
    },
  };
}
