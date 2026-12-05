import { hmacHex, timingSafeEqualString } from "./crypto.js";

export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly service: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpStatusError";
  }
}

export interface StripeCustomer {
  id: string;
  email: string | null;
  name: string | null;
}

export interface StripeProduct {
  id: string;
  name: string | null;
}

export interface StripeClient {
  getCustomer(id: string): Promise<StripeCustomer>;
  getSubscription(id: string): Promise<Record<string, unknown>>;
  getProduct(id: string): Promise<StripeProduct>;
}

export type SignatureResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: string };

export async function verifyStripeSignature(options: {
  payload: string;
  header: string | null;
  secret: string;
  nowSeconds: number;
  toleranceSeconds: number;
}): Promise<SignatureResult> {
  if (!options.header) return { ok: false, reason: "missing_signature" };
  const parsed = parseSignatureHeader(options.header);
  if (!parsed) return { ok: false, reason: "malformed_signature" };
  const skew = Math.abs(options.nowSeconds - parsed.timestamp);
  if (skew > options.toleranceSeconds) return { ok: false, reason: "timestamp_out_of_tolerance" };
  const expected = await hmacHex(options.secret, `${parsed.timestamp}.${options.payload}`);
  const match = parsed.signatures.some((signature) => timingSafeEqualString(signature, expected));
  if (!match) return { ok: false, reason: "signature_mismatch" };
  return { ok: true, timestamp: parsed.timestamp };
}

export function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key === "t") {
      if (!/^\d+$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === "v1" && /^[0-9a-f]+$/i.test(value)) {
      signatures.push(value.toLowerCase());
    }
  }
  if (timestamp == null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

export interface StripeEvent {
  id?: string;
  type?: string;
  created?: number;
  data?: {
    object?: Record<string, unknown>;
    previous_attributes?: Record<string, unknown> | null;
  };
}

export type ParsedStripeAction =
  | { type: "ignore"; reason: string; detail?: string; cancellationReason?: string | null }
  | { type: "cancel"; subscriptionId: string; customerId: string; marker: string }
  | { type: "reactivate"; subscriptionId: string; customerId: string };

/**
 * Stripe's cancellation_details.reason, from the Subscription object.
 * cancellation_requested is an explicit cancel (API, Dashboard, or customer portal).
 * payment_failed and payment_disputed are automatic. canceled_by_retention_policy
 * is Stripe expiring a test-mode subscription. Anything else, including a missing
 * reason, is not treated as a customer choice.
 */
export type CancellationClass =
  | { kind: "voluntary"; reason: "cancellation_requested" }
  | { kind: "involuntary"; reason: "payment_failed" | "payment_disputed" | "canceled_by_retention_policy" }
  | { kind: "missing"; reason: null }
  | { kind: "unknown"; reason: string };

export function classifyCancellationReason(reason: string | null): CancellationClass {
  if (reason == null) return { kind: "missing", reason: null };
  if (reason === "cancellation_requested") return { kind: "voluntary", reason };
  if (reason === "payment_failed" || reason === "payment_disputed" || reason === "canceled_by_retention_policy") {
    return { kind: "involuntary", reason };
  }
  return { kind: "unknown", reason };
}

export function parseStripeEvent(
  event: StripeEvent,
  config: { inviteOnDeleted: boolean; inviteOnCancelAtPeriodEnd: boolean; inviteVoluntaryOnly: boolean },
): ParsedStripeAction {
  const type = event.type ?? "";
  const object = event.data?.object;
  if (!object) return { type: "ignore", reason: "missing_object" };
  if (object.object !== "subscription") return { type: "ignore", reason: "not_a_subscription" };
  const subscriptionId = stringField(object.id);
  const customerId = customerIdOf(object.customer);
  if (!subscriptionId || !customerId) return { type: "ignore", reason: "missing_ids" };

  if (type === "customer.subscription.deleted") {
    if (!config.inviteOnDeleted) return { type: "ignore", reason: "deleted_disabled" };
    const skipped = skipUnlessVoluntary(object, subscriptionId, config.inviteVoluntaryOnly);
    if (skipped) return skipped;
    const canceledAt = numberField(object.canceled_at) ?? event.created ?? 0;
    return { type: "cancel", subscriptionId, customerId, marker: `deleted:${canceledAt}` };
  }

  if (type === "customer.subscription.updated") {
    if (!config.inviteOnCancelAtPeriodEnd) return { type: "ignore", reason: "period_end_disabled" };
    const previous = event.data?.previous_attributes;
    if (!previous || !Object.prototype.hasOwnProperty.call(previous, "cancel_at_period_end")) {
      return { type: "ignore", reason: "cancel_flag_unchanged" };
    }
    const wasEnding = previous.cancel_at_period_end === true;
    const isEnding = object.cancel_at_period_end === true;
    if (!wasEnding && isEnding) {
      const skipped = skipUnlessVoluntary(object, subscriptionId, config.inviteVoluntaryOnly);
      if (skipped) return skipped;
      const cancelAt = numberField(object.cancel_at) ?? event.created ?? 0;
      return { type: "cancel", subscriptionId, customerId, marker: `period_end:${cancelAt}` };
    }
    if (wasEnding && !isEnding && object.status !== "canceled") {
      return { type: "reactivate", subscriptionId, customerId };
    }
    return { type: "ignore", reason: "not_a_cancel_flip" };
  }

  return { type: "ignore", reason: "unhandled_event" };
}

export interface SubscriptionFacts {
  planNickname: string | null;
  productId: string | null;
  productName: string | null;
  startDate: number | null;
  canceledAt: number | null;
  reason: string | null;
  feedback: string | null;
  comment: string | null;
}

export function readSubscription(data: Record<string, unknown>): SubscriptionFacts {
  const items = data.items as { data?: unknown } | undefined;
  const list = Array.isArray(items?.data) ? items.data : [];
  const first = list[0];
  const price = priceOf(first) ?? (isRecord(data.plan) ? data.plan : null);
  const product = price ? price.product : undefined;
  const details = isRecord(data.cancellation_details) ? data.cancellation_details : {};
  return {
    planNickname: stringField(price?.nickname),
    productId: typeof product === "string" ? product : stringField(isRecord(product) ? product.id : null),
    productName: isRecord(product) ? stringField(product.name) : null,
    startDate: numberField(data.start_date) ?? numberField(data.created),
    canceledAt: numberField(data.canceled_at),
    reason: stringField(details.reason),
    feedback: stringField(details.feedback),
    comment: stringField(details.comment),
  };
}

export function tenureDays(startSeconds: number | null, endSeconds: number | null, nowSeconds: number): number | null {
  if (startSeconds == null) return null;
  const end = endSeconds ?? nowSeconds;
  const days = Math.floor((end - startSeconds) / 86400);
  if (!Number.isFinite(days)) return null;
  return Math.max(0, days);
}

export async function resolvePlan(stripe: StripeClient, facts: SubscriptionFacts): Promise<string | null> {
  if (facts.planNickname) return facts.planNickname;
  if (facts.productName) return facts.productName;
  if (!facts.productId) return null;
  try {
    const product = await stripe.getProduct(facts.productId);
    return product.name;
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) return null;
    throw error;
  }
}

