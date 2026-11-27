import type { AppConfig } from "./config.js";
import { HttpStatusError } from "./stripe.js";

/**
 * Frank adapter.
 *
 * Production uses ApiFrankClient: PUT /v1/researches/{id}/participants with a
 * secret key, then the study's public interview link with no extra query
 * parameters. Frank matches the private context to the email the participant
 * enters. The docs do not describe URL parameters for plan, tenure, or
 * cancellation reason.
 *
 * LinkFrankClient is the no-key path used by local test mode. It returns the
 * same plain link and does not attach context. Replace either class without
 * changing the webhook or the email template: both implement FrankClient.
 */
export interface FrankParticipant {
  email: string;
  name: string | null;
  context: string;
}

export interface PreparedInvite {
  interviewUrl: string;
  contextAttached: boolean;
}

export interface FrankClient {
  prepareInvite(participant: FrankParticipant): Promise<PreparedInvite>;
}

const CONTEXT_LIMIT = 1000;

export function buildParticipantContext(input: {
  plan: string | null;
  tenureDays: number | null;
  reason: string | null;
  feedback: string | null;
  comment: string | null;
}): string {
  const lines = ["This person just canceled their subscription."];
  if (input.plan) lines.push(`Plan: ${oneLine(input.plan)}`);
  if (input.tenureDays != null) lines.push(`Tenure: ${input.tenureDays} days`);
  if (input.reason) lines.push(`Stripe cancellation reason: ${oneLine(input.reason)}`);
  if (input.feedback) lines.push(`Stripe cancellation feedback: ${oneLine(input.feedback)}`);
  if (input.comment) lines.push(`Customer comment: ${oneLine(input.comment)}`);
  lines.push("They were invited by email after canceling. Ask why they left. Do not read this note aloud.");
  const text = lines.join("\n");
  return text.length > CONTEXT_LIMIT ? text.slice(0, CONTEXT_LIMIT) : text;
}

export class LinkFrankClient implements FrankClient {
  constructor(private readonly interviewUrl: string) {}

  async prepareInvite(_participant: FrankParticipant): Promise<PreparedInvite> {
    return { interviewUrl: this.interviewUrl, contextAttached: false };
  }
}

export class ApiFrankClient implements FrankClient {
  constructor(
    private readonly options: {
      apiKey: string;
      researchId: string;
      interviewUrl: string;
      baseUrl?: string;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async prepareInvite(participant: FrankParticipant): Promise<PreparedInvite> {
    const base = (this.options.baseUrl ?? "https://api.hifrank.ai").replace(/\/$/, "");
    const url = `${base}/v1/researches/${encodeURIComponent(this.options.researchId)}/participants`;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(url, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        email: participant.email,
        ...(participant.name ? { name: participant.name } : {}),
        context: participant.context,
      }),
    });
    if (!response.ok) {
      const detail = await frankErrorDetail(response);
      throw new HttpStatusError(
        response.status,
        "frank",
        `Frank participant update failed (${response.status}${detail ? `: ${detail}` : ""}).`,
      );
    }
    return { interviewUrl: this.options.interviewUrl, contextAttached: true };
  }
}

export function createFrankClient(config: AppConfig, fetchImpl?: typeof fetch): FrankClient {
  if (config.frankApiKey && config.frankResearchId) {
    return new ApiFrankClient({
      apiKey: config.frankApiKey,
      researchId: config.frankResearchId,
      interviewUrl: config.frankInterviewUrl,
      baseUrl: config.frankApiBase,
      fetchImpl,
    });
  }
  return new LinkFrankClient(config.frankInterviewUrl);
}

async function frankErrorDetail(response: Response): Promise<string> {
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const error = (parsed as { error?: { message?: unknown; code?: unknown } }).error;
      if (typeof error?.message === "string") return error.message;
      if (typeof error?.code === "string") return error.code;
    }
  } catch {
    return "";
  }
  return "";
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}
