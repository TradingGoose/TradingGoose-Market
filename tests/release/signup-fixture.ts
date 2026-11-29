import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getTableColumns, getTableName, SQL } from "drizzle-orm";
import { account, marketUsageOwner, subscription, user, userStats } from "../../packages/db/schema";
import type { PostgresFixtureQuery, PostgresFixtureResult } from "../helpers/postgres-protocol";

const tables = new Map([user, account, marketUsageOwner, userStats, subscription].map(table =>
  [getTableName(table) as string, Object.values(getTableColumns(table))] as const,
));
type Row = Record<string, string | null>;
type Insert = { table: string; row: Row };

// Signup assertions read only committed inserts from the adapter.
export function createSignupFixture() {
  const committed: Insert[] = [];
  const pending = new Map<number, Insert[]>();
  const unexpected: string[] = [];

  function respond({ sql, parameters, connectionId, phase }: PostgresFixtureQuery): PostgresFixtureResult {
    const query = sql.trim();
    const execute = phase === "execute";
    if (/^(begin|commit|rollback)$/iu.test(query)) {
      if (execute) {
        if (/^begin$/iu.test(query)) pending.set(connectionId, []);
        else {
          if (/^commit$/iu.test(query)) committed.push(...(pending.get(connectionId) ?? []));
          pending.delete(connectionId);
        }
      }
      return {};
    }
    if (/^(set local lock_timeout =|select pg_advisory_xact_lock\()/iu.test(query)) return {};
    const insert = /^insert into "(\w+)" \(([^)]+)\) values \(([^)]+)\)/iu.exec(query);
    const select = /^select (.+?) from "(\w+)" where /isu.exec(query);
    const table = insert?.[1] ?? select?.[2] ?? "";
    const columns = tables.get(table);
    if (!columns) {
      if (execute) unexpected.push(query);
      return { error: "Unexpected release smoke query" };
    }

    const projection = select?.[1] ?? / returning (.+)$/isu.exec(query)?.[1];
    const fields = projection?.split(", ").map(field => field.split('"').at(-2)!);
    const result: PostgresFixtureResult = fields ? { columns: fields.map(name => ({
      name, oid: columns.find(column => column.name === name)?.dataType === "boolean" ? 16 : 25,
    })) } : {};
    if (!execute) return result;

    let rows: Row[];
    if (insert) {
      const fields = insert[2].split(", ").map(field => field.slice(1, -1));
      const values = insert[3].split(", ");
      const row: Row = {};
      for (const column of columns) {
        const value = values[fields.indexOf(column.name)];
        if (value && value !== "default") row[column.name] = parameters[Number(value.slice(1)) - 1];
        else if (column.default instanceof SQL) row[column.name] = column.name === "id" ? randomUUID() : new Date().toISOString();
        else if (column.default == null) row[column.name] = null;
        else row[column.name] = typeof column.default === "object" ? JSON.stringify(column.default) : String(column.default);
      }
      (pending.get(connectionId) ?? committed).push({ table, row });
      rows = [row];
    } else {
      const conditions = [...query.matchAll(/"\w+"\."(\w+)" = \$(\d+)/gu)];
      rows = [...committed, ...(pending.get(connectionId) ?? [])]
        .filter(write => write.table === table && conditions.every(([, name, n]) => write.row[name] === parameters[Number(n) - 1]))
        .map(write => write.row);
    }
    if (fields) result.rows = rows.map(row => fields.map((field, index) => {
      const value = row[field];
      return result.columns![index].oid === 16 && value !== null
        ? (["true", "t"].includes(value) ? "t" : "f") : value;
    }));
    return result;
  }

  function assertProvisioned(userId: string) {
    assert.deepEqual(unexpected, []);
    assert.deepEqual(committed.map(write => write.table).sort(), ["account", "market_usage_owner", "subscription", "user", "user_stats"]);
    const rows = Object.fromEntries(committed.map(({ table, row }) => [table, row]));
    const owner = rows.market_usage_owner;
    const stats = rows.user_stats;
    const sub = rows.subscription;
    assert.equal(rows.user.id, userId);
    assert.equal(rows.user.stripe_customer_id, null);
    assert.equal(rows.account.user_id, userId);
    assert.equal(rows.account.account_id, userId);
    assert.equal(rows.account.provider_id, "credential");
    assert.equal(owner.user_id, userId);
    assert.ok(owner.id);
    assert.deepEqual([stats.user_id, stats.usage_owner_id, stats.billing_reference_id], [userId, owner.id, userId]);
    assert.deepEqual([stats.granted_onboarding_allowance_usd, stats.custom_usage_limit], ["25", "25"]);
    assert.ok(stats.custom_usage_limit_updated_at);
    assert.equal(stats.billing_usage_notifications_enabled, "true");
    assert.equal(stats.email_preferences, "{}");
    for (const field of ["total_cost", "current_period_cost", "last_period_cost", "billed_overage_this_period",
      "total_request_quantity", "current_period_request_quantity", "last_period_request_quantity"]) {
      assert.equal(stats[field], "0", field);
    }
    assert.deepEqual([sub.id, sub.reference_type, sub.reference_id, sub.plan, sub.stripe_customer_id, sub.stripe_subscription_id],
      [`sub_default_${userId}`, "user", userId, "payg", null, null]);
  }

  return { respond, assertProvisioned };
}
