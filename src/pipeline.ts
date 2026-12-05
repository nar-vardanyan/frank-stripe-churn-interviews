import type { AppConfig } from "./config.js";
import type { EmailSender } from "./email.js";
import { buildParticipantContext, type FrankClient } from "./frank.js";
import { buildOptOutUrl } from "./optout.js";
import {
  HttpStatusError,
  parseStripeEvent,
  readSubscription,
  resolvePlan,
  tenureDays,
  verifyStripeSignature,
  type StripeClient,
  type StripeEvent,
} from "./stripe.js";
import type { Store } from "./store.js";
import { greetingName, renderEmail, type TemplateVars } from "./template.js";

export interface Deps {
  config: AppConfig;
  store: Store;
  stripe: StripeClient;
  frank: FrankClient;
  email: EmailSender;
  template: string;
  now: () => number;
  log: (message: string) => void;
}

export interface HandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export async function handleWebhook(
  deps: Deps,
  input: { rawBody: string; signature: string | null; publicBaseUrl: string },
): Promise<HandlerResult> {
  const verified = await verifyStripeSignature({
    payload: input.rawBody,
    header: input.signature,
    secret: deps.config.stripeWebhookSecret,
    nowSeconds: Math.floor(deps.now() / 1000),
    toleranceSeconds: deps.config.stripeToleranceSeconds,
  });
  if (!verified.ok) {
    deps.log(`Rejected webhook signature (${verified.reason}).`);
    return { status: 400, body: { ok: false, error: verified.reason } };
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(input.rawBody) as StripeEvent;
  } catch {
    return { status: 400, body: { ok: false, error: "invalid_json" } };
  }

  const action = parseStripeEvent(event, deps.config);
  deps.log(`Webhook ${event.id ?? "unknown"} ${event.type ?? "unknown"} -> ${action.type}.`);
  if (action.type === "ignore") {
    if (action.detail) deps.log(`No interview invite. ${action.detail}`);
    return {
      status: 200,
      body: {
        ok: true,
        action: "ignored",
        reason: action.reason,
        ...(action.cancellationReason !== undefined ? { cancellationReason: action.cancellationReason } : {}),
      },
    };
  }
  if (action.type === "reactivate") {
    await deps.store.reactivate(action.subscriptionId);
    deps.log(`Cleared a pending invite for subscription ${action.subscriptionId}.`);
    return { status: 200, body: { ok: true, action: "reactivated" } };
  }

  if (deps.config.excludeCustomerIds.includes(action.customerId)) {
    deps.log(`Excluded customer ${action.customerId}.`);
    return { status: 200, body: { ok: true, action: "excluded" } };
  }
  if (await deps.store.isOptedOut(action.customerId)) {
    deps.log(`Customer ${action.customerId} opted out.`);
    return { status: 200, body: { ok: true, action: "opted_out" } };
  }

  let customer;
  try {
    customer = await deps.stripe.getCustomer(action.customerId);
  } catch (error) {
    return stripeFailure(deps, error);
  }

  const email = resolveEmail(deps, action.customerId, customer.email);
  if (!email) {
    deps.log(`No email for ${action.customerId}. Nothing to send.`);
    return { status: 200, body: { ok: true, action: "no_email" } };
  }
  if (deps.config.excludeEmails.includes(email.toLowerCase())) {
    deps.log(`Excluded email for customer ${action.customerId}.`);
    return { status: 200, body: { ok: true, action: "excluded" } };
  }

  const now = deps.now();
  const sendAt = now + deps.config.sendDelaySeconds * 1000;
  const decision = await deps.store.schedule({
    subscriptionId: action.subscriptionId,
    customerId: action.customerId,
    email,
    sendAt,
    createdAt: now,
    cancellationMarker: action.marker,
  });
  if (decision === "opted_out") {
    return { status: 200, body: { ok: true, action: "opted_out" } };
  }

  const flushed = await flushDue(deps, input.publicBaseUrl);
  if (flushed.failed > 0) {
    return { status: 500, body: { ok: false, error: "send_failed", sent: flushed.sent } };
  }
  if (decision === "duplicate") {
    return { status: 200, body: { ok: true, action: "duplicate", sent: flushed.sent } };
  }
  if (flushed.sent > 0) {
    return { status: 200, body: { ok: true, action: "sent", sent: flushed.sent } };
  }
  deps.log(`Queued ${action.subscriptionId} until ${new Date(sendAt).toISOString()}.`);
  return { status: 200, body: { ok: true, action: "queued", sendAt } };
}

