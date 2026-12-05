# Frank Churn Interviews for Stripe

Automatic churn interviews for Stripe subscriptions. A small Cloudflare Worker that handles the Stripe `customer.subscription.deleted` webhook (and `cancel_at_period_end`), waits an hour, and emails the customer a short voice interview link when they chose to cancel. It is a follow-up to the Stripe cancellation survey: Stripe tells you which reason they picked, the interview tells you why.

When someone cancels a subscription on purpose, this app emails them a short note from you and a link to a 10 minute voice interview with [Frank](https://www.hifrank.ai/?utm_source=github&utm_medium=stripe-churn-app&utm_campaign=churn-interviews). Frank is an AI interviewer: they talk when they have a minute, and you read the transcript later. You do not have to schedule a call. A failed payment or a dispute does not get that email.

This is an independent open source app. It is not affiliated with Stripe, and it is not a Stripe product.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nar-vardanyan/frank-stripe-churn-interviews)

The button deploys the default branch of this repository. The repository has to be public for other people to use the button. You can also deploy from your own machine with Wrangler. Steps for both are below.

## How it works

```mermaid
sequenceDiagram
  participant Stripe
  participant App
  participant Frank
  participant Customer
  Stripe->>App: customer.subscription.deleted
  App->>App: Check signature, voluntary cancel, opt-out, and duplicate
  Note over App: Wait, default 1 hour
  App->>Frank: Attach plan, tenure, and cancel reason
  App->>Customer: Email the interview link
  Customer->>Frank: 10 minute voice interview
```

1. Stripe sends `customer.subscription.deleted`. If you leave the option on, it also sends `customer.subscription.updated` when `cancel_at_period_end` flips to true.
2. The app checks the webhook signature. It invites only when `cancellation_details.reason` is `cancellation_requested`. Failed payments, disputes, a missing reason, and anyone on your exclude list or opt-out list are skipped. A cancellation already queued or emailed is skipped too.
3. It waits. The default is 1 hour (`SEND_DELAY_SECONDS=3600`). A cron run every minute sends whatever is due, so a 1 hour delay goes out between 60 and 61 minutes. Set the delay to `0` and the webhook sends during the request.
4. At send time it reads the customer and subscription from Stripe. It does not keep the plan or the cancellation comment in its own database.
5. It tells Frank who the person is, then emails your plain-text note with the study link.

If they turn cancellation off before the email goes out, the pending invite is dropped. If the email already went out and they later subscribe and cancel again, they can get one new invite. One cancellation produces one email, even when Stripe sends both the "cancels at period end" event and the later delete event.

## Who gets an invite

