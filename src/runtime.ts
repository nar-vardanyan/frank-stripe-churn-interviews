import type { AppConfig } from "./config.js";
import { formatFrom, LogSender, ResendSender, type EmailSender } from "./email.js";
import { createFrankClient } from "./frank.js";
import type { Deps } from "./pipeline.js";
import type { Store } from "./store.js";
import { StripeHttpClient } from "./stripe.js";

export function assembleDeps(options: {
  config: AppConfig;
  store: Store;
  email: EmailSender;
  template: string;
  now?: () => number;
  log?: (message: string) => void;
}): Deps {
  const { config } = options;
  return {
    config,
    store: options.store,
    stripe: new StripeHttpClient(config.stripeSecretKey, config.stripeApiBase),
    frank: createFrankClient(config),
    email: options.email,
    template: options.template,
    now: options.now ?? (() => Date.now()),
    log: options.log ?? ((message) => console.log(`[app] ${message}`)),
  };
}

export function senderFromConfig(
  config: AppConfig,
  smtpSend: ((email: { to: string; subject: string; text: string }) => Promise<void>) | null,
): EmailSender {
  const from = formatFrom(config.fromName, config.fromEmail);
  if (config.emailProvider === "log") return new LogSender(from);
  if (config.emailProvider === "resend") {
    if (!config.resendApiKey) throw new Error("RESEND_API_KEY is required when EMAIL_PROVIDER is resend.");
    return new ResendSender({ apiKey: config.resendApiKey, from, replyTo: config.replyTo });
  }
  if (!smtpSend) throw new Error("SMTP is not available in this runtime.");
  return { send: smtpSend };
}
