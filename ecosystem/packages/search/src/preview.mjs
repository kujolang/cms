const MAX_BODY_BYTES = 2048;

export async function readPreviewBody(chunks) {
  const body = [];
  let size = 0;
  for await (const chunk of chunks) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    body.push(chunk);
  }
  return Buffer.concat(body, size);
}
