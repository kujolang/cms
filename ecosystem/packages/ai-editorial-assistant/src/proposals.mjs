import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

export class EditorialError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const modes = ["outline", "draft", "rewrite", "summary", "metadata", "research-notes"];

export function requestPrompt(input, { requireProvider = true } = {}) {
  const allowed = ["mode", "sources", "brief", "allow_provider", "expected_source_sha256", "expected_prompt_sha256", "source_policy"];
  if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).some(key => !allowed.includes(key)) ||
      !modes.includes(input.mode) || !Array.isArray(input.sources) || input.sources.length < 1 || input.sources.length > 6 ||
      Array.from(input.sources).some(value => !Number.isSafeInteger(value) || value <= 0) ||
      new Set(input.sources).size !== input.sources.length || typeof input.brief !== "string" || input.brief.trim().length < 10 ||
      input.brief.length > 1500 || (requireProvider && input.allow_provider !== true) ||
      (!requireProvider && input.allow_provider !== undefined && typeof input.allow_provider !== "boolean")) {
    throw new EditorialError(400, "Choose real source IDs and explicitly authorize provider requests");
  }
  const expected = input.expected_source_sha256;
  const expectedPrompt = input.expected_prompt_sha256;
  const sourcePolicy = input.source_policy ?? "readable";
  if (expected !== undefined && (!Array.isArray(expected) || expected.length !== input.sources.length ||
      Array.from(expected).some(value => typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)))) throw new EditorialError(400, "Invalid source digests");
  if ((expectedPrompt !== undefined && (typeof expectedPrompt !== "string" || !/^[a-f0-9]{64}$/u.test(expectedPrompt))) ||
      !["readable","published"].includes(sourcePolicy)) throw new EditorialError(400,"Invalid prompt digest or source policy");
  return { mode: input.mode, ids: input.sources, brief: input.brief.trim(), sourcePolicy,
    ...(expected && { expected }), ...(expectedPrompt && { expectedPrompt }) };
}

async function prepare(input, read, requireProvider) {
  const prompt = requestPrompt(input, { requireProvider });
  const records = await Promise.all(prompt.ids.map(read));
  const sources = records.map((row, index) => {
    if (!row || row.id !== prompt.ids[index] || !["draft","published"].includes(row.status) ||
        typeof row.body !== "string" || typeof row.title !== "string") throw new EditorialError(404, "A selected source is unavailable");
    if (prompt.sourcePolicy === "published" && row.status !== "published") throw new EditorialError(404,"A selected source is unavailable");
    const raw = Buffer.from(row.body);
    const body = new StringDecoder("utf8").write(raw.subarray(0,16000));
    return { id: row.id, title: row.title.slice(0, 200), status: row.status, body,
      sha256: createHash("sha256").update(body).digest("hex"), truncated: raw.length > 16000 };
  });
  if (prompt.expected && sources.some((source,index) => reviewDigest(source) !== prompt.expected[index])) {
    throw new EditorialError(409, "A selected source changed after preflight");
  }
  const prompt_sha256 = createHash("sha256").update(JSON.stringify([prompt.mode,prompt.brief,prompt.sourcePolicy,sources])).digest("hex");
  if (prompt.expectedPrompt && prompt.expectedPrompt !== prompt_sha256) throw new EditorialError(409,"The reviewed provider request changed after preflight");
  return { prompt, sources, prompt_sha256 };
}

const sourceMetadata = sources => sources.map(({ body, ...source }) => source);
const reviewDigest = source => createHash("sha256").update(JSON.stringify(source)).digest("hex");

export async function preflight(input, read) {
  const { prompt, sources, prompt_sha256 } = await prepare(input, read, false);
  const metadata = sourceMetadata(sources).map((source,index) => ({ ...source, review_sha256: reviewDigest(sources[index]), bytes:Buffer.byteLength(sources[index].body) }));
  return { mode: prompt.mode, source_policy:prompt.sourcePolicy, prompt_sha256, sources: metadata,
    source_bytes: metadata.reduce((total, source) => total + source.bytes, 0), provider_requested: false };
}

export async function propose(input, { read, provider }) {
  const { prompt, sources } = await prepare(input, read, true);
  const result = await provider({ mode: prompt.mode, brief: prompt.brief, sources });
  if (!result || Array.isArray(result) || typeof result !== "object" ||
      Object.keys(result).some(key => !["proposal","citations","open_questions"].includes(key)) ||
      typeof result.proposal !== "string" || result.proposal.trim().length < 10 || result.proposal.length > 20000 ||
      !Array.isArray(result.citations) || result.citations.length > 12 ||
      !Array.isArray(result.open_questions) || result.open_questions.length > 8 ||
      result.open_questions.some(item => typeof item !== "string" || item.trim().length === 0 || item.length > 500)) {
    throw new EditorialError(422, "Editorial provider returned an invalid suggestion");
  }
  const unique = new Set();
  const citations = result.citations.flatMap(item => {
    const source = sources.find(value => value.id === item?.id);
    if (!item || Object.keys(item).length !== 2 || typeof item.quote !== "string" || item.quote.length < 12 ||
        item.quote.length > 700 || !source?.body.includes(item.quote)) {
      throw new EditorialError(422, "Editorial suggestion has an unsupported citation");
    }
    const key=JSON.stringify([item.id,item.quote]);
    if (unique.has(key)) return [];
    unique.add(key);
    const start=source.body.indexOf(item.quote);
    const first_line=source.body.slice(0,start).split("\n").length;
    return [{ id: item.id, quote: item.quote, source_sha256: source.sha256,
      first_line, last_line:first_line+item.quote.split("\n").length-1 }];
  });
  if (!citations.length && !result.open_questions.length) throw new EditorialError(422, "Add supplied evidence or identify open questions");
  return { schema: "kujo.cms.editorial-proposal/v1", review_required: true, mode: prompt.mode, proposal: result.proposal,
    citations, open_questions: result.open_questions, sources: sourceMetadata(sources) };
}
