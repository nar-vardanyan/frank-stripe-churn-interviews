# Changelog

## Unreleased

- Interview invites go only to customers who chose to cancel. Stripe sets `cancellation_details.reason` to `cancellation_requested` for a cancel from the API, the Dashboard, or the customer portal. `payment_failed` and `payment_disputed` are skipped and logged, and so are a missing reason, an unrecognized reason, and `canceled_by_retention_policy` (Stripe expiring a test-mode subscription). The same check applies when `cancel_at_period_end` flips to true. Set `INVITE_VOLUNTARY_ONLY=false` to invite every cancellation.
