import { responseText } from "./cms.mjs";

const maxImage = 4 * 1024 * 1024;
const maxPayload = 4 * Math.ceil(maxImage / 3) + 2048;
const formats = {
  png: ["image/png", (bytes) => bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))],
  jpg: ["image/jpeg", (bytes) => bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))],
  gif: ["image/gif", (bytes) => ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))],
  webp: ["image/webp", (bytes) => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"],
};
const managedPath = /^\/media\/([0-9a-f]{32})\.(png|jpg|gif|webp)$/u;

export async function managedMedia(cms, pathname) {
  const match = managedPath.exec(pathname);
  if (!match) return { status: 404 };
  const [, key, extension] = match;
  const [contentType, accepts] = formats[extension];
  const objectKey = `${key}.${extension}`;
  const upstream = await cms.fetchPublic(`/v1/media/files/${objectKey}`);
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return { status: upstream.status === 404 || upstream.status === 429 ? upstream.status : 502 };
  }
  const { ok, data } = JSON.parse(await responseText(upstream, maxPayload));
  if (ok !== true || !data || data.object_key !== objectKey || data.mime_type !== contentType ||
      !Number.isInteger(data.size_bytes) || data.size_bytes < 1 || data.size_bytes > maxImage ||
      typeof data.data_base64 !== "string" || data.data_base64.length !== 4 * Math.ceil(data.size_bytes / 3)) {
    return { status: 502 };
  }
  const bytes = Buffer.from(data.data_base64, "base64");
  if (bytes.length !== data.size_bytes || bytes.toString("base64") !== data.data_base64 || !accepts(bytes)) return { status: 502 };
  return { status: 200, bytes, contentType };
}
