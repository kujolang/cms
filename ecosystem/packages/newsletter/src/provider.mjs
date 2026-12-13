import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export function resendVerifier(secret, now = Date.now) {
  const encoded = /^whsec_([A-Za-z0-9+/]{22,128}={0,2})$/u.exec(secret ?? "")?.[1];
  const key = encoded ? Buffer.from(encoded, "base64") : Buffer.alloc(0);
  if (key.length < 16 || key.toString("base64").replace(/=+$/u, "") !== encoded?.replace(/=+$/u, "")) {
    throw new Error("Configure the dedicated Resend webhook signing secret.");
  }
  return (headers, raw) => {
    const id = headers["svix-id"];
    const signedAt = headers["svix-timestamp"];
    const signatures = headers["svix-signature"];
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{8,160}$/u.test(id) ||
        typeof signedAt !== "string" || !/^[1-9][0-9]{0,10}$/u.test(signedAt) ||
        Math.abs(Math.floor(now() / 1000) - Number(signedAt)) > 300 ||
        typeof signatures !== "string" || signatures.length > 1024) return false;
    const expected = createHmac("sha256", key).update(id + "." + signedAt + ".").update(raw).digest();
    return signatures.split(" ").some(signature => {
      const value = /^v1,([A-Za-z0-9+/]{43}=)$/u.exec(signature)?.[1];
      return value !== undefined && timingSafeEqual(expected, Buffer.from(value, "base64"));
    });
  };
}

export function resendSender({ apiKey, from, postalAddress, fetcher = fetch }) {
  if (typeof apiKey !== "string" || !apiKey || typeof from !== "string" || !from.includes("@") ||
      /[\r\n]/u.test(from) || typeof postalAddress !== "string" || postalAddress.trim().length < 8) {
    throw new Error("Configure a verified sender, API key and mailing address.");
  }
  return async function send({ id, to, subject, text, unsubscribe }) {
    const payload = { from, to: [to], subject, text: unsubscribe ? text + "\n\n" + postalAddress : text };
    if (unsubscribe) payload.headers = { "List-Unsubscribe": "<" + unsubscribe + ">" };
    const response = await fetcher("https://api.resend.com/emails", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8_000),
      headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", "idempotency-key": "kujo-newsletter/" + id },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const error = new Error("Email provider HTTP " + response.status + ".");
      error.retryable = response.status >= 500 || [409, 429].includes(response.status);
      throw error;
    }
    let bytes = 0;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let result = "";
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 8192) throw new Error("Provider receipt exceeded its allowed size.");
      result += decoder.decode(chunk, { stream: true });
    }
    const { id: providerId } = JSON.parse(result + decoder.decode());
    if (typeof providerId !== "string" || !/^[a-z0-9_-]{1,128}$/iu.test(providerId)) throw new Error("Provider returned an invalid receipt.");
    return providerId;
  };
}

export function sandboxSender(directory) {
  const target = resolve(directory);
  return async function writeLocalMessage(message) {
    await mkdir(target, { recursive: true, mode: 0o700 });
    try {
      await writeFile(join(target, message.id + ".json"), JSON.stringify(message, null, 2) + "\n",
        { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    return "sandbox_" + message.id;
  };
}
