export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  secure: boolean;
}

export interface AppConfig {
  founderName: string;
  productName: string;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;
  stripeWebhookSecret: string;
  stripeSecretKey: string;
  stripeApiBase: string;
  stripeToleranceSeconds: number;
  sendDelaySeconds: number;
  inviteOnDeleted: boolean;
  inviteOnCancelAtPeriodEnd: boolean;
  inviteVoluntaryOnly: boolean;
  excludeEmails: string[];
  excludeCustomerIds: string[];
  frankInterviewUrl: string;
  frankApiKey: string | null;
  frankResearchId: string | null;
  frankApiBase: string;
  emailProvider: "log" | "resend" | "smtp";
  resendApiKey: string | null;
  smtp: SmtpConfig | null;
  optOutSecret: string | null;
  publicBaseUrl: string;
  testMode: boolean;
  testModeEmail: string;
  cronSecret: string | null;
}

export type EnvMap = Record<string, string | undefined>;

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function researchIdFromInterviewUrl(interviewUrl: string): string | null {
  try {
    const parsed = new URL(interviewUrl);
    const match = UUID_RE.exec(parsed.pathname);
    return match?.[0] ?? null;
  } catch {
    return null;
  }
}

export function loadConfig(env: EnvMap): AppConfig {
  const testMode = bool(env.TEST_MODE, false);
  const emailProvider = provider(env.EMAIL_PROVIDER, testMode);
  const founderName = required(env, "FOUNDER_NAME");
  const fromEmail = mailbox(required(env, "FROM_EMAIL"), "FROM_EMAIL");
  const frankInterviewUrl = httpUrl(required(env, "FRANK_INTERVIEW_URL"), "FRANK_INTERVIEW_URL");
  const frankApiKey = blankToNull(env.FRANK_API_KEY);
  const explicitResearchId = blankToNull(env.FRANK_RESEARCH_ID);
  const frankResearchId = explicitResearchId ?? researchIdFromInterviewUrl(frankInterviewUrl);
  if (frankApiKey && !frankResearchId) {
    throw new Error(
      "FRANK_API_KEY is set, but no research id was found. Paste a Frank interview link that contains the study UUID, or set FRANK_RESEARCH_ID.",
    );
  }
  if (explicitResearchId && !UUID_RE.test(explicitResearchId)) {
    throw new Error("FRANK_RESEARCH_ID must be a UUID.");
  }

  const smtp = readSmtp(env, emailProvider);
  const resendApiKey = blankToNull(env.RESEND_API_KEY);
  const replyTo = blankToNull(env.REPLY_TO);
  if (emailProvider === "resend" && !resendApiKey) {
    throw new Error("RESEND_API_KEY is required when EMAIL_PROVIDER is resend.");
  }

  return {
    founderName,
    productName: required(env, "PRODUCT_NAME"),
    fromEmail,
    fromName: blankToNull(env.FROM_NAME) ?? founderName,
    replyTo: replyTo ? mailbox(replyTo, "REPLY_TO") : null,
    stripeWebhookSecret: required(env, "STRIPE_WEBHOOK_SECRET"),
    stripeSecretKey: required(env, "STRIPE_SECRET_KEY"),
    stripeApiBase: (blankToNull(env.STRIPE_API_BASE) ?? "https://api.stripe.com").replace(/\/$/, ""),
    stripeToleranceSeconds: integer(env.STRIPE_TOLERANCE_SECONDS, 300, "STRIPE_TOLERANCE_SECONDS"),
    sendDelaySeconds: integer(env.SEND_DELAY_SECONDS, 3600, "SEND_DELAY_SECONDS"),
    inviteOnDeleted: bool(env.INVITE_ON_SUBSCRIPTION_DELETED, true),
    inviteOnCancelAtPeriodEnd: bool(env.INVITE_ON_CANCEL_AT_PERIOD_END, true),
    inviteVoluntaryOnly: bool(env.INVITE_VOLUNTARY_ONLY, true),
    excludeEmails: list(env.EXCLUDE_EMAILS).map((email) => email.toLowerCase()),
    excludeCustomerIds: list(env.EXCLUDE_CUSTOMER_IDS),
    frankInterviewUrl,
    frankApiKey,
    frankResearchId,
    frankApiBase: (blankToNull(env.FRANK_API_BASE) ?? "https://api.hifrank.ai").replace(/\/$/, ""),
    emailProvider,
    resendApiKey,
    smtp,
    optOutSecret: blankToNull(env.OPTOUT_SECRET),
    publicBaseUrl: (blankToNull(env.PUBLIC_BASE_URL) ?? "").replace(/\/$/, ""),
    testMode,
    testModeEmail: blankToNull(env.TEST_MODE_EMAIL) ?? "stripe-cli@example.com",
    cronSecret: blankToNull(env.CRON_SECRET),
  };
}

function readSmtp(env: EnvMap, emailProvider: AppConfig["emailProvider"]): SmtpConfig | null {
  const host = blankToNull(env.SMTP_HOST);
  const user = blankToNull(env.SMTP_USER);
  const pass = blankToNull(env.SMTP_PASS);
  const portRaw = blankToNull(env.SMTP_PORT);
  if (emailProvider !== "smtp") {
    if (!host) return null;
  }
  if (emailProvider === "smtp" && (!host || !user || !pass)) {
    throw new Error("SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS are required when EMAIL_PROVIDER is smtp.");
  }
  if (!host || !user || !pass) return null;
  return {
    host,
    port: integer(portRaw ?? undefined, 587, "SMTP_PORT"),
    user,
    pass,
    secure: bool(env.SMTP_SECURE, false),
  };
}

function provider(value: string | undefined, testMode: boolean): AppConfig["emailProvider"] {
  const raw = blankToNull(value) ?? (testMode ? "log" : "resend");
  if (raw === "log" || raw === "resend" || raw === "smtp") return raw;
  throw new Error("EMAIL_PROVIDER must be log, resend, or smtp.");
}

function required(env: EnvMap, key: string): string {
  const value = blankToNull(env[key]);
  if (!value) throw new Error(`Missing ${key}.`);
  return value;
}

function blankToNull(value: string | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  const raw = blankToNull(value);
  if (!raw) return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new Error(`Expected true or false, received "${raw}".`);
}

function integer(value: string | undefined, fallback: number, name: string): number {
  const raw = blankToNull(value);
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer.`);
  return Number(raw);
}

function list(value: string | undefined): string[] {
  const raw = blankToNull(value);
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function mailbox(value: string, name: string): string {
  if (!/^[^\s<>"]+@[^\s<>"]+$/.test(value)) throw new Error(`${name} must be an email address.`);
  return value;
}

function httpUrl(value: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an http or https URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be an http or https URL.`);
  }
  return value;
}
