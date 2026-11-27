import { connect } from "cloudflare:sockets";
import type { SmtpConfig } from "./config.js";
import type { EmailSender, OutboundEmail } from "./email.js";
import { runSmtp, type SmtpIO } from "./smtp-protocol.js";

export function createWorkerSmtpSender(config: SmtpConfig, fromHeader: string, fromEmail: string): EmailSender {
  return {
    send(email: OutboundEmail) {
      return sendViaWorkerSmtp(config, fromHeader, fromEmail, email);
    },
  };
}

async function sendViaWorkerSmtp(config: SmtpConfig, fromHeader: string, fromEmail: string, email: OutboundEmail): Promise<void> {
  let socket = connect(
    { hostname: config.host, port: config.port },
    { secureTransport: config.secure ? "on" : "starttls", allowHalfOpen: false },
  );
  const io = workerIo(() => socket, (next) => {
    socket = next;
  });
  try {
    await runSmtp(io, {
      fromEmail,
      fromHeader,
      to: email.to,
      subject: email.subject,
      text: email.text,
      user: config.user,
      pass: config.pass,
      startTls: !config.secure,
    });
  } finally {
    try {
      await socket.close();
    } catch {
      // The server may already have closed the connection after QUIT.
    }
  }
}

function workerIo(current: () => Socket, replace: (socket: Socket) => void): SmtpIO {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;

  const bind = (socket: Socket) => {
    reader = socket.readable.getReader();
    writer = socket.writable.getWriter();
  };
  bind(current());

  return {
    async send(data: string) {
      if (!writer) throw new Error("SMTP socket is closed.");
      await writer.write(encoder.encode(data));
    },
    async readLine() {
      while (!buffer.includes("\n")) {
        if (!reader) throw new Error("SMTP socket is closed.");
        const { value, done } = await reader.read();
        if (done) throw new Error("SMTP connection closed.");
        buffer += decoder.decode(value, { stream: true });
      }
      const newline = buffer.indexOf("\n");
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      return line;
    },
    async startTls() {
      try {
        writer?.releaseLock();
        reader?.releaseLock();
      } catch {
        // Locks may already be released if the socket upgraded itself.
      }
      const upgraded = current().startTls();
      buffer = "";
      replace(upgraded);
      bind(upgraded);
    },
  };
}
