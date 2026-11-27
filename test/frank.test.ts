import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import {
  ApiFrankClient,
  LinkFrankClient,
  buildParticipantContext,
  createFrankClient,
} from "../src/frank.js";
import { baseEnv, INTERVIEW_URL, RESEARCH_ID } from "./harness.js";

test("the API client attaches context and does not add URL parameters", async () => {
  let called = "";
  let body = "";
  const client = new ApiFrankClient({
    apiKey: "frank_sk_test",
    researchId: RESEARCH_ID,
    interviewUrl: INTERVIEW_URL,
    baseUrl: "https://api.hifrank.ai",
    fetchImpl: async (url, init) => {
      called = String(url);
      body = String(init?.body ?? "");
      return new Response(JSON.stringify({ hasContext: true }), { status: 200 });
    },
  });
  const prepared = await client.prepareInvite({
    email: "casey@example.com",
    name: "Casey Lee",
    context: "Plan: Pro\nTenure: 30 days",
  });
  assert.equal(prepared.interviewUrl, INTERVIEW_URL);
  assert.equal(prepared.contextAttached, true);
  assert.equal(called, `https://api.hifrank.ai/v1/researches/${RESEARCH_ID}/participants`);
  assert.match(body, /Plan: Pro/);
  assert.doesNotMatch(prepared.interviewUrl, /\?/);
});

test("without an API key the adapter sends the plain link and skips context", async () => {
  const config = loadConfig(baseEnv({ FRANK_API_KEY: "" }));
  const client = createFrankClient(config);
  assert.ok(client instanceof LinkFrankClient);
  const prepared = await client.prepareInvite({
    email: "casey@example.com",
    name: "Casey",
    context: "Plan: Pro",
  });
  assert.equal(prepared.interviewUrl, INTERVIEW_URL);
  assert.equal(prepared.contextAttached, false);
});

test("participant context keeps plan, tenure, and the cancel reason inside 1000 characters", () => {
  const context = buildParticipantContext({
    plan: "Pro",
    tenureDays: 30,
    reason: "cancellation_requested",
    feedback: "too_expensive",
    comment: "x".repeat(2000),
  });
  assert.equal(context.length, 1000);
  assert.match(context, /^This person just canceled their subscription\./);
  assert.match(context, /Plan: Pro/);
  assert.match(context, /Tenure: 30 days/);
  assert.match(context, /Stripe cancellation reason: cancellation_requested/);
  assert.doesNotMatch(context, /\u2014/);
});
