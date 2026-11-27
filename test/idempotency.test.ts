import assert from "node:assert/strict";
import test from "node:test";
import { handleWebhook } from "../src/pipeline.js";
import { deletedEvent, makeHarness, periodEndEvent, reactivateEvent, signed } from "./harness.js";

test("does not email the same cancellation twice", async () => {
  const harness = makeHarness();
  const event = await signed(deletedEvent());
  const first = await handleWebhook(harness.deps, { ...event, publicBaseUrl: "http://127.0.0.1:8787" });
  const second = await handleWebhook(harness.deps, { ...event, publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal(first.body.action, "sent");
  assert.equal(second.body.action, "duplicate");
  assert.equal(harness.sender.sent.length, 1);
  assert.equal((await harness.store.getBySubscription("sub_123"))?.status, "sent");
});

test("a scheduled cancel and the later deletion are one cancellation", async () => {
  const harness = makeHarness();
  const scheduled = await handleWebhook(harness.deps, {
    ...(await signed(periodEndEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  const deleted = await handleWebhook(harness.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(scheduled.body.action, "sent");
  assert.equal(deleted.body.action, "duplicate");
  assert.equal(harness.sender.sent.length, 1);
});

test("undoing a cancel before the email goes out drops the invite", async () => {
  const harness = makeHarness({ SEND_DELAY_SECONDS: "3600" });
  await handleWebhook(harness.deps, { ...(await signed(periodEndEvent())), publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal((await harness.store.getBySubscription("sub_123"))?.status, "pending");
  await handleWebhook(harness.deps, { ...(await signed(reactivateEvent())), publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal(await harness.store.getBySubscription("sub_123"), null);
  assert.equal(harness.sender.sent.length, 0);
});

test("after an invite was sent, a later cancellation can send again", async () => {
  const harness = makeHarness();
  await handleWebhook(harness.deps, { ...(await signed(periodEndEvent())), publicBaseUrl: "http://127.0.0.1:8787" });
  await handleWebhook(harness.deps, { ...(await signed(reactivateEvent())), publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal((await harness.store.getBySubscription("sub_123"))?.reactivated, true);
  const again = await handleWebhook(harness.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(again.body.action, "sent");
  assert.equal(harness.sender.sent.length, 2);
});

test("an exclude list and an opt-out both skip the invite", async () => {
  const excluded = makeHarness({ EXCLUDE_EMAILS: "Casey@Example.com" });
  const excludedResult = await handleWebhook(excluded.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(excludedResult.body.action, "excluded");
  assert.equal(excluded.sender.sent.length, 0);

  const opted = makeHarness();
  await opted.store.optOut("cus_123");
  const optedResult = await handleWebhook(opted.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(optedResult.body.action, "opted_out");
  assert.equal(opted.sender.sent.length, 0);
});

test("test mode still renders an email when the Stripe CLI fixture has no address", async () => {
  const harness = makeHarness();
  harness.stripe.customerEmail = null;
  const result = await handleWebhook(harness.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(result.body.action, "sent");
  assert.equal(harness.sender.sent[0]?.to, "stripe-cli@example.com");
});

test("a customer with no email is skipped outside test mode", async () => {
  const harness = makeHarness({ TEST_MODE: "false", EMAIL_PROVIDER: "log" });
  harness.stripe.customerEmail = null;
  const result = await handleWebhook(harness.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(result.body.action, "no_email");
  assert.equal(harness.sender.sent.length, 0);
  assert.equal(await harness.store.getBySubscription("sub_123"), null);
});

test("a failed send stays pending and the retry sends once", async () => {
  const harness = makeHarness();
  harness.sender.failTimes = 1;
  const event = await signed(deletedEvent());
  const failed = await handleWebhook(harness.deps, { ...event, publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal(failed.status, 500);
  assert.equal((await harness.store.getBySubscription("sub_123"))?.status, "pending");
  const retried = await handleWebhook(harness.deps, { ...event, publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal(retried.body.action, "duplicate");
  assert.equal(retried.body.sent, 1);
  assert.equal(harness.sender.sent.length, 1);
});
