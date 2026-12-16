// Explicitly invoked provider tests. Never included in the automatic release gate.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { fixtureCms, install, listen, patch } from "../blueprints/fixture.mjs";
import { createCommerceServer } from "../packages/commerce/src/server.mjs";
import { createPaymentsServer } from "../packages/payments/src/server.mjs";
import { resendSender } from "../packages/newsletter/src/provider.mjs";
import commerce from "../packages/commerce/examples/product.json" with { type: "json" };

function credential(name, pattern) {
  let value;
  try {
    value = execFileSync(
      "/usr/bin/security",
      [
        "find-generic-password",
        "-a",
        "kujo-cms-test",
        "-s",
        "kujo-cms-test-" + name,
        "-w",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 },
    ).trim();
  } catch {
    throw Error("Missing or inaccessible Keychain setting: " + name);
  }
  if (!pattern.test(value)) throw Error("Invalid test setting: " + name);
  return value;
}
const stripeKey = () => credential("stripe", /^sk_test_[a-zA-Z0-9_]{12,200}$/);
const mailKey = () => credential("resend", /^re_[A-Za-z0-9_-]{12,200}$/);
const inbox = () =>
  credential("inbox", /^[a-zA-Z0-9_+.-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/);
const mode = process.argv[2];
const offline = mode === "prepare";
if (mode === "status") {
  for (const read of [stripeKey, mailKey, inbox]) {
    try {
      read();
      console.log(read.name, "configured");
    } catch (e) {
      console.log(e.message);
      process.exitCode = 1;
    }
  }
} else if (mode === "mail") {
  test("Send one newsletter connector test to the Resend account inbox", async () => {
    const send = resendSender({
      apiKey: mailKey(),
      from: "Kujo CMS <onboarding@resend.dev>",
      postalAddress: "Kujo CMS test only",
    });
    // Transactional delivery check only. No subscription, campaign or public links.
    const id = randomUUID();
    const receipt = await send({
      id,
      to: inbox(),
      subject: "Kujo CMS delivery test " + id.slice(0, 8),
      text: "This is the requested one-time email delivery check. No reply is required.",
    });
    assert.ok(receipt);
    console.log(
      "Resend accepted test " +
        id.slice(0, 8) +
        ". Check the inbox for receipt.",
    );
  });
} else if (mode === "stripe" || offline) {
  test(
    offline
      ? "Prepare isolated checkout and verify the return page"
      : "Stripe sandbox hosted checkout, signed webhook and refund",
    { timeout: 600000 },
    async (t) => {
      const key = offline
        ? "sk_test_" + randomBytes(20).toString("hex")
        : stripeKey();
      const { base, env, request, scratch } = await fixtureCms(t);
      const secret = () => randomBytes(32).toString("hex");
      const commerceBearer = secret(),
        integrationBearer = secret(),
        adminBearer = secret();
      const shop = await listen(
        t,
        createCommerceServer({
          cmsOrigin: base,
          paymentsBearer: commerceBearer,
          databasePath: join(scratch, "shop.sqlite"),
        }),
      );
      const installed = await install(env, "commerce", "commerce", "plugin");
      const plugin = (await request("/v1/plugins")).items.find(
        (x) => x.plugin_key === "commerce",
      );
      await patch(base, env, "/v1/plugins/" + installed.extension.id, {
        status: "active",
        config: {
          ...JSON.parse(plugin.config_json),
          settings: { service_url: shop },
        },
      });
      await request("/v1/content-types", {
        payload: { type_key: "product", label: "Product", icon: "box" },
      });
      await request("/v1/entries", {
        payload: {
          content_type_key: "product",
          slug: "test-item",
          title: "Kujo sandbox item",
          status: "published",
          body: "Test only",
          meta: {
            commerce: {
              ...commerce,
              variants: [{ ...commerce.variants[0], price_minor: 100 }],
            },
          },
        },
      });
      const actor = async (role) => {
        const username =
          role === "subscriber" ? "fixture-buyer" : "fixture-manager";
        const user = await request("/v1/users", {
          payload: {
            username,
            display_name: username,
            email: username + "@example.test",
            role_key: role,
            status: "active",
            password_hash: secret(),
            password_salt: secret(),
          },
        });
        return (
          await request("/v1/auth/sessions", { payload: { user_id: user.id } })
        ).session.token;
      };
      async function call(origin, path, token, payload) {
        const res = await fetch(origin + path, {
          method: payload ? "POST" : "GET",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: {
            authorization: "Bearer " + token,
            "content-type": "application/json",
          },
          body: payload && JSON.stringify(payload),
        });
        if (!res.ok)
          throw Error(
            "Local connector returned HTTP " + res.status + " for " + path,
          );
        return res.json();
      }
      const sku = commerce.variants[0].sku;
      await call(shop, "/v1/admin/stock", await actor("super_admin"), {
        sku,
        available: 1,
        version: 0,
      });
      const order = await call(shop, "/v1/orders", await actor("subscriber"), {
        request_id: randomUUID(),
        items: [{ product: "test-item", sku, quantity: 1 }],
      });
      assert.equal(order.total_minor, 100);
      const cli = {
        env: { PATH: process.env.PATH, HOME: scratch, STRIPE_API_KEY: key },
        stdio: ["ignore", "pipe", "pipe"],
      };
      let webhookSecret;
      if (offline) webhookSecret = "whsec_" + secret();
      else
        try {
          webhookSecret = execFileSync("stripe", ["listen", "--print-secret"], {
            ...cli,
            encoding: "utf8",
            timeout: 30000,
          }).trim();
        } catch {
          throw Error(
            "Stripe CLI could not provision a test listener. Check the sandbox key.",
          );
        }
      const reservation = createServer().listen(0, "127.0.0.1");
      await once(reservation, "listening");
      const port = reservation.address().port;
      await new Promise((done) => reservation.close(done));
      const payments = "http://127.0.0.1:" + port;
      const server = createPaymentsServer({
        ...(offline
          ? {
              stripeFetch: async () => {
                throw Error("Network disabled");
              },
            }
          : {}),
        commerceOrigin: shop,
        commerceBearer,
        integrationBearer,
        adminBearer,
        stripeKey: key,
        webhookSecret,
        siteUrl: payments,
        databasePath: join(scratch, "payments.sqlite"),
      });
      server.server.listen(port, "127.0.0.1");
      await once(server.server, "listening");

      t.after(() => server.close());
      const page = await fetch(payments + "/checkout/return");
      assert.equal(page.status, 200);
      await page.body.cancel();
      if (offline) {
        const summary = await call(payments, "/v1/admin/summary", adminBearer);
        assert.equal(summary.paid, 0);
        return;
      }
      const cliProcess = spawn(
        "stripe",
        [
          "listen",
          "--events",
          "checkout.session.completed",
          "--forward-to",
          payments + "/webhooks/stripe",
        ],
        cli,
      );
      t.after(() => cliProcess.kill());
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(Error("Stripe listener timeout")),
          30000,
        );
        const fail = () => {
          clearTimeout(timeout);
          reject(Error("Stripe listener stopped"));
        };
        cliProcess.once("error", fail);
        cliProcess.once("exit", fail);
        let buffer = "";
        for (const stream of [cliProcess.stdout, cliProcess.stderr])
          stream.on("data", (bytes) => {
            buffer = (buffer + bytes).slice(-2048);
            if (buffer.includes(webhookSecret)) {
              clearTimeout(timeout);
              resolve();
            }
          });
      });
      const opened = await call(
        payments,
        "/v1/integrations/checkout",
        integrationBearer,
        { order_id: order.id },
      );
      const url = new URL(opened.checkout_url);
      assert.ok(
        url.origin === "https://checkout.stripe.com" &&
          url.pathname.includes("/cs_test_"),
      );
      console.log("Opening $1 sandbox checkout. Use Stripe test details only.");
      execFileSync("/usr/bin/open", [url.href], { stdio: "ignore" });
      for (let i = 0; i < 240; i++) {
        if (cliProcess.exitCode !== null) throw Error("Listener disconnected");
        const receipt = await call(
          payments,
          "/v1/integrations/orders/" + order.id,
          integrationBearer,
        );
        if (receipt.status === "paid" && receipt.commerce_delivery === "paid") {
          const refund = await call(
            payments,
            "/v1/admin/refunds",
            adminBearer,
            { order_id: order.id, request_id: randomUUID(), amount_minor: 100 },
          );
          assert.equal(refund.status, "succeeded");
          assert.equal(refund.commerce_delivery, "delivered");
          return;
        }
        await delay(2000);
      }
      throw Error("No confirmed payment event within eight minutes");
    },
  );
} else throw Error("Choose prepare, status, mail or stripe");
