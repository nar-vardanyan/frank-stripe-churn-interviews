import { loadConfig } from "./config.js";
import { loadDotEnv } from "./dotenv.js";
import { loadTemplateFromDisk } from "./load-template.js";
import { listen } from "./node-server.js";
import { flushDue } from "./pipeline.js";
import { createHandler } from "./router.js";
import { assembleDeps, senderFromConfig } from "./runtime.js";
import { sendViaNodeSmtp } from "./smtp-node.js";
import { MemoryStore } from "./store.js";
import { formatFrom } from "./email.js";

loadDotEnv(".env");

const config = loadConfig(process.env);
const from = formatFrom(config.fromName, config.fromEmail);
const deps = assembleDeps({
  config,
  store: new MemoryStore(),
  template: loadTemplateFromDisk(),
  email: senderFromConfig(
    config,
    config.smtp
      ? (email) => sendViaNodeSmtp(config.smtp!, from, config.fromEmail, email)
      : null,
  ),
});
const port = Number(process.env.PORT ?? 8787);
const server = await listen(port, createHandler(deps));
const address = `http://127.0.0.1:${port}`;
console.log(`[app] Listening on ${address}`);
console.log(`[app] Test mode: ${config.testMode}`);
console.log(`[app] Email provider: ${config.emailProvider}`);
console.log(`[app] Delay seconds: ${config.sendDelaySeconds}`);
console.log("[app] POST /webhook is ready for stripe listen.");

setInterval(() => {
  const base = config.publicBaseUrl || address;
  flushDue(deps, base).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
  });
}, 1000);

server.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
