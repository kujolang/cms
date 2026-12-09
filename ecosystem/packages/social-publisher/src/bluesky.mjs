import { hash, json, origin, readBytes, SocialError } from "./contracts.mjs";
import { DeliveryError } from "./provider.mjs";

const collection = "app.bsky.feed.post";
const alphabet = "234567abcdefghijklmnopqrstuvwxyz";
const cidPattern = /^b[a-z2-7]{10,100}$/u;
const jwtPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u;
const handlePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/u;
const didPattern = /^did:(?:plc:[a-z2-7]{24}|web:[a-z0-9.-]{3,253})$/u;
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function recordKey(row) {
  const fingerprint = hash(row.id + ":" + row.revision);
  const micros = BigInt(row.last_attempt_at) * 1000n + BigInt(fingerprint.readUInt16BE(0) % 1000);
  let bits = (micros << 10n) | BigInt(fingerprint.readUInt16BE(2) & 1023);
  let encoded = "";
  for (let digit = 0; digit < 13; digit += 1) {
    encoded = alphabet[Number(bits & 31n)] + encoded;
    bits >>= 5n;
  }
  return encoded;
}

export function blueskyProvider({ baseUrl, appPassword, accountId, account, fixture = false, fetchImpl = fetch }) {
  const host = origin(baseUrl, fixture ? "fixture" : "provider");
  if (typeof appPassword !== "string" || !/^(?:[a-z0-9]{4}-){3}[a-z0-9]{4}$/u.test(appPassword) ||
      typeof accountId !== "string" || !didPattern.test(accountId) ||
      typeof account !== "string" || account.length > 253 || !handlePattern.test(account)) {
    throw new Error("Configure a Bluesky app password, fixed PDS origin, account handle and DID.");
  }
  const destination = { provider: "bluesky", instance: host, account, account_id: accountId, simulated: fixture };
  const digest = hash(JSON.stringify(destination)).toString("hex");
  const statusId = (row) => "at://" + accountId + "/" + collection + "/" + recordKey(row);

  async function contact(method, { body, access, writing = false } = {}) {
    const uncertain = () => new DeliveryError(writing ? "needs_review" : "retry",
      writing ? "provider_outcome_unknown" : "provider_check_unavailable");
    let response;
    try {
      response = await fetchImpl(host + "/xrpc/" + method, {
        method: body ? "POST" : "GET", redirect: "error", credentials: "omit",
        signal: AbortSignal.timeout(5000),
        headers: { accept: "application/json", ...(access && { authorization: "Bearer " + access }),
          ...(body && { "content-type": "application/json" }) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw uncertain(); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw new DeliveryError("retry", "provider_rate_limited");
      if ([401, 403].includes(response.status)) throw new DeliveryError("failed", "provider_account_unauthorized");
      if (writing || response.status >= 500) throw uncertain();
      throw new DeliveryError("failed", "provider_request_rejected");
    }
    try { return json(await readBytes(response.body, 128 * 1024)); }
    catch { throw uncertain(); }
  }

  async function authorize() {
    const session = await contact("com.atproto.server.createSession", { body: { identifier: account, password: appPassword } });
    if (session?.did !== accountId || session.handle !== account || session.active === false) {
      throw new DeliveryError("failed", "provider_account_mismatch");
    }
    if (typeof session.accessJwt !== "string" || session.accessJwt.length > 4096 || !jwtPattern.test(session.accessJwt)) {
      throw new DeliveryError("retry", "provider_response_unavailable");
    }
    return session.accessJwt;
  }

  async function receipt(row, expectedCid) {
    const rkey = recordKey(row);
    const id = statusId(row);
    const query = new URLSearchParams({ repo: accountId, collection, rkey });
    const record = await contact("com.atproto.repo.getRecord?" + query);
    const post = record?.value;
    const createdAt = new Date(row.last_attempt_at).toISOString();
    if (record?.uri !== id || typeof record.cid !== "string" || !cidPattern.test(record.cid) ||
        (expectedCid && record.cid !== expectedCid) || post?.$type !== collection || post.text !== row.text ||
        post.createdAt !== createdAt || Object.keys(post).length !== 3) {
      throw new DeliveryError("needs_review", "provider_receipt_invalid");
    }
    return { id, url: "https://bsky.app/profile/" + accountId + "/post/" + rkey, created: row.last_attempt_at };
  }

  return {
    destination, digest, maxText: 3000,
    validateDraft(row) {
      if (row.visibility !== "public" || row.warning !== "" || Buffer.byteLength(row.text) > 3000 ||
          [...segmenter.segment(row.text)].length > 300) {
        throw new SocialError(400, "Bluesky accepts public text of at most 300 graphemes and 3,000 bytes without a content warning.");
      }
    },
    reconciliationId: statusId,
    async deliver(row, assertActive) {
      const access = await authorize();
      await assertActive();
      const result = await contact("com.atproto.repo.createRecord", { access, writing: true, body: {
        repo: accountId, collection, rkey: recordKey(row), validate: true,
        record: { $type: collection, text: row.text, createdAt: new Date(row.last_attempt_at).toISOString() },
      } });
      if (result?.uri !== statusId(row) || typeof result.cid !== "string" || !cidPattern.test(result.cid)) {
        throw new DeliveryError("needs_review", "provider_receipt_invalid");
      }
      try { return await receipt(row, result.cid); }
      catch { throw new DeliveryError("needs_review", "provider_source_unconfirmed"); }
    },
    async reconcile(row, id) {
      if (!Number.isSafeInteger(row.last_attempt_at) || id !== statusId(row)) {
        throw new SocialError(409, "Use the exact Bluesky record URI for this delivery attempt.");
      }
      try {
        await authorize();
        return await receipt(row);
      } catch (error) {
        if (error.reason === "provider_receipt_invalid") {
          throw new SocialError(409, "The Bluesky record does not match the approved delivery attempt.");
        }
        throw new SocialError(503, "Bluesky did not verify the linked delivery receipt.");
      }
    },
  };
}
