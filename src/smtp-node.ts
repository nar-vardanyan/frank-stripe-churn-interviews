import net from "node:net";
import tls from "node:tls";
import type { OutboundEmail } from "./email.js";
import type { SmtpConfig } from "./config.js";
import { runSmtp, type SmtpIO } from "./smtp-protocol.js";

export async function sendViaNodeSmtp(config: SmtpConfig, fromHeader: string, fromEmail: string, email: OutboundEmail): Promise<void> {
  const opened = config.secure
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port });
  opened.setTimeout(20_000);
  await waitForConnect(opened);
  const io = nodeIo(opened, config.host);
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
    opened.end();
    opened.destroy();
  }
}

function nodeIo(initial: net.Socket, host: string): SmtpIO {
  let socket: net.Socket = initial;
  let buffer = "";
  const queued: string[] = [];
  const waiters: Array<(line: string) => void> = [];

  const onData = (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else queued.push(line);
      newline = buffer.indexOf("\n");
    }
  };

  const attach = (sock: net.Socket) => {
    sock.setEncoding("utf8");
    sock.on("data", onData);
  };
  attach(socket);

  return {
    send(data: string) {
      return new Promise((resolve, reject) => {
        socket.write(data, (error) => (error ? reject(error) : resolve()));
      });
    },
    readLine() {
      const existing = queued.shift();
      if (existing != null) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        waiters.push(resolve);
        socket.once("error", reject);
        socket.once("close", () => reject(new Error("SMTP connection closed.")));
      });
    },
    async startTls() {
      socket.removeListener("data", onData);
      const secure = tls.connect({ socket, servername: host });
      await waitForConnect(secure);
      buffer = "";
      socket = secure;
      attach(secure);
    },
  };
}

function waitForConnect(socket: net.Socket): Promise<void> {
  if (socket instanceof tls.TLSSocket) {
    if (socket.authorized || socket.encrypted) {
      // still wait for secureConnect below when not yet ready
    }
  }
  return new Promise((resolve, reject) => {
    const done = () => {
      socket.off("error", reject);
      resolve();
    };
    socket.once("error", reject);
    if (socket instanceof tls.TLSSocket) socket.once("secureConnect", done);
    else socket.once("connect", done);
  });
}
