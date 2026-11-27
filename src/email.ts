export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  send(email: OutboundEmail): Promise<void>;
}

export function formatFrom(name: string, email: string): string {
  const safeEmail = assertMailbox(email);
  const safeName = name.replace(/[\r\n"]/g, "").trim();
  if (!safeName) return safeEmail;
  return `"${safeName}" <${safeEmail}>`;
}

export function assertMailbox(email: string): string {
  const trimmed = email.trim();
  if (!/^[^\s<>"]+@[^\s<>"]+$/.test(trimmed)) {
    throw new Error("Invalid email address.");
  }
  return trimmed;
}

export class LogSender implements EmailSender {
  constructor(
    private readonly from: string,
    private readonly write: (message: string) => void = (message) => console.log(message),
  ) {}

  async send(email: OutboundEmail): Promise<void> {
    this.write(
      [
        "----- churn interview email -----",
        `from: ${this.from}`,
        `to: ${email.to}`,
        `subject: ${email.subject}`,
        "",
        email.text.trimEnd(),
        "----- end email -----",
      ].join("\n"),
    );
  }
}

export class ResendSender implements EmailSender {
  constructor(
    private readonly options: {
      apiKey: string;
      from: string;
      replyTo: string | null;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async send(email: OutboundEmail): Promise<void> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: this.options.from,
        to: [assertMailbox(email.to)],
        subject: email.subject,
        text: email.text,
        ...(this.options.replyTo ? { reply_to: this.options.replyTo } : {}),
      }),
    });
    if (!response.ok) {
      throw new Error(`Resend rejected the email (${response.status}).`);
    }
  }
}