Only a customer who chose to leave. Stripe records that on the subscription as `cancellation_details.reason`. The values are from the [Subscription object](https://docs.stripe.com/api/subscriptions/object).

| `cancellation_details.reason` | What Stripe means | Invite |
| --- | --- | --- |
| `cancellation_requested` | Canceled through the API, the Dashboard, or the customer portal | Yes |
| `payment_failed` | Canceled automatically after payment retries failed | No, logged |
| `payment_disputed` | Canceled automatically because a dispute was opened | No, logged |
| `canceled_by_retention_policy` | Stripe expired a test-mode subscription | No, logged |
| missing, or any other value | Stripe did not say the customer asked to cancel | No, logged |

The same table applies to `customer.subscription.deleted` and to `customer.subscription.updated` when `cancel_at_period_end` flips to true. A dispute can set that flag too, so the update path checks the reason before queueing an email.

A skipped event is logged with the Stripe reason, for example `cancellation_details.reason=payment_failed`, and nothing is stored. Webhook responses use `ignored` with `involuntary_payment_failed`, `involuntary_payment_disputed`, `retention_policy`, `missing_cancellation_reason`, or `unknown_cancellation_reason`.

`INVITE_VOLUNTARY_ONLY` defaults to `true`. Set it to `false` only if you also want an interview after a failed payment, a dispute, or an event with no reason.

`stripe trigger customer.subscription.deleted` deletes the fixture subscription through the API, so Stripe sets `cancellation_requested` and an invite is sent. An event you build yourself with no `cancellation_details.reason` is skipped. `npm run demo` includes `cancellation_requested` so the logged email still appears.

## Frank

The app uses Frank's public REST API with a secret key. That is the server-side path documented in [Frank's API guide](https://www.hifrank.ai/docs/frank-public-api-developer-guide).

When an invite is due, the app calls:

```http
PUT https://api.hifrank.ai/v1/researches/{researchId}/participants
Authorization: Bearer frank_sk_live_...

{
  "email": "casey@example.com",
  "name": "Casey Lee",
  "context": "Plan: Pro\nTenure: 30 days\nStripe cancellation reason: cancellation_requested"
}
```

Frank stores that note against the email. When the person starts the interview and enters the same email, the interviewer sees the note and the person does not. The email itself contains the study's public interview link, unchanged. Frank's docs do not describe query parameters for plan, tenure, or cancellation reason, so this app does not add any. The website widget docs also say Frank does not read the page URL or UTM parameters.

The research id is taken from `FRANK_RESEARCH_ID`, or from a UUID in `FRANK_INTERVIEW_URL` (the usual link looks like `https://app.hifrank.ai/research/{uuid}`).

Why this path, and not the others:

- The REST API is built for a server. You create a key under API keys in Frank and send it as a bearer token. No browser login.
- The MCP server at `https://api.hifrank.ai/mcp` is for interactive assistants (ChatGPT, Claude, and others). It uses OAuth 2.1 with PKCE and has no API key. A webhook handler cannot complete that login, and clients that require dynamic client registration cannot connect yet. The tool list (`create_research`, `publish_research`, `list_interviews`, embeds, and so on) is the same product, but it is the wrong shape for an unattended worker.
- This app does not create or publish the study. Publishing spends Frank credits, so you publish once in Frank and paste the link.

`FrankClient.prepareInvite()` is the adapter. `ApiFrankClient` is what runs when `FRANK_API_KEY` is set. `LinkFrankClient` is the fallback when it is not: local test mode can still log the email, and the link is sent with no query string and no context. A future Frank call that returns its own link can replace either class without touching Stripe or the template.

What would make this smoother on Frank's side:

- Include the public interview URL on the research object, so the link does not have to be pasted separately.
- Return a per-person interview URL from the participants API. Today the note is matched to the email the person types. If they type a different email, Frank never sees the plan or the cancel reason.
- Document query parameters if a link should carry context without an API call. They are not documented today.

## Set up in about five minutes

You need a Frank account, a Stripe account, and either Resend or an SMTP server.

1. In Frank, create one churn study, set the length to 10 minutes, and publish it. Copy the interview link. Create an API key (Frank shows it once).
2. Click **Deploy to Cloudflare** above. When it asks, paste `FRANK_INTERVIEW_URL`, `FRANK_API_KEY`, `FOUNDER_NAME`, `PRODUCT_NAME`, `FROM_EMAIL`, `RESEND_API_KEY`, `OPTOUT_SECRET`, and `CRON_SECRET`. For `STRIPE_WEBHOOK_SECRET`, paste `whsec_replace_me` for now. Generate the two random secrets with `openssl rand -hex 32`.
3. Open the worker URL Cloudflare gives you (`https://frank-churn-interviews.<account>.workers.dev`). In Stripe, add an endpoint for `https://<that-host>/webhook`. Subscribe to `customer.subscription.deleted` and `customer.subscription.updated`. Copy the signing secret.
4. Put the real signing secret on the worker, and set the public URL used in opt-out links:

   ```bash
   npx wrangler secret put STRIPE_WEBHOOK_SECRET
   npx wrangler secret put PUBLIC_BASE_URL
   ```

   `PUBLIC_BASE_URL` is the worker origin with no path, for example `https://frank-churn-interviews.<account>.workers.dev`.
5. Cancel a test subscription. The customer gets the email after the delay. In Frank, open the study to read the interview.

The editable email is `emails/churn.txt`. Change it and deploy again.

### Deploy from the CLI instead of the button

```bash
git clone https://github.com/nar-vardanyan/frank-stripe-churn-interviews.git
cd frank-stripe-churn-interviews
npm install
npx wrangler login
npx wrangler deploy
```

Wrangler reads `wrangler.jsonc`, creates the `ChurnStore` Durable Object, and uploads the worker. Then set the same secrets as in step 2. Non-secret defaults live in `wrangler.jsonc`: delay, which Stripe events to honor, and `EMAIL_PROVIDER=resend`.

To use SMTP instead of Resend, set `EMAIL_PROVIDER=smtp` and the `SMTP_*` secrets. Port 587 uses STARTTLS. Port 465 with `SMTP_SECURE=true` uses implicit TLS.

## Try it with the Stripe CLI

`stripe trigger customer.subscription.deleted` creates a fixture customer with no email address. With `EMAIL_PROVIDER=log`, test mode still renders the message and logs it to `stripe-cli@example.com`, and it says so in the log. It will not send that stand-in address through Resend or SMTP. To use a real address:

```bash
cp .env.example .env
# Put your Stripe test secret key in STRIPE_SECRET_KEY.
# Leave FRANK_API_KEY empty if you only want the plain link in the log.
npm install
npm run dev
```

In another terminal:

```bash
stripe listen --forward-to localhost:8787/webhook
```

Copy the `whsec_` value into `.env` as `STRIPE_WEBHOOK_SECRET`, restart `npm run dev`, then:

```bash
stripe trigger customer.subscription.deleted \
  --override customer:email=casey@example.com \
  --override customer:name="Casey Lee"
```

The dev server checks the signature, fetches the customer from Stripe, and prints the email. `.env.example` sets `TEST_MODE=true`, `SEND_DELAY_SECONDS=0`, and `EMAIL_PROVIDER=log`, so you do not wait an hour and nothing is delivered to a mailbox.

`stripe trigger customer.subscription.updated` only changes metadata. It does not set `cancel_at_period_end`, so the app ignores it. To exercise that path, cancel at period end in the Dashboard or with `stripe subscriptions update sub_... -d cancel_at_period_end=true`.

You can replay the same path without the Stripe CLI:

```bash
npm run demo
```

That starts the app, posts a signed `customer.subscription.deleted` webhook, logs the email, and posts the same webhook again to show the duplicate is ignored.

Local dev stores data in memory. Restarting the process clears it. Production uses the Cloudflare Durable Object created at deploy time.

## Configuration

| Name | Required | Default | Purpose |
| --- | --- | --- | --- |
| `STRIPE_WEBHOOK_SECRET` | yes | | Webhook signing secret |
| `STRIPE_SECRET_KEY` | yes | | Read customer and subscription |
| `FRANK_INTERVIEW_URL` | yes | | Public link of the published study |
| `FRANK_API_KEY` | for context | | Frank secret key. Without it, the email still goes out with the plain link |
| `FRANK_RESEARCH_ID` | if the link has no UUID | parsed from the link | Study id for the participants API |
| `FOUNDER_NAME` | yes | | Signs the email |
| `PRODUCT_NAME` | yes | | Product name in the email |
| `FROM_EMAIL` | yes | | From address |
| `RESEND_API_KEY` | when provider is resend | | Resend API key |
| `SEND_DELAY_SECONDS` | no | `3600` | Wait before sending. `0` sends in the webhook request |
| `INVITE_ON_SUBSCRIPTION_DELETED` | no | `true` | Honor `customer.subscription.deleted` |
| `INVITE_ON_CANCEL_AT_PERIOD_END` | no | `true` | Honor the cancel-at-period-end flip |
| `INVITE_VOLUNTARY_ONLY` | no | `true` | Invite only when Stripe's reason is `cancellation_requested` |
| `EMAIL_PROVIDER` | no | `resend` (`log` if `TEST_MODE=true` and this is unset) | `resend`, `smtp`, or `log` |
| `EXCLUDE_EMAILS` | no | empty | Comma-separated emails to skip |
| `EXCLUDE_CUSTOMER_IDS` | no | empty | Comma-separated `cus_` ids to skip |
| `OPTOUT_SECRET` | for opt-out links | | HMAC key for `/opt-out` |
| `PUBLIC_BASE_URL` | for opt-out links from cron | request origin on the webhook | Origin used in the opt-out link |
| `CRON_SECRET` | for admin routes | | Bearer token for flush and delete |
| `TEST_MODE` | no | `false` | Log stand-in behavior for the Stripe CLI fixture |
| `STRIPE_TOLERANCE_SECONDS` | no | `300` | How far the webhook timestamp may drift |

SMTP settings, when `EMAIL_PROVIDER=smtp`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`.

Copy `.dev.vars.example` for the names the Cloudflare deploy button prompts for, and `.env.example` for local dev.

### Email template

Edit `emails/churn.txt`. Lines at the top that start with `#` are notes and are not sent. The first line is `Subject: ...`. Placeholders:

- `{{greeting}}` becomes the customer's first name, or `there`
- `{{founder_name}}`
- `{{product_name}}`
- `{{interview_url}}`
- `{{opt_out_url}}` (the line is removed when opt-out is not configured)
- `{{plan_name}}`
- `{{customer_email}}`

### Opt-out and exclude list

`EXCLUDE_EMAILS` and `EXCLUDE_CUSTOMER_IDS` are checked before anything is stored.

If `OPTOUT_SECRET` and `PUBLIC_BASE_URL` are set, the email includes a link to `GET /opt-out`. That marks the Stripe customer id so later cancellations do not send. A pending invite is canceled too.

## Privacy

For each cancellation the database stores:

- Stripe customer id
- Stripe subscription id (so one cancellation is emailed once, and a different subscription can still send)
- email address
- send status: `pending`, `sending`, `sent`, `skipped`, or `opted_out`
- when to send, when the row was created, and a short marker such as `deleted:<unix time>`
- whether they undid the cancel after an email had already gone out
- an opt-out flag, if they opted out

It does not store the plan name, tenure, card data, or the cancellation comment. Those are read from Stripe at send time and, when the Frank API key is set, passed to Frank as the private participant note. Interview answers stay in your Frank account, not in this app.

To delete what this app stored:

```bash
curl -X POST "$PUBLIC_BASE_URL/privacy/delete" \
  -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"customerId":"cus_123"}'
```

Delete every row:

```bash
curl -X POST "$PUBLIC_BASE_URL/privacy/delete" \
  -H "Authorization: Bearer $CRON_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"all":true}'
```

Frank keeps the participant note in your Frank account. Remove one person with the Frank dashboard, or:

```bash
curl -X DELETE "https://api.hifrank.ai/v1/researches/$FRANK_RESEARCH_ID/participants" \
  -H "Authorization: Bearer $FRANK_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"person@example.com"}'
```

This app does not delete the Stripe customer. Stripe webhooks are retried by Stripe until they succeed. A duplicate delivery does not send a second email.

`POST /tasks/flush` with the same bearer token sends anything that is already due. The cron trigger does that every minute in production.

## FAQ

**Does this replace the Stripe customer portal cancellation reason?** No. Keep it on. The app reads `cancellation_details.feedback` and `cancellation_details.comment` at send time and passes them to Frank as a private note, so the interview can ask about the reason.

**Is this a cancel flow or a save-offer tool?** No. It runs after the cancellation and does not offer discounts or pauses.

**Which Stripe events does it need?** `customer.subscription.deleted` and `customer.subscription.updated`. The update is used only when `cancel_at_period_end` changes to true. Both events are invited only when `cancellation_details.reason` is `cancellation_requested`.

**Does a failed payment get an interview?** No. Someone whose card failed, or whose charge was disputed, did not choose to leave. Those events are skipped and the Stripe reason is written to the logs. A missing or unknown reason is skipped too. Set `INVITE_VOLUNTARY_ONLY=false` if you want an invite for every ending.

**Does it need the Stripe SDK?** No. The webhook signature is checked with WebCrypto HMAC-SHA256 in the Worker.

**What does Frank cost?** Frank's Free plan includes 225 signup credits plus 60 voice minutes a month, no card required. This app is free and MIT licensed.

## Guides

- [Stripe integration for churn interviews](https://nar-vardanyan.github.io/frank-mcp/stripe-integration-for-churn-interviews.html)
- [How to automatically interview customers who cancel in Stripe](https://nar-vardanyan.github.io/frank-mcp/how-to-automatically-interview-customers-who-cancel-in-stripe.html)
- [Stripe cancellation survey vs churn interview](https://nar-vardanyan.github.io/frank-mcp/stripe-cancellation-survey-vs-interview.html)
- [Set up churn interviews on Stripe webhooks](https://nar-vardanyan.github.io/frank-mcp/set-up-churn-interviews-on-stripe-webhooks.html)
- [Handle customer.subscription.deleted in a Cloudflare Worker](https://nar-vardanyan.github.io/frank-mcp/stripe-customer-subscription-deleted-webhook-cloudflare-worker.html)

## Development

```bash
npm install
npm test
npm run typecheck
npm run dev
npm run demo
```

Tests cover signature checks, idempotency, the delay, the template, and voluntary versus failed-payment, dispute, and missing-reason cancellations.

## License

MIT. See [LICENSE](LICENSE).

Powered by [Frank](https://www.hifrank.ai/?utm_source=github&utm_medium=stripe-churn-app&utm_campaign=churn-interviews).
