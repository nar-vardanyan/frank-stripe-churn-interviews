import assert from "node:assert/strict";
import test from "node:test";
import { loadTemplateFromDisk } from "../src/load-template.js";
import { renderEmail } from "../src/template.js";
import { handleWebhook } from "../src/pipeline.js";
import { INTERVIEW_URL, deletedEvent, makeHarness, signed } from "./harness.js";

const vars = {
  greeting: "Casey",
  founder_name: "Sam Rivera",
  product_name: "Northwind",
  interview_url: INTERVIEW_URL,
  opt_out_url: "http://127.0.0.1:8787/opt-out?customer=cus_123&token=abc",
  plan_name: "Pro",
  customer_email: "casey@example.com",
};

test("the editable template is short, signed by the configured founder, and has no em dash", () => {
  const source = loadTemplateFromDisk();
  const rendered = renderEmail(source, vars);
  assert.equal(rendered.subject, "Can I ask why you canceled?");
  assert.match(rendered.text, /Hi Casey,/);
  assert.match(rendered.text, /Sam Rivera here, from Northwind/);
  assert.match(rendered.text, /Thank you,\nSam Rivera/);
  assert.equal(rendered.text.split("\n").find((line) => line.includes("app.hifrank.ai")), INTERVIEW_URL);
  assert.doesNotMatch(source, /\u2014|\u2013/);
  assert.doesNotMatch(rendered.text, /\u2014|\u2013/);
  assert.doesNotMatch(rendered.text, /seamless|unlock|boost|supercharge|guaranteed/i);
  assert.match(source, /^# /);
  assert.doesNotMatch(rendered.text, /^# /m);
});

test("a different founder name is what gets signed", () => {
  const rendered = renderEmail(loadTemplateFromDisk(), { ...vars, founder_name: "Jordan Lee" });
  assert.match(rendered.text, /Jordan Lee here, from Northwind/);
  assert.match(rendered.text, /Thank you,\nJordan Lee/);
  assert.doesNotMatch(rendered.text, /Sam Rivera/);
});

test("an empty opt-out link is left out of the email", () => {
  const rendered = renderEmail(loadTemplateFromDisk(), { ...vars, opt_out_url: "" });
  assert.doesNotMatch(rendered.text, /opt out/i);
});

test("the email the webhook sends uses the template and the plain Frank link", async () => {
  const harness = makeHarness();
  const result = await handleWebhook(harness.deps, {
    ...(await signed(deletedEvent())),
    publicBaseUrl: "http://127.0.0.1:8787",
  });
  assert.equal(result.body.action, "sent");
  const email = harness.sender.sent[0];
  assert.ok(email);
  assert.equal(email.subject, "Can I ask why you canceled?");
  assert.match(email.text, /Sam Rivera/);
  assert.equal(email.text.split("\n").find((line) => line.includes("app.hifrank.ai")), INTERVIEW_URL);
  const frank = JSON.parse(harness.frankBodies[0] ?? "{}") as { context?: string; email?: string };
  assert.equal(frank.email, "casey@example.com");
  assert.match(frank.context ?? "", /Plan: Pro/);
  assert.match(frank.context ?? "", /Tenure: 30 days/);
  assert.match(frank.context ?? "", /cancellation_requested/);
  assert.ok((frank.context ?? "").length <= 1000);
});
