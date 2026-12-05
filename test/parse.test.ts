import assert from "node:assert/strict";
import test from "node:test";
import { parseStripeEvent, readSubscription } from "../src/stripe.js";
import { periodEndEvent, reactivateEvent, subscriptionPayload } from "./harness.js";

const flags = { inviteOnDeleted: true, inviteOnCancelAtPeriodEnd: true, inviteVoluntaryOnly: true };

test("subscription.deleted is a cancellation", () => {
  const event = {
    id: "evt_1",
    type: "customer.subscription.deleted",
    created: 50,
    data: { object: subscriptionPayload() },
  };
  const action = parseStripeEvent(event, flags);
  assert.equal(action.type, "cancel");
  if (action.type === "cancel") {
    assert.equal(action.customerId, "cus_123");
    assert.equal(action.subscriptionId, "sub_123");
    assert.equal(action.marker, "deleted:1700000000");
  }
});

test("cancel_at_period_end flipping to true is a cancellation, and flipping back clears it", () => {
  const scheduled = parseStripeEvent(JSON.parse(periodEndEvent()), flags);
  assert.equal(scheduled.type, "cancel");
  const resumed = parseStripeEvent(JSON.parse(reactivateEvent()), flags);
  assert.equal(resumed.type, "reactivate");
});

test("a metadata-only subscription update is ignored", () => {
  const action = parseStripeEvent(
    {
      type: "customer.subscription.updated",
      data: {
        object: { ...subscriptionPayload(), metadata: { foo: "bar" } },
        previous_attributes: { metadata: { foo: null } },
      },
    },
    flags,
  );
  assert.deepEqual(action, { type: "ignore", reason: "cancel_flag_unchanged" });
});

test("cancellation_details are read from the subscription", () => {
  const facts = readSubscription(subscriptionPayload());
  assert.equal(facts.planNickname, "Pro");
  assert.equal(facts.reason, "cancellation_requested");
  assert.equal(facts.feedback, "too_expensive");
  assert.equal(facts.comment, "Not using it.");
  assert.equal(facts.startDate, 1_700_000_000 - 30 * 86400);
});
