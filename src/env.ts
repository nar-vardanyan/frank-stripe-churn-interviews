import type { DurableObjectNamespace } from "@cloudflare/workers-types";

export interface Env {
  CHURN_STORE: DurableObjectNamespace;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_API_BASE?: string;
  STRIPE_TOLERANCE_SECONDS?: string;
  SEND_DELAY_SECONDS?: string;
  INVITE_ON_SUBSCRIPTION_DELETED?: string;
  INVITE_ON_CANCEL_AT_PERIOD_END?: string;
  INVITE_VOLUNTARY_ONLY?: string;
  EXCLUDE_EMAILS?: string;
  EXCLUDE_CUSTOMER_IDS?: string;
  FRANK_INTERVIEW_URL?: string;
  FRANK_API_KEY?: string;
  FRANK_RESEARCH_ID?: string;
  FRANK_API_BASE?: string;
  FOUNDER_NAME?: string;
  PRODUCT_NAME?: string;
  FROM_EMAIL?: string;
  FROM_NAME?: string;
  REPLY_TO?: string;
  EMAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_SECURE?: string;
  OPTOUT_SECRET?: string;
  PUBLIC_BASE_URL?: string;
  TEST_MODE?: string;
  TEST_MODE_EMAIL?: string;
  CRON_SECRET?: string;
}
