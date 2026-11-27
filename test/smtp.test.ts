import assert from "node:assert/strict";
import test from "node:test";
import { runSmtp, type SmtpIO } from "../src/smtp-protocol.js";

test("SMTP sends a plain-text message with AUTH and STARTTLS", async () => {
  const io = scripted([
    "220 ready",
    "250 AUTH LOGIN",
    "220 ready",
    "250 AUTH LOGIN",
    "334 VXNlcm5hbWU6",
    "334 UGFzc3dvcmQ6",
    "235 ok",
    "250 ok",
    "250 ok",
    "354 go ahead",
    "250 queued",
    "221 bye",
  ]);
  await runSmtp(io, {
    fromEmail: "ada@northwind.example",
    fromHeader: '"Ada Lovelace" <ada@northwind.example>',
    to: "casey@example.com",
    subject: "Can I ask why you canceled?",
    text: "Hi Casey,\n\nAda Lovelace here.\n",
    user: "ada",
    pass: "secret",
    startTls: true,
  });
  const sent = io.sent.join("");
  assert.match(sent, /STARTTLS/);
  assert.match(sent, /AUTH LOGIN/);
  assert.match(sent, /MAIL FROM:<ada@northwind.example>/);
  assert.match(sent, /RCPT TO:<casey@example.com>/);
  assert.match(sent, /Subject: Can I ask why you canceled\?/);
  assert.match(sent, /Ada Lovelace here\./);
  assert.equal(io.upgrades, 1);
});

function scripted(lines: string[]): SmtpIO & { sent: string[]; upgrades: number } {
  const queue = [...lines];
  const sent: string[] = [];
  let upgrades = 0;
  return {
    sent,
    get upgrades() {
      return upgrades;
    },
    async send(data: string) {
      sent.push(data);
    },
    async readLine() {
      const line = queue.shift();
      if (line == null) throw new Error("SMTP script ran out of replies.");
      return line;
    },
    async startTls() {
      upgrades += 1;
    },
  };
}
