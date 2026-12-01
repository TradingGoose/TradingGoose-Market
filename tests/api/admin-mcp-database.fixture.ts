import { getTableName, SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { marketApiKeys } from "@tradinggoose/db/schema";

const dialect = new PgDialect();
type Row = { id: string; iconUrl: string | null; [field: string]: unknown };
type Rows = Map<string, Row | null>;

export function gate() {
  let enter!: () => void;
  let release!: () => void;
  let reject!: (reason: Error) => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const resumed = new Promise<void>((resolve, fail) => { release = resolve; reject = fail; });
  return { entered, release, reject, async wait() { enter(); await resumed; } };
}

// The boundary stages row writes until commit and exposes the advisory locks requested by the real coordinator.
export function mockMarketDatabase() {
  const rows: Rows = new Map();
  const events: string[] = [];
  const queries: { sql: string; params: unknown[] }[] = [];
  const key = { id: "key", unkeyKeyId: "provider-key", keyClass: "private", adminGrantId: "grant", userId: "admin",
    usageOwnerId: "owner", revocationRequestedAt: null as Date | null, providerRevokedAt: null };
  const grant = { id: "grant", userId: "admin", status: "active" };
  const controls = {
    commit: undefined as ReturnType<typeof gate> | undefined,
    lostCommitAck: undefined as "applied" | "unapplied" | undefined,
    failRead: false, affectedRows: 1
  };
  const tails = new Map<string, Promise<void>>();
  function seed(table: string, id: string, iconUrl: string | null = null) {
    const row = { id, iconUrl, name: "Original", base: "SYM", quote: null, primaryExchId: null,
      marketId: null, assetClass: "stock", updatedAt: null, contractAddresses: [], secondaryExchDetails: [],
      ...(table === "cryptos" || table === "listings" ? { logoMissing: true, logoCheckedAt: null } : {}) };
    rows.set(table + "/" + id, row);
    return row;
  }

  function operations(pending: Rows = rows) {
    function rowAt(table: string, id: string) {
      const key = table + "/" + id;
      return pending.has(key) ? pending.get(key) : rows.get(key);
    }
    function select(fields?: Record<string, unknown>) {
      let table = "";
      let ids: string[] = [];
      let limit = Infinity;
      const query = {
        from(source: Table) { table = getTableName(source); return query; },
        innerJoin() { return query; },
        where(filter: SQL) { ids = dialect.sqlToQuery(filter).params.map(String); return query; },
        for(lock: string) { events.push("row-lock:" + table + ":" + lock); return query; },
        limit(count: number) { limit = count; return query; },
        then(resolve: (result: unknown[]) => unknown, reject: (error: unknown) => unknown) {
          let result: unknown[];
          if (table === getTableName(marketApiKeys)) {
            result = fields ? [{ key: { ...key }, grant: { ...grant }, owner: { userId: "admin" }, activeUserId: "admin", emailVerified: true }] : [{ ...key }];
          } else if (ids.length) {
            result = ids.map(id => rowAt(table, id)).filter(Boolean);
          } else {
            result = [...new Map([...rows, ...pending])].filter(([path]) => path.startsWith(table + "/")).map(([, row]) => row).filter(Boolean);
          }
          return Promise.resolve(result.slice(0, limit)).then(resolve, reject);
        }
      };
      return query;
    }
    function change(source: Table, values: Record<string, unknown> | null, filter: SQL) {
      const table = getTableName(source);
      const id = String(dialect.sqlToQuery(filter).params[0]);
      const before = rowAt(table, id);
      const result = before && controls.affectedRows === 1 ? [before] : [];
      if (result.length && before) {
        events.push((values ? "update:" : "delete:") + table);
        const fields = { ...values };
        for (const stamp of ["updatedAt", "logoCheckedAt"]) {
          if (fields[stamp] instanceof SQL) fields[stamp] = new Date();
        }
        pending.set(table + "/" + id, values ? { ...before, ...fields } : null);
      }
      return Object.assign(Promise.resolve(result), { returning: () => Promise.resolve(result) });
    }
    return {
      select,
      update: (source: Table) => ({ set: (values: Record<string, unknown>) => ({ where: (filter: SQL) => change(source, values, filter) }) }),
      delete: (source: Table) => ({ where: (filter: SQL) => change(source, null, filter) }),
      insert: (source: Table) => ({ values: (values: Record<string, unknown>) => ({ returning: async () => {
        const table = getTableName(source);
        const id = "created";
        events.push("insert:" + table);
        pending.set(table + "/" + id, { id, iconUrl: null, ...values });
        return [{ id }];
      } }) }),
      async execute(statement: SQL) {
        const query = dialect.sqlToQuery(statement);
        const sql = query.sql.replace(/\s+/g, " ").trim();
        if (sql.includes("pg_advisory_xact_lock")) {
          const [namespace, id] = query.params;
          if (!(namespace === 1_847_002 && id === grant.id || namespace === 1_847_003 && id === key.id)) {
            throw new Error("Unexpected authorization lock");
          }
          events.push("auth-lock:" + query.params[1]);
          return [];
        }
        if (/^set local/i.test(sql)) return [];
        if (/^lock table/i.test(sql)) { events.push("schedule-lock"); return []; }
        queries.push({ sql, params: query.params });
        if (controls.failRead) throw new Error("Mock read failed");
        const table = [...sql.matchAll(/\bfrom (chains|cities|countries|cryptos|currencies|exchanges|listings|markets|time_zones|market_hours)\b/gi)].at(-1)?.[1];
        if (!table) throw new Error("Unexpected query: " + sql);
        const id = String(query.params[0] ?? "").replace(/^%|%$/g, "");
        const row = rowAt(table, id);
        return /select count\(/i.test(sql) ? [{ total: row ? 1 : 0 }] : row ? [row] : [];
      }
    };
  }
  const db = {
    ...operations(),
    async transaction<T>(work: (tx: ReturnType<typeof operations>) => Promise<T>) {
      const pending: Rows = new Map();
      let value: T;
      try {
        value = await work(operations(pending));
        if (!pending.size) {
          events.push("read-commit");
          return value;
        }
        const commit = controls.commit;
        controls.commit = undefined;
        if (commit) await commit.wait();
      } catch (error) {
        events.push("rollback");
        throw error;
      }
      const lostAck = controls.lostCommitAck;
      controls.lostCommitAck = undefined;
      if (lostAck !== "unapplied") {
        for (const [path, row] of pending) rows.set(path, row);
      }
      if (lostAck) throw new Error("Commit acknowledgement lost");
      events.push("commit");
      return value;
    }
  };
  const lockDb = {
    async transaction<T>(work: (tx: { execute: (lock: SQL) => Promise<void> }) => Promise<T>) {
      let unlock: (() => void) | undefined;
      try {
        return await work({ execute: async statement => {
          const query = dialect.sqlToQuery(statement);
          if (!query.sql.includes("pg_advisory_xact_lock") || query.params[0] !== 1_847_004) throw new Error("Expected icon advisory lock");
          const resource = String(query.params[1]);
          events.push("icon-wait:" + resource);
          const prior = tails.get(resource);
          tails.set(resource, new Promise<void>(resolve => { unlock = resolve; }));
          await prior;
          events.push("icon-lock:" + resource);
        } });
      } finally { unlock?.(); }
    }
  };
  return { db, lockDb, seed, rows, key, grant, events, queries, controls };
}
