import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.js";
import {
  CLAIM_MS,
  applyClaim,
  applyOptOut,
  decideReactivate,
  decideSchedule,
  markFinished,
  releaseClaim,
  type ScheduleInput,
  type ScheduleResult,
  type SendRecord,
} from "./store.js";

export class ChurnStore extends DurableObject<Env> {
  async schedule(input: ScheduleInput): Promise<ScheduleResult> {
    return this.ctx.storage.transaction(async (txn) => {
      const optedOut = (await txn.get<boolean>(optKey(input.customerId))) === true;
      const existing = (await txn.get<SendRecord>(subKey(input.subscriptionId))) ?? null;
      const decision = decideSchedule(existing, optedOut, input);
      if (decision.record) await txn.put(subKey(input.subscriptionId), decision.record);
      return decision.result;
    });
  }

  async reactivate(subscriptionId: string): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const existing = (await txn.get<SendRecord>(subKey(subscriptionId))) ?? null;
      const decision = decideReactivate(existing);
      if (decision.delete) await txn.delete(subKey(subscriptionId));
      else if (decision.record) await txn.put(subKey(subscriptionId), decision.record);
    });
  }

  async claimDue(now: number): Promise<SendRecord[]> {
    return this.ctx.storage.transaction(async (txn) => {
      const listed = await txn.list<SendRecord>({ prefix: "sub:" });
      const all = [...listed.values()];
      const { records, claimed } = applyClaim(all, now, CLAIM_MS);
      for (const record of records) {
        if (record.status === "sending") await txn.put(subKey(record.subscriptionId), record);
      }
      return claimed;
    });
  }

  async markSent(subscriptionId: string): Promise<void> {
    await this.finish(subscriptionId, "sent");
  }

  async markSkipped(subscriptionId: string): Promise<void> {
    await this.finish(subscriptionId, "skipped");
  }

  async release(subscriptionId: string): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<SendRecord>(subKey(subscriptionId));
      if (!existing) return;
      await txn.put(subKey(subscriptionId), releaseClaim(existing));
    });
  }

  async optOut(customerId: string): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(optKey(customerId), true);
      const listed = await txn.list<SendRecord>({ prefix: "sub:" });
      for (const [key, record] of listed) {
        if (record.customerId === customerId) await txn.put(key, applyOptOut(record));
      }
    });
  }

  async isOptedOut(customerId: string): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>(optKey(customerId))) === true;
  }

  async deleteCustomer(customerId: string): Promise<number> {
    return this.ctx.storage.transaction(async (txn) => {
      await txn.delete(optKey(customerId));
      const listed = await txn.list<SendRecord>({ prefix: "sub:" });
      let removed = 0;
      for (const [key, record] of listed) {
        if (record.customerId === customerId) {
          await txn.delete(key);
          removed += 1;
        }
      }
      return removed;
    });
  }

  async deleteAll(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  async getBySubscription(subscriptionId: string): Promise<SendRecord | null> {
    return (await this.ctx.storage.get<SendRecord>(subKey(subscriptionId))) ?? null;
  }

  private async finish(subscriptionId: string, status: "sent" | "skipped"): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<SendRecord>(subKey(subscriptionId));
      if (!existing) return;
      await txn.put(subKey(subscriptionId), markFinished(existing, status));
    });
  }
}

function subKey(subscriptionId: string): string {
  return `sub:${subscriptionId}`;
}

function optKey(customerId: string): string {
  return `opt:${customerId}`;
}
