import { createHash } from "node:crypto";

export class EditorialError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const modes = ["outline", "draft", "rewrite", "summary", "metadata", "research-notes"];

export function requestPrompt(input) {
  const allowed = ["mode", "sources", "brief", "allow_provider"];
  if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).some(key => !allowed.includes(key)) ||
      !modes.includes(input.mode) || !Array.isArray(input.sources) || input.sources.length < 1 || input.sources.length > 6 ||
      input.sources.some(value => !Number.isSafeInteger(value) || value <= 0) ||
      new Set(input.sources).size !== input.sources.length || typeof input.brief !== "string" || input.brief.trim().length < 10 ||
      input.brief.length > 1500 || input.allow_provider !== true) throw new EditorialError(400, "Choose real source IDs and authorize the provider request");
  return { mode: input.mode, ids: input.sources, brief: input.brief.trim() };
}

export async function propose(input, { read, provider }) {
  const prompt = requestPrompt(input);
  const records = await Promise.all(prompt.ids.map(read));
  const sources = records.map((row, index) => {
    if (!row || row.id !== prompt.ids[index] || !["draft","published"].includes(row.status) ||
        typeof row.body !== "string" || typeof row.title !== "string") throw new EditorialError(404, "A selected source is unavailable");
    const body = row.body.slice(0, 16000);
    return { id: row.id, title: row.title.slice(0, 200), status: row.status, body,
      sha256: createHash("sha256").update(body).digest("hex"), truncated: body.length !== row.body.length };
  });
  const result = await provider({ mode: prompt.mode, brief: prompt.brief, sources });
  if (!result || Array.isArray(result) || typeof result !== "object" ||
      Object.keys(result).some(key => !["proposal","citations","open_questions"].includes(key)) ||
      typeof result.proposal !== "string" || result.proposal.length < 10 || result.proposal.length > 20000 ||
      !Array.isArray(result.citations) || result.citations.length > 12 ||
      !Array.isArray(result.open_questions) || result.open_questions.length > 8 ||
      result.open_questions.some(item => typeof item !== "string" || item.length > 500)) {
    throw new EditorialError(422, "Editorial provider returned an invalid suggestion");
  }
  const citations = result.citations.map(item => {
    const source = sources.find(value => value.id === item?.id);
    if (!item || Object.keys(item).length !== 2 || typeof item.quote !== "string" || item.quote.length < 12 ||
        item.quote.length > 700 || !source?.body.includes(item.quote)) {
      throw new EditorialError(422, "Editorial suggestion has an unsupported citation");
    }
    return { id: item.id, quote: item.quote, source_sha256: source.sha256 };
  });
  if (!citations.length && !result.open_questions.length) throw new EditorialError(422, "Add supplied evidence or identify open questions");
  return { schema: "kujo.cms.editorial-proposal/v1", review_required: true, mode: prompt.mode, proposal: result.proposal,
    citations, open_questions: result.open_questions, sources: sources.map(({ body, ...source }) => source) };
}
