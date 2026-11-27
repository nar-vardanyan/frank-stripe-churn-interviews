import { json, text } from "./http.js";
import { optOutTokenMatches } from "./optout.js";
import { flushDue, handleWebhook, type Deps } from "./pipeline.js";
import { timingSafeEqualString } from "./crypto.js";

export function createHandler(deps: Deps): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return text(
        200,
        "Frank Churn Interviews for Stripe\nThis service accepts Stripe webhooks at POST /webhook.\nIt is an independent app and is not affiliated with Stripe.\n",
      );
    }
    if (request.method === "POST" && url.pathname === "/webhook") {
      const rawBody = await request.text();
      const result = await handleWebhook(deps, {
        rawBody,
        signature: request.headers.get("stripe-signature"),
        publicBaseUrl: deps.config.publicBaseUrl || url.origin,
      });
      return json(result.status, result.body);
    }
    if (request.method === "GET" && url.pathname === "/opt-out") {
      return optOut(deps, url);
    }
    if (request.method === "POST" && url.pathname === "/tasks/flush") {
      if (!authorized(request, deps.config.cronSecret)) return text(401, "Unauthorized\n");
      const result = await flushDue(deps, deps.config.publicBaseUrl || url.origin);
      return json(result.failed > 0 ? 500 : 200, result);
    }
    if (request.method === "POST" && url.pathname === "/privacy/delete") {
      if (!authorized(request, deps.config.cronSecret)) return text(401, "Unauthorized\n");
      return deleteRecords(deps, request);
    }
    return text(404, "Not found\n");
  };
}

async function optOut(deps: Deps, url: URL): Promise<Response> {
  const customerId = url.searchParams.get("customer") ?? "";
  const token = url.searchParams.get("token") ?? "";
  if (!deps.config.optOutSecret || !customerId || !token) {
    return text(400, "This opt-out link is not valid.\n");
  }
  const matches = await optOutTokenMatches(deps.config.optOutSecret, customerId, token);
  if (!matches) return text(400, "This opt-out link is not valid.\n");
  await deps.store.optOut(customerId);
  deps.log(`Opt-out stored for ${customerId}.`);
  return text(200, "You are opted out. We will not email you about a cancellation interview.\n");
}

async function deleteRecords(deps: Deps, request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  if (!isRecord(body)) return json(400, { ok: false, error: "invalid_json" });
  if (body.all === true) {
    await deps.store.deleteAll();
    deps.log("Deleted every stored churn record.");
    return json(200, { ok: true, deleted: "all" });
  }
  if (typeof body.customerId === "string" && body.customerId.trim()) {
    const removed = await deps.store.deleteCustomer(body.customerId.trim());
    deps.log(`Deleted stored records for ${body.customerId.trim()}.`);
    return json(200, { ok: true, removed });
  }
  return json(400, { ok: false, error: "customerId or all is required" });
}

function authorized(request: Request, secret: string | null): boolean {
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!header.startsWith(prefix)) return false;
  return timingSafeEqualString(header.slice(prefix.length), secret);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
