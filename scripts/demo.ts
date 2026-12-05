import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { loadConfig } from "../src/config.js";
import { formatFrom, LogSender } from "../src/email.js";
import { loadTemplateFromDisk } from "../src/load-template.js";
import { listen } from "../src/node-server.js";
import { createHandler } from "../src/router.js";
import { assembleDeps } from "../src/runtime.js";
import { MemoryStore } from "../src/store.js";

const APP_PORT = 8787;
const MOCK_PORT = 8791;
const SECRET = "whsec_demo";
const INTERVIEW = "https://app.hifrank.ai/research/6b2f8c10-1a4d-4e88-b0c3-2f7a9d1e4b56";
const CUSTOMER = "cus_demo_churn";
const SUBSCRIPTION = "sub_demo_churn";

const logs: string[] = [];
const write = console.log.bind(console);
console.log = (...args: unknown[]) => {
  const line = args.map((item) => String(item)).join(" ");
  logs.push(line);
  write(line);
};

const mock = await startMock();
const config = loadConfig({
  TEST_MODE: "true",
  SEND_DELAY_SECONDS: "0",
  EMAIL_PROVIDER: "log",
  STRIPE_WEBHOOK_SECRET: SECRET,
  STRIPE_SECRET_KEY: "sk_test_demo",
  STRIPE_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
  FRANK_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
  FRANK_API_KEY: "frank_sk_test_demo",
  FRANK_INTERVIEW_URL: INTERVIEW,
  FOUNDER_NAME: "Ada Lovelace",
  PRODUCT_NAME: "Northwind",
  FROM_EMAIL: "ada@northwind.example",
  OPTOUT_SECRET: "demo-opt-out-secret",
  CRON_SECRET: "demo-cron-secret",
  PUBLIC_BASE_URL: `http://127.0.0.1:${APP_PORT}`,
});

const deps = assembleDeps({
  config,
  store: new MemoryStore(),
  template: loadTemplateFromDisk(),
  email: new LogSender(formatFrom(config.fromName, config.fromEmail)),
});
const app = await listen(APP_PORT, createHandler(deps));

write("[demo] Test mode is on. Delay is 0 seconds. Emails are logged, not sent.");
write("[demo] POST /webhook customer.subscription.deleted");
write("[demo] The Stripe-Signature header is built the same way `stripe listen` signs events.");

const payload = JSON.stringify({
  id: "evt_demo_deleted",
  type: "customer.subscription.deleted",
  created: Math.floor(Date.now() / 1000),
  data: {
    object: {
      id: SUBSCRIPTION,
      object: "subscription",
      customer: CUSTOMER,
      status: "canceled",
      cancel_at_period_end: false,
      canceled_at: Math.floor(Date.now() / 1000),
      cancellation_details: {
        reason: "cancellation_requested",
        feedback: "too_expensive",
        comment: "We were not using it enough.",
      },
    },
  },
});

const first = await postWebhook(payload);
write(`[demo] HTTP ${first.status} ${first.body}`);
const second = await postWebhook(payload);
write(`[demo] Retry HTTP ${second.status} ${second.body}`);

await close(app);
await close(mock);

const emailBlocks = logs.filter((line) => line.includes("----- churn interview email -----")).length;
const rendered = logs.join("\n");
const firstBody = JSON.parse(first.body) as { action?: string };
const secondBody = JSON.parse(second.body) as { action?: string };
if (first.status !== 200 || firstBody.action !== "sent") {
  write("[demo] Expected the first webhook to send the email.");
  process.exit(1);
}
if (secondBody.action !== "duplicate" || emailBlocks !== 1) {
  write("[demo] Expected the retry to be ignored.");
  process.exit(1);
}
if (!rendered.includes(INTERVIEW) || !rendered.includes("Ada Lovelace") || !rendered.includes("?")) {
  write("[demo] The logged email was missing the founder name or the interview link.");
  process.exit(1);
}
if (rendered.includes(`${INTERVIEW}?`)) {
  write("[demo] The interview link was given query parameters. Frank docs do not support that.");
  process.exit(1);
}
write("[demo] One webhook, one logged email, retry ignored.");

function postWebhook(body: string): Promise<{ status: number; body: string }> {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", SECRET).update(`${timestamp}.${body}`).digest("hex");
  return fetch(`http://127.0.0.1:${APP_PORT}/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${timestamp},v1=${signature}`,
    },
    body,
  }).then(async (response) => ({ status: response.status, body: await response.text() }));
}

function startMock(): Promise<Server> {
  const started = Math.floor(Date.now() / 1000) - 40 * 86400;
  const canceled = Math.floor(Date.now() / 1000);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${MOCK_PORT}`);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    if (req.method === "PUT" && url.pathname.endsWith("/participants")) {
      write(`[frank] PUT ${url.pathname}`);
      write(`[frank] ${body}`);
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ email: "casey@example.com", hasContext: true }));
      return;
    }
    if (req.method === "GET" && url.pathname === `/v1/customers/${CUSTOMER}`) {
      json(res, { id: CUSTOMER, email: "casey@example.com", name: "Casey Lee" });
      return;
    }
    if (req.method === "GET" && url.pathname === `/v1/subscriptions/${SUBSCRIPTION}`) {
      json(res, {
        id: SUBSCRIPTION,
        customer: CUSTOMER,
        status: "canceled",
        start_date: started,
        canceled_at: canceled,
        cancellation_details: {
          reason: "cancellation_requested",
          feedback: "too_expensive",
          comment: "We were not using it enough.",
        },
        items: { data: [{ price: { id: "price_pro", nickname: "Pro", product: "prod_demo" } }] },
      });
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, "127.0.0.1", () => resolve(server)));
}

function json(res: import("node:http").ServerResponse, body: unknown): void {
  res.statusCode = 200;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
