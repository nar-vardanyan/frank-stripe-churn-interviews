import { loadConfig, type AppConfig, type EnvMap } from "../src/config.js";
import { ApiFrankClient } from "../src/frank.js";
import { loadTemplateFromDisk } from "../src/load-template.js";
import type { Deps } from "../src/pipeline.js";
import { MemoryStore } from "../src/store.js";
import type { EmailSender, OutboundEmail } from "../src/email.js";
import type { StripeClient } from "../src/stripe.js";

export const SECRET = "whsec_test_secret";
export const NOW_MS = 1_700_000_000_000;
export const INTERVIEW_URL = "https://app.hifrank.ai/research/6b2f8c10-1a4d-4e88-b0c3-2f7a9d1e4b56";
export const RESEARCH_ID = "6b2f8c10-1a4d-4e88-b0c3-2f7a9d1e4b56";

export function baseEnv(overrides: Record<string, string> = {}): EnvMap {
  return {
    FOUNDER_NAME: "Sam Rivera",
    PRODUCT_NAME: "Northwind",
    FROM_EMAIL: "sam@northwind.example",
    STRIPE_WEBHOOK_SECRET: SECRET,
    STRIPE_SECRET_KEY: "sk_test_x",
    FRANK_INTERVIEW_URL: INTERVIEW_URL,
    FRANK_API_KEY: "frank_sk_test_x",
    OPTOUT_SECRET: "opt-secret",
    PUBLIC_BASE_URL: "http://127.0.0.1:8787",
    TEST_MODE: "true",
    EMAIL_PROVIDER: "log",
    SEND_DELAY_SECONDS: "0",
    ...overrides,
  };
}

export function subscriptionPayload(): Record<string, unknown> {
  return {
    id: "sub_123",
    object: "subscription",
    customer: "cus_123",
    status: "canceled",
    start_date: 1_700_000_000 - 30 * 86400,
    canceled_at: 1_700_000_000,
    cancel_at_period_end: false,
    cancellation_details: {
      reason: "cancellation_requested",
      feedback: "too_expensive",
      comment: "Not using it.",
    },
    items: {
      data: [{ price: { id: "price_pro", nickname: "Pro", product: "prod_1" } }],
    },
  };
}

export class FakeStripe implements StripeClient {
  customerEmail: string | null = "casey@example.com";
  customerName: string | null = "Casey Lee";
  calls = 0;

  async getCustomer(id: string) {
    this.calls += 1;
    return { id, email: this.customerEmail, name: this.customerName };
  }

  async getSubscription(): Promise<Record<string, unknown>> {
    this.calls += 1;
    return subscriptionPayload();
  }

  async getProduct(id: string) {
    this.calls += 1;
    return { id, name: "Northwind" };
  }
}

export class CaptureSender implements EmailSender {
  readonly sent: OutboundEmail[] = [];
  failTimes = 0;

  async send(email: OutboundEmail): Promise<void> {
    if (this.failTimes > 0) {
      this.failTimes -= 1;
      throw new Error("mailbox unavailable");
    }
    this.sent.push(email);
  }
}

export function makeHarness(overrides: Record<string, string> = {}): {
  deps: Deps;
  config: AppConfig;
  store: MemoryStore;
  stripe: FakeStripe;
  sender: CaptureSender;
  frankBodies: string[];
  setNow: (value: number) => void;
} {
  const config = loadConfig(baseEnv(overrides));
  const store = new MemoryStore();
  const stripe = new FakeStripe();
  const sender = new CaptureSender();
  const frankBodies: string[] = [];
  let now = NOW_MS;
  const frank = new ApiFrankClient({
    apiKey: "frank_sk_test_x",
    researchId: RESEARCH_ID,
    interviewUrl: INTERVIEW_URL,
    fetchImpl: async (_url, init) => {
      frankBodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ hasContext: true }), { status: 200 });
    },
  });
  const deps: Deps = {
    config,
    store,
    stripe,
    frank,
    email: sender,
    template: loadTemplateFromDisk(),
    now: () => now,
    log: () => {},
  };
  return {
    deps,
    config,
    store,
    stripe,
    sender,
    frankBodies,
    setNow(value: number) {
      now = value;
    },
  };
}

export function deletedEvent(): string {
  return JSON.stringify({
    id: "evt_deleted",
    type: "customer.subscription.deleted",
    created: 1_700_000_000,
    data: { object: subscriptionPayload() },
  });
}

export function periodEndEvent(): string {
  return JSON.stringify({
    id: "evt_period_end",
    type: "customer.subscription.updated",
    created: 1_700_000_000,
    data: {
      object: {
        ...subscriptionPayload(),
        status: "active",
        cancel_at_period_end: true,
        cancel_at: 1_700_086_400,
        canceled_at: null,
      },
      previous_attributes: { cancel_at_period_end: false, cancel_at: null },
    },
  });
}

export function reactivateEvent(): string {
  return JSON.stringify({
    id: "evt_reactivate",
    type: "customer.subscription.updated",
    created: 1_700_000_100,
    data: {
      object: {
        ...subscriptionPayload(),
        status: "active",
        cancel_at_period_end: false,
        canceled_at: null,
      },
      previous_attributes: { cancel_at_period_end: true },
    },
  });
}

export async function signed(payload: string, timestamp = 1_700_000_000): Promise<{ rawBody: string; signature: string }> {
  const { createHmac } = await import("node:crypto");
  const hex = createHmac("sha256", SECRET).update(`${timestamp}.${payload}`).digest("hex");
  return { rawBody: payload, signature: `t=${timestamp},v1=${hex}` };
}
