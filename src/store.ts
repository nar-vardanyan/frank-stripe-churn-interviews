export type SendStatus = "pending" | "sending" | "sent" | "skipped" | "opted_out";

export interface SendRecord {
  subscriptionId: string;
  customerId: string;
  email: string;
  status: SendStatus;
  sendAt: number;
  createdAt: number;
  cancellationMarker: string;
  reactivated: boolean;
  claimUntil: number | null;
}

export interface ScheduleInput {
  subscriptionId: string;
  customerId: string;
  email: string;
  sendAt: number;
  createdAt: number;
  cancellationMarker: string;
}

export type ScheduleResult = "queued" | "duplicate" | "opted_out";

export const CLAIM_MS = 5 * 60 * 1000;

export interface Store {
  schedule(input: ScheduleInput): Promise<ScheduleResult>;
  reactivate(subscriptionId: string): Promise<void>;
  claimDue(now: number): Promise<SendRecord[]>;
  markSent(subscriptionId: string): Promise<void>;
  markSkipped(subscriptionId: string): Promise<void>;
  releaseClaim(subscriptionId: string): Promise<void>;
  optOut(customerId: string): Promise<void>;
  isOptedOut(customerId: string): Promise<boolean>;
  deleteCustomer(customerId: string): Promise<number>;
  deleteAll(): Promise<void>;
  getBySubscription(subscriptionId: string): Promise<SendRecord | null>;
}

export function decideSchedule(existing: SendRecord | null, optedOut: boolean, input: ScheduleInput): {
  result: ScheduleResult;
  record: SendRecord | null;
} {
  if (optedOut || existing?.status === "opted_out") return { result: "opted_out", record: null };
  if (!existing) return { result: "queued", record: freshRecord(input) };
  if (existing.status === "pending" || existing.status === "sending") {
    return { result: "duplicate", record: null };
  }
  if ((existing.status === "sent" || existing.status === "skipped") && existing.reactivated) {
    return { result: "queued", record: freshRecord(input) };
  }
  return { result: "duplicate", record: null };
}

export function decideReactivate(existing: SendRecord | null): { delete: boolean; record: SendRecord | null } {
  if (!existing) return { delete: false, record: null };
  if (existing.status === "pending" || existing.status === "sending") return { delete: true, record: null };
  if ((existing.status === "sent" || existing.status === "skipped") && !existing.reactivated) {
    return { delete: false, record: { ...existing, reactivated: true } };
  }
  return { delete: false, record: existing };
}

export function applyClaim(
  records: readonly SendRecord[],
  now: number,
  claimForMs: number,
): { records: SendRecord[]; claimed: SendRecord[] } {
  const claimed: SendRecord[] = [];
  const next = records.map((record) => {
    const pendingDue = record.status === "pending" && record.sendAt <= now;
    const claimExpired = record.status === "sending" && (record.claimUntil ?? 0) <= now;
    if (!pendingDue && !claimExpired) return record;
    const updated: SendRecord = { ...record, status: "sending", claimUntil: now + claimForMs };
    claimed.push({ ...updated });
    return updated;
  });
  return { records: next, claimed };
}

export function markFinished(record: SendRecord, status: "sent" | "skipped"): SendRecord {
  return { ...record, status, reactivated: false, claimUntil: null };
}

export function releaseClaim(record: SendRecord): SendRecord {
  if (record.status !== "sending") return record;
  return { ...record, status: "pending", claimUntil: null };
}

export function applyOptOut(record: SendRecord): SendRecord {
  if (record.status === "sent" || record.status === "skipped") return record;
  return { ...record, status: "opted_out", claimUntil: null };
}

export class MemoryStore implements Store {
  private records = new Map<string, SendRecord>();
  private optOuts = new Set<string>();

  async schedule(input: ScheduleInput): Promise<ScheduleResult> {
    const decision = decideSchedule(
      this.records.get(input.subscriptionId) ?? null,
      this.optOuts.has(input.customerId),
      input,
    );
    if (decision.record) this.records.set(input.subscriptionId, decision.record);
    return decision.result;
  }

  async reactivate(subscriptionId: string): Promise<void> {
    const decision = decideReactivate(this.records.get(subscriptionId) ?? null);
    if (decision.delete) this.records.delete(subscriptionId);
    else if (decision.record) this.records.set(subscriptionId, decision.record);
  }

  async claimDue(now: number): Promise<SendRecord[]> {
    const { records, claimed } = applyClaim([...this.records.values()], now, CLAIM_MS);
    this.records = new Map(records.map((record) => [record.subscriptionId, record]));
    return claimed;
  }

  async markSent(subscriptionId: string): Promise<void> {
    this.finish(subscriptionId, "sent");
  }

  async markSkipped(subscriptionId: string): Promise<void> {
    this.finish(subscriptionId, "skipped");
  }

  async releaseClaim(subscriptionId: string): Promise<void> {
    const existing = this.records.get(subscriptionId);
    if (!existing) return;
    this.records.set(subscriptionId, releaseClaim(existing));
  }

  async optOut(customerId: string): Promise<void> {
    this.optOuts.add(customerId);
    for (const [id, record] of this.records) {
      if (record.customerId === customerId) this.records.set(id, applyOptOut(record));
    }
  }

  async isOptedOut(customerId: string): Promise<boolean> {
    return this.optOuts.has(customerId);
  }

  async deleteCustomer(customerId: string): Promise<number> {
    this.optOuts.delete(customerId);
    let removed = 0;
    for (const [id, record] of this.records) {
      if (record.customerId === customerId) {
        this.records.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  async deleteAll(): Promise<void> {
    this.records.clear();
    this.optOuts.clear();
  }

  async getBySubscription(subscriptionId: string): Promise<SendRecord | null> {
    return this.records.get(subscriptionId) ?? null;
  }

  private finish(subscriptionId: string, status: "sent" | "skipped"): void {
    const existing = this.records.get(subscriptionId);
    if (!existing) return;
    this.records.set(subscriptionId, markFinished(existing, status));
  }
}

function freshRecord(input: ScheduleInput): SendRecord {
  return {
    ...input,
    status: "pending",
    reactivated: false,
    claimUntil: null,
  };
}
