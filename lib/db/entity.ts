import { AsyncLocalStorage } from "node:async_hooks";
import type { MarketTransaction } from "@tradinggoose/db";
import type { AdminToolAccess } from "@/lib/market-api/core/access";
import { requireDatabase } from "./runtime";

export const adminEntityCall = new AsyncLocalStorage<AdminToolAccess & { request: Request }>();
const entityTransaction = new AsyncLocalStorage<MarketTransaction>();

export function requireEntityDatabase() {
  return entityTransaction.getStore() ?? requireDatabase();
}

export function withEntityTransaction<T>(work: (tx: MarketTransaction) => Promise<T>): Promise<T> {
  const current = entityTransaction.getStore();
  if (current) return work(current);
  const run = (tx: MarketTransaction) => entityTransaction.run(tx, work, tx);
  const call = adminEntityCall.getStore();
  return call ? call.transaction(run) : requireDatabase().transaction(run);
}
