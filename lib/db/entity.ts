import { AsyncLocalStorage } from "node:async_hooks";
import type { VerifiedAdminToolCall } from "@/lib/market-api/core/access";
import { requireDatabase } from "./runtime";

export const adminEntityCall = new AsyncLocalStorage<VerifiedAdminToolCall & { request: Request }>();

export function requireEntityDatabase() {
  return adminEntityCall.getStore()?.tx ?? requireDatabase();
}
