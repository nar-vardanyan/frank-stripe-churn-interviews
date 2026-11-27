import templateText from "../emails/churn.txt";
import { loadConfig, type EnvMap } from "./config.js";
import { ChurnStore } from "./durable.js";
import type { Env } from "./env.js";
import { formatFrom } from "./email.js";
import { flushDue } from "./pipeline.js";
import { createHandler } from "./router.js";
import { assembleDeps, senderFromConfig } from "./runtime.js";
import { createWorkerSmtpSender } from "./smtp-worker.js";
import type { Store, ScheduleInput, ScheduleResult, SendRecord } from "./store.js";

export { ChurnStore };

interface StoreStub {
  schedule(input: ScheduleInput): Promise<ScheduleResult>;
  reactivate(subscriptionId: string): Promise<void>;
  claimDue(now: number): Promise<SendRecord[]>;
  markSent(subscriptionId: string): Promise<void>;
  markSkipped(subscriptionId: string): Promise<void>;
  release(subscriptionId: string): Promise<void>;
  optOut(customerId: string): Promise<void>;
  isOptedOut(customerId: string): Promise<boolean>;
  deleteCustomer(customerId: string): Promise<number>;
  deleteAll(): Promise<void>;
  getBySubscription(subscriptionId: string): Promise<SendRecord | null>;
}

class DurableStore implements Store {
  constructor(private readonly stub: StoreStub) {}

  schedule(input: ScheduleInput): Promise<ScheduleResult> {
    return this.stub.schedule(input);
  }

  reactivate(subscriptionId: string): Promise<void> {
    return this.stub.reactivate(subscriptionId);
  }

  claimDue(now: number): Promise<SendRecord[]> {
    return this.stub.claimDue(now);
  }

  markSent(subscriptionId: string): Promise<void> {
    return this.stub.markSent(subscriptionId);
  }

  markSkipped(subscriptionId: string): Promise<void> {
    return this.stub.markSkipped(subscriptionId);
  }

  releaseClaim(subscriptionId: string): Promise<void> {
    return this.stub.release(subscriptionId);
  }

  optOut(customerId: string): Promise<void> {
    return this.stub.optOut(customerId);
  }

  isOptedOut(customerId: string): Promise<boolean> {
    return this.stub.isOptedOut(customerId);
  }

  deleteCustomer(customerId: string): Promise<number> {
    return this.stub.deleteCustomer(customerId);
  }

  deleteAll(): Promise<void> {
    return this.stub.deleteAll();
  }

  getBySubscription(subscriptionId: string): Promise<SendRecord | null> {
    return this.stub.getBySubscription(subscriptionId);
  }
}

function stringEnv(env: Env): EnvMap {
  const out: EnvMap = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

function emailFor(config: ReturnType<typeof loadConfig>) {
  const from = formatFrom(config.fromName, config.fromEmail);
  if (config.emailProvider === "smtp") {
    if (!config.smtp) throw new Error("SMTP is not configured.");
    return createWorkerSmtpSender(config.smtp, from, config.fromEmail);
  }
  return senderFromConfig(config, null);
}

function depsFor(env: Env) {
  const config = loadConfig(stringEnv(env));
  const id = env.CHURN_STORE.idFromName("singleton");
  const stub = env.CHURN_STORE.get(id) as unknown as StoreStub;
  return assembleDeps({
    config,
    store: new DurableStore(stub),
    template: templateText,
    email: emailFor(config),
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await createHandler(depsFor(env))(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Configuration error.";
      console.error(message);
      return new Response(`${message}\n`, {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  },

  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const deps = depsFor(env);
        const result = await flushDue(deps, deps.config.publicBaseUrl);
        console.log(`[app] Cron flush sent ${result.sent}, failed ${result.failed}.`);
      })().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
      }),
    );
  },
};
