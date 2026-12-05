import assert from "node:assert/strict";
import test from "node:test";
import { handleWebhook } from "../src/pipeline.js";
import { classifyCancellationReason } from "../src/stripe.js";
import { deletedEvent, makeHarness, periodEndEvent, signed } from "./harness.js";

test("cancellation_requested is voluntary and the other Stripe reasons are not", () => {
  assert.equal(classifyCancellationReason("cancellation_requested").kind, "voluntary");
  assert.equal(classifyCancellationReason("payment_failed").kind, "involuntary");
  assert.equal(classifyCancellationReason("payment_disputed").kind, "involuntary");
  assert.equal(classifyCancellationReason("canceled_by_retention_policy").kind, "involuntary");
  assert.equal(classifyCancellationReason(null).kind, "missing");
  assert.equal(classifyCancellationReason("some_future_reason").kind, "unknown");
});

test("a voluntary deletion sends one invite", async () => {
  const harness = makeHarness();
  const logs: string[] = [];
  harness.deps.log = (message) => logs.push(message);
  const result = await post(harness.deps, deletedEvent());
  assert.equal(result.body.action, "sent");
  assert.equal(harness.sender.sent.length, 1);
  assert.equal(logs.some((line) => line.startsWith("No interview invite.")), false);
});

test("payment_failed deletion is skipped and logged", async () => {
  await expectSkipped(deletedEvent(), "payment_failed", "involuntary_payment_failed");
});

test("payment_disputed deletion is skipped and logged", async () => {
  await expectSkipped(deletedEvent(), "payment_disputed", "involuntary_payment_disputed");
});

test("a deletion with no cancellation reason is skipped and logged", async () => {
  await expectSkipped(deletedEvent(), null, "missing_cancellation_reason");
  await expectSkipped(deletedEvent(), undefined, "missing_cancellation_reason");
});

test("cancel_at_period_end uses the same voluntary check", async () => {
  const voluntary = makeHarness();
  const sent = await post(voluntary.deps, withReason(periodEndEvent(), "cancellation_requested"));
  assert.equal(sent.body.action, "sent");
  assert.equal(voluntary.sender.sent.length, 1);

  await expectSkipped(periodEndEvent(), "payment_failed", "involuntary_payment_failed");
  await expectSkipped(periodEndEvent(), "payment_disputed", "involuntary_payment_disputed");
  await expectSkipped(periodEndEvent(), null, "missing_cancellation_reason");
});

test("an unrecognized reason and Stripe test-mode expiry are skipped", async () => {
  await expectSkipped(deletedEvent(), "some_future_reason", "unknown_cancellation_reason");
  await expectSkipped(deletedEvent(), "canceled_by_retention_policy", "retention_policy");
});

test("INVITE_VOLUNTARY_ONLY=false still invites a failed payment", async () => {
  const harness = makeHarness({ INVITE_VOLUNTARY_ONLY: "false" });
  const result = await post(harness.deps, withReason(deletedEvent(), "payment_failed"));
  assert.equal(result.body.action, "sent");
  assert.equal(harness.sender.sent.length, 1);
});

async function expectSkipped(base: string, reason: string | null | undefined, code: string): Promise<void> {
  const harness = makeHarness();
  const logs: string[] = [];
  harness.deps.log = (message) => logs.push(message);
  const result = await post(harness.deps, withReason(base, reason));
  assert.equal(result.status, 200);
  assert.equal(result.body.action, "ignored");
  assert.equal(result.body.reason, code);
  assert.equal(harness.sender.sent.length, 0);
  assert.equal(await harness.store.getBySubscription("sub_123"), null);
  const logged = logs.join("\n");
  assert.match(logged, /No interview invite/);
  if (reason) assert.match(logged, new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  else assert.match(logged, /no cancellation_details\.reason/);
}

function withReason(payload: string, reason: string | null | undefined): string {
  const event = JSON.parse(payload) as {
    data: { object: { cancellation_details?: unknown } };
  };
  if (reason === undefined) delete event.data.object.cancellation_details;
  else event.data.object.cancellation_details = { reason, feedback: null, comment: null };
  return JSON.stringify(event);
}

function post(deps: Parameters<typeof handleWebhook>[0], payload: string) {
  return signed(payload).then((event) =>
    handleWebhook(deps, { ...event, publicBaseUrl: "http://127.0.0.1:8787" }),
  );
}
