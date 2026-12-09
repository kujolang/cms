import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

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
      await response.body?.cancel();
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
