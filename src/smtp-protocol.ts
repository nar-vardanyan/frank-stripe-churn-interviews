export interface SmtpIO {
  send(data: string): Promise<void>;
  readLine(): Promise<string>;
  startTls(): Promise<void>;
}

export interface SmtpMessage {
  fromEmail: string;
  fromHeader: string;
  to: string;
  subject: string;
  text: string;
  user: string;
  pass: string;
  startTls: boolean;
}

export async function runSmtp(io: SmtpIO, message: SmtpMessage): Promise<void> {
  await expectCode(io, 220);
  await io.send("EHLO frank-churn.local\r\n");
  await readReply(io, 250);
  if (message.startTls) {
    await io.send("STARTTLS\r\n");
    await expectCode(io, 220);
    await io.startTls();
    await io.send("EHLO frank-churn.local\r\n");
    await readReply(io, 250);
  }
  await io.send("AUTH LOGIN\r\n");
  await expectCode(io, 334);
  await io.send(`${b64(message.user)}\r\n`);
  await expectCode(io, 334);
  await io.send(`${b64(message.pass)}\r\n`);
  await expectCode(io, 235);
  await io.send(`MAIL FROM:<${message.fromEmail}>\r\n`);
  await expectCode(io, 250);
  await io.send(`RCPT TO:<${message.to}>\r\n`);
  await expectCode(io, 250);
  await io.send("DATA\r\n");
  await expectCode(io, 354);
  await io.send(`${dotStuff(renderData(message))}\r\n.\r\n`);
  await expectCode(io, 250);
  await io.send("QUIT\r\n");
  await expectCode(io, 221);
}

function renderData(message: SmtpMessage): string {
  const headers = [
    `From: ${message.fromHeader}`,
    `To: ${message.to}`,
    `Subject: ${message.subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
  ];
  const body = message.text.replace(/\r?\n/g, "\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

function dotStuff(data: string): string {
  return data.replace(/(^|\r\n)\./g, "$1..");
}

async function expectCode(io: SmtpIO, expected: number): Promise<void> {
  await readReply(io, expected);
}

async function readReply(io: SmtpIO, expected: number): Promise<void> {
  let code = 0;
  let sawFinal = false;
  let last = "";
  while (!sawFinal) {
    const line = await io.readLine();
    last = line;
    const match = /^(\d{3})([ -])/.exec(line);
    if (!match?.[1] || !match[2]) throw new Error(`Unexpected SMTP reply: ${line}`);
    code = Number(match[1]);
    sawFinal = match[2] === " ";
  }
  if (code !== expected) throw new Error(`SMTP ${code}, expected ${expected}: ${last}`);
}

function b64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
