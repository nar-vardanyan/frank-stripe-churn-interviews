import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { handleWebhook } from "../src/pipeline.js";
import { verifyStripeSignature } from "../src/stripe.js";
import { deletedEvent, makeHarness, NOW_MS, SECRET, signed } from "./harness.js";

test("accepts a Stripe signature and rejects tampering, a bad secret, and an old timestamp", async () => {
  const payload = deletedEvent();
  const timestamp = 1_700_000_000;
  const header = sign(payload, timestamp, SECRET);

  const ok = await verifyStripeSignature({
    payload,
    header,
    secret: SECRET,
    nowSeconds: timestamp,
    toleranceSeconds: 300,
  });
  assert.equal(ok.ok, true);

  const tampered = await verifyStripeSignature({
    payload: `${payload} `,
    header,
    secret: SECRET,
    nowSeconds: timestamp,
    toleranceSeconds: 300,
  });
  assert.deepEqual(tampered, { ok: false, reason: "signature_mismatch" });

  const wrongSecret = await verifyStripeSignature({
    payload,
    header,
    secret: "whsec_other",
    nowSeconds: timestamp,
    toleranceSeconds: 300,
  });
  assert.deepEqual(wrongSecret, { ok: false, reason: "signature_mismatch" });

  const stale = await verifyStripeSignature({
    payload,
    header,
    secret: SECRET,
    nowSeconds: timestamp + 301,
    toleranceSeconds: 300,
  });
  assert.deepEqual(stale, { ok: false, reason: "timestamp_out_of_tolerance" });

  const missing = await verifyStripeSignature({
    payload,
    header: null,
    secret: SECRET,
    nowSeconds: timestamp,
    toleranceSeconds: 300,
  });
  assert.deepEqual(missing, { ok: false, reason: "missing_signature" });
});

test("accepts any current v1 signature so a rotated webhook secret still verifies", async () => {
  const payload = '{"id":"evt_rotate"}';
  const timestamp = 1_700_000_000;
  const current = sign(payload, timestamp, SECRET).split("v1=")[1];
  const header = `t=${timestamp},v1=deadbeef,v1=${current}`;
  const result = await verifyStripeSignature({
    payload,
    header,
    secret: SECRET,
    nowSeconds: timestamp,
    toleranceSeconds: 300,
  });
  assert.equal(result.ok, true);
});

test("a bad signature is a 400 and does not store or email anything", async () => {
  const harness = makeHarness();
  const payload = deletedEvent();
  const result = await handleWebhook(harness.deps, {
    rawBody: payload,
    signature: "t=1700000000,v1=00",
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(result.status, 400);
  assert.equal(result.body.error, "signature_mismatch");
  assert.equal(harness.sender.sent.length, 0);
  assert.equal(harness.stripe.calls, 0);
  assert.equal(await harness.store.getBySubscription("sub_123"), null);
});

test("the webhook handler accepts a signature built like the Stripe CLI", async () => {
  const harness = makeHarness();
  const payload = deletedEvent();
  const signedEvent = await signed(payload);
  const result = await handleWebhook(harness.deps, { ...signedEvent, publicBaseUrl: "http://127.0.0.1:8787" });
  assert.equal(result.status, 200);
  assert.equal(result.body.action, "sent");
  assert.equal(harness.sender.sent.length, 1);
  assert.equal(Math.floor(NOW_MS / 1000), 1_700_000_000);
});

function sign(payload: string, timestamp: number, secret: string): string {
  const hex = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${hex}`;
}