export class StripeHttpClient implements StripeClient {
  constructor(
    private readonly secretKey: string,
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  getCustomer(id: string): Promise<StripeCustomer> {
    return this.get(`/v1/customers/${encodeURIComponent(id)}`).then((data) => ({
      id: stringField(data.id) ?? id,
      email: stringField(data.email),
      name: stringField(data.name),
    }));
  }

  getSubscription(id: string): Promise<Record<string, unknown>> {
    return this.get(`/v1/subscriptions/${encodeURIComponent(id)}`);
  }

  getProduct(id: string): Promise<StripeProduct> {
    return this.get(`/v1/products/${encodeURIComponent(id)}`).then((data) => ({
      id: stringField(data.id) ?? id,
      name: stringField(data.name),
    }));
  }

  private async get(path: string): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { authorization: `Bearer ${this.secretKey}` },
    });
    if (!response.ok) {
      throw new HttpStatusError(response.status, "stripe", `Stripe request failed (${response.status}).`);
    }
    const data: unknown = await response.json();
    if (!isRecord(data)) throw new HttpStatusError(502, "stripe", "Stripe returned a non-object body.");
    return data;
  }
}

function skipUnlessVoluntary(
  object: Record<string, unknown>,
  subscriptionId: string,
  voluntaryOnly: boolean,
): ParsedStripeAction | null {
  if (!voluntaryOnly) return null;
  const classification = classifyCancellationReason(readCancellationReason(object));
  if (classification.kind === "voluntary") return null;
  return {
    type: "ignore",
    reason: skipCode(classification),
    detail: skipDetail(subscriptionId, classification),
    cancellationReason: classification.reason,
  };
}

function readCancellationReason(object: Record<string, unknown>): string | null {
  if (!isRecord(object.cancellation_details)) return null;
  return stringField(object.cancellation_details.reason);
}

function skipCode(classification: Exclude<CancellationClass, { kind: "voluntary" }>): string {
  if (classification.kind === "missing") return "missing_cancellation_reason";
  if (classification.kind === "unknown") return "unknown_cancellation_reason";
  if (classification.reason === "payment_failed") return "involuntary_payment_failed";
  if (classification.reason === "payment_disputed") return "involuntary_payment_disputed";
  return "retention_policy";
}

function skipDetail(subscriptionId: string, classification: Exclude<CancellationClass, { kind: "voluntary" }>): string {
  if (classification.kind === "involuntary" && classification.reason === "payment_failed") {
    return `Subscription ${subscriptionId} ended after failed payments (cancellation_details.reason=payment_failed).`;
  }
  if (classification.kind === "involuntary" && classification.reason === "payment_disputed") {
    return `Subscription ${subscriptionId} ended after a dispute (cancellation_details.reason=payment_disputed).`;
  }
  if (classification.kind === "involuntary") {
    return `Subscription ${subscriptionId} was expired by Stripe test-mode retention (cancellation_details.reason=canceled_by_retention_policy).`;
  }
  if (classification.kind === "missing") {
    return `Subscription ${subscriptionId} has no cancellation_details.reason.`;
  }
  return `Subscription ${subscriptionId} has an unrecognized cancellation_details.reason (${classification.reason}).`;
}

function priceOf(item: unknown): Record<string, unknown> | null {
  if (!isRecord(item)) return null;
  if (isRecord(item.price)) return item.price;
  if (isRecord(item.plan)) return item.plan;
  return null;
}

function customerIdOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (isRecord(value)) return stringField(value.id);
  return null;
}

function stringField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function numberField(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
