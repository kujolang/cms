const [command, value] = process.argv.slice(2);
try {
  if (command !== "report" || !value) throw new Error("Usage: npm run cli -- report ANALYTICS_ORIGIN");
  const origin = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname);
  if (!(origin.protocol === "https:" || origin.protocol === "http:" && loopback) ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Invalid analytics reporting origin");
  const token = process.env.ANALYTICS_ADMIN_BEARER;
  if (!token) throw new Error("ANALYTICS_ADMIN_BEARER is required");
  const reply = await fetch(origin.origin + "/v1/report", {
    headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!reply.ok) throw new Error(`Analytics returned HTTP ${reply.status}`);
  console.log(JSON.stringify(await reply.json(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
