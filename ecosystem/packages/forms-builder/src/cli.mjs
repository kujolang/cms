const [report, ...extra] = process.argv.slice(2);

async function run() {
  if (extra.length || !["summary", "overview"].includes(report)) {
    throw new Error("Usage: npm run cli -- <summary|overview>");
  }
  const bearer = process.env.FORMS_REPORTING_BEARER ?? process.env.FORMS_ADMIN_BEARER;
  if (!/^[A-Za-z0-9._~-]{32,200}$/.test(bearer ?? "")) {
    throw new Error("Set FORMS_REPORTING_BEARER or FORMS_ADMIN_BEARER.");
  }
  const origin = new URL(process.env.FORMS_URL ?? process.env.FORMS_ORIGIN ?? "http://127.0.0.1:4332");
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname);
  if ((origin.protocol !== "https:" && !(origin.protocol === "http:" && loopback)) ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("FORMS_URL must be a bare HTTPS or loopback HTTP origin.");
  }
  const response = await fetch(new URL("/v1/admin/" + report, origin), {
    headers: { authorization: "Bearer " + bearer },
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("Forms Builder returned HTTP " + response.status + ".");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 32_768) throw new Error("Forms Builder returned an oversized report.");
    chunks.push(chunk);
  }
  process.stdout.write(JSON.stringify(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))) + "\n");
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