export async function flushDue(deps: Deps, publicBaseUrl: string): Promise<{ sent: number; failed: number }> {
  const due = await deps.store.claimDue(deps.now());
  let sent = 0;
  let failed = 0;
  for (const record of due) {
    try {
      const outcome = await deliver(deps, record.subscriptionId, record.customerId, record.email, publicBaseUrl);
      if (outcome === "sent") {
        await deps.store.markSent(record.subscriptionId);
        sent += 1;
      } else {
        await deps.store.markSkipped(record.subscriptionId);
      }
    } catch (error) {
      failed += 1;
      await deps.store.releaseClaim(record.subscriptionId);
      deps.log(`Send failed for ${record.customerId}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  return { sent, failed };
}

async function deliver(
  deps: Deps,
  subscriptionId: string,
  customerId: string,
  email: string,
  publicBaseUrl: string,
): Promise<"sent" | "skipped"> {
  const facts = await loadFacts(deps, subscriptionId);
  const plan = await resolvePlan(deps.stripe, facts);
  const customer = await deps.stripe.getCustomer(customerId);
  const nowSeconds = Math.floor(deps.now() / 1000);
  const context = buildParticipantContext({
    plan,
    tenureDays: tenureDays(facts.startDate, facts.canceledAt, nowSeconds),
    reason: facts.reason,
    feedback: facts.feedback,
    comment: facts.comment,
  });
  const prepared = await deps.frank.prepareInvite({
    email,
    name: customer.name,
    context,
  });
  assertHttpUrl(prepared.interviewUrl);
  if (deps.config.testMode) {
    deps.log(
      prepared.contextAttached
        ? `Frank context attached for ${customerId}.`
        : `Frank API key not set. Sending the plain interview link for ${customerId}.`,
    );
  }
  const optOutUrl = await buildOptOutUrl(publicBaseUrl || deps.config.publicBaseUrl, deps.config.optOutSecret, customerId);
  const vars: TemplateVars = {
    greeting: greetingName(customer.name),
    founder_name: deps.config.founderName,
    product_name: deps.config.productName,
    interview_url: prepared.interviewUrl,
    opt_out_url: optOutUrl,
    plan_name: plan ?? "",
    customer_email: email,
  };
  const rendered = renderEmail(deps.template, vars);
  await deps.email.send({ to: email, subject: rendered.subject, text: rendered.text });
  deps.log(`Email handed to ${deps.config.emailProvider} for ${customerId}.`);
  return "sent";
}

async function loadFacts(deps: Deps, subscriptionId: string) {
  try {
    return readSubscription(await deps.stripe.getSubscription(subscriptionId));
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) {
      deps.log(`Subscription ${subscriptionId} is gone. Sending the invite without plan or cancel details.`);
      return readSubscription({});
    }
    throw error;
  }
}

function resolveEmail(deps: Deps, customerId: string, email: string | null): string | null {
  const trimmed = email?.trim() ?? "";
  if (trimmed) return trimmed;
  if (deps.config.testMode && deps.config.emailProvider === "log") {
    deps.log(
      `Test mode: customer ${customerId} has no email. The default Stripe CLI fixture does not set one. Logging the message to ${deps.config.testModeEmail}. Override with stripe trigger --override customer:email=you@example.com.`,
    );
    return deps.config.testModeEmail;
  }
  return null;
}

function assertHttpUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Frank returned an interview link that is not a URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Frank returned an interview link that is not http or https.");
  }
}

function stripeFailure(deps: Deps, error: unknown): HandlerResult {
  const message = error instanceof Error ? error.message : "Stripe request failed.";
  deps.log(message);
  return { status: 500, body: { ok: false, error: "stripe_unavailable" } };
}
