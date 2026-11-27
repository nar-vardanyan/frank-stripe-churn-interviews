import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { flushDue, handleWebhook } from "../src/pipeline.js";
import { applyClaim } from "../src/store.js";
import { baseEnv, deletedEvent, makeHarness, NOW_MS, signed } from "./harness.js";

test("the default delay is one hour", () => {
  const env = baseEnv({
    RESEND_API_KEY: "re_test",
    EMAIL_PROVIDER: "resend",
    TEST_MODE: "false",
  });
  delete env.SEND_DELAY_SECONDS;
  assert.equal(loadConfig(env).sendDelaySeconds, 3600);
});

test("a cancellation waits out the delay, then sends once", async () => {
  const harness = makeHarness({ SEND_DELAY_SECONDS: "3600" });
  const event = await signed(deletedEvent());
  const queued = await handleWebhook(harness.deps, { ...event, publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal(queued.body.action, "queued");
  assert.equal(queued.body.sendAt, NOW_MS + 3600 * 1000);
  assert.equal(harness.sender.sent.length, 0);

  await flushDue(harness.deps, "http://127.0.0.1:8787");
  harness.setNow(NOW_MS + 3600 * 1000 - 1);
  await flushDue(harness.deps, "http://127.0.0.1:8787");
  assert.equal(harness.sender.sent.length, 0);

  harness.setNow(NOW_MS + 3600 * 1000);
  const due = await flushDue(harness.deps, "http://127.0.0.1:8787");
  assert.equal(due.sent, 1);
  assert.equal(harness.sender.sent.length, 1);

  const again = await flushDue(harness.deps, "http://127.0.0.1:8787");
  assert.equal(again.sent, 0);
  assert.equal(harness.sender.sent.length, 1);
  assert.equal((await harness.store.getBySubscription("sub_123"))?.status, "sent");
});

test("an in-flight claim is not sent a second time until the claim expires", () => {
  const pending = {
    subscriptionId: "sub_123",
    customerId: "cus_123",
    email: "casey@example.com",
    status: "pending" as const,
    sendAt: 1_000,
    createdAt: 0,
    cancellationMarker: "deleted:1",
    reactivated: false,
    claimUntil: null,
  };
  const first = applyClaim([pending], 1_000, 5_000);
  assert.equal(first.claimed.length, 1);
  assert.equal(first.claimed[0]?.status, "sending");
  const second = applyClaim(first.records, 1_000, 5_000);
  assert.equal(second.claimed.length, 0);
  const expired = applyClaim(first.records, 6_000, 5_000);
  assert.equal(expired.claimed.length, 1);
});
