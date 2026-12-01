import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticateAdminMcp } from "@/lib/market-api/core/access";
import { createAdminMcpServer } from "@/lib/admin/agent-mcp-tools";
import * as chain from "@/app/api/chains/route";
import * as city from "@/app/api/cities/route";
import * as country from "@/app/api/countries/route";
import * as crypto from "@/app/api/cryptos/route";
import * as currency from "@/app/api/currencies/route";
import * as exchange from "@/app/api/exchanges/route";
import * as listing from "@/app/api/listings/route";
import * as market from "@/app/api/markets/route";
import * as timezone from "@/app/api/time-zones/route";
import * as marketHours from "@/app/api/market-hours/route";
import * as marketHoursItem from "@/app/api/market-hours/[id]/route";
import * as chainItem from "@/app/api/chains/[id]/route";
import * as countryItem from "@/app/api/countries/[id]/route";
import * as cryptoItem from "@/app/api/cryptos/[id]/route";
import * as currencyItem from "@/app/api/currencies/[id]/route";
import * as listingItem from "@/app/api/listings/[id]/route";
import { gate, mockMarketDatabase } from "./admin-mcp-database.fixture";

const mocks = vi.hoisted(() => ({
  database: vi.fn(), iconTransaction: vi.fn(), verify: vi.fn(), session: vi.fn(),
  upload: vi.fn(), remove: vi.fn(), download: vi.fn()
}));
vi.mock("@/lib/environment", () => ({ getMarketRuntimeConfig: () => ({
  appUrl: "https://market.example.com", databaseUrl: "mock", betterAuth: { emailVerificationEnabled: true }
}) }));
vi.mock("@/lib/unkey/runtime", () => ({ getMarketKeyProvider: () => ({ verifyKey: mocks.verify }) }));
vi.mock("@/lib/db/runtime", () => ({ requireDatabase: mocks.database }));
vi.mock("@tradinggoose/db", async original => ({
  ...await original<typeof import("@tradinggoose/db")>(), createMarketDatabase: () => ({ transaction: mocks.iconTransaction })
}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/billing/customer-state", () => ({ ensureMarketCustomerState: async () => {} }));
vi.mock("@/lib/admin/access", () => ({ getCurrentSystemAdmin: async () => ({ id: "grant" }) }));
vi.mock("@uploads/core/setup.server", () => ({}));
vi.mock("@uploads/core/storage-client", async original => ({
  ...await original<typeof import("@uploads/core/storage-client")>(),
  uploadFileWithKey: mocks.upload, deleteFile: mocks.remove, downloadFile: mocks.download
}));

const appUrl = "https://market.example.com";
const serve = "/api/files/serve/";
const simple = { code: "AA", name: "Name" };
const icons = [
  { name: "chain", folder: "chains", collection: chain, item: chainItem, data: simple },
  { name: "country", folder: "countries", collection: country, item: countryItem, data: simple },
  { name: "crypto", folder: "cryptos", collection: crypto, item: cryptoItem, data: { ...simple, contractAddresses: [{ chainId: "network" }] } },
  { name: "currency", folder: "currencies", collection: currency, item: currencyItem, data: simple },
  { name: "listing", folder: "listings", collection: listing, item: listingItem, data: { base: "SYM" } }
];
const entities = [...icons,
  { name: "city", folder: "cities", collection: city }, { name: "exchange", folder: "exchanges", collection: exchange },
  { name: "market", folder: "markets", collection: market }, { name: "timezone", folder: "time-zones", collection: timezone },
  { name: "market_hours", folder: "market-hours", collection: marketHours }
];

const files = new Map<string, string>();
let store: ReturnType<typeof mockMarketDatabase>;
let client: Client;
let server: ReturnType<typeof createAdminMcpServer>;
const params = { params: Promise.resolve({ id: "record" }) };

function browser(path: string, method: string, data: unknown) {
  return new Request(appUrl + path, { method, headers: { origin: appUrl, "content-type": "application/json" }, body: JSON.stringify(data) });
}
function call(name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args });
}
function upload(entity: string, format: string, bytes = "new bytes") {
  return call(entity + "_upload_icon", { id: "record", contentType: "image/" + format, base64: Buffer.from(bytes).toString("base64") });
}
function expectError(result: Awaited<ReturnType<typeof call>>, message: RegExp) {
  expect(result).toMatchObject({ isError: true, content: [expect.objectContaining({ text: expect.stringMatching(message) })] });
}
function expectNoStorage() {
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.download).not.toHaveBeenCalled();
}
function put(bytes: Buffer, key: string) {
  store.events.push("upload:" + key);
  files.set(key, bytes.toString());
  return { path: serve + key, key };
}
function remove(key: string) {
  store.events.push("remove:" + key);
  files.delete(key);
}

beforeEach(async () => {
  vi.clearAllMocks();
  store = mockMarketDatabase();
  files.clear();
  mocks.database.mockReturnValue(store.db);
  mocks.iconTransaction.mockImplementation(store.lockDb.transaction);
  mocks.verify.mockResolvedValue({ valid: true, code: "VALID", keyId: "provider-key" });
  mocks.session.mockResolvedValue(null);
  mocks.upload.mockImplementation(put);
  mocks.remove.mockImplementation(remove);
  const access = await authenticateAdminMcp(new Request(appUrl + "/api/admin/agent-mcp", { headers: { authorization: "Bearer test" } }));
  if (access instanceof Response) throw new Error("Initial MCP authentication failed: " + access.status);
  expect(store.events).toEqual([]); // Initial authentication takes no execution locks.
  server = createAdminMcpServer(access);
  client = new Client({ name: "admin-tests", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
});
afterEach(async () => {
  await client?.close();
  await server?.close();
  vi.restoreAllMocks();
});

describe("native admin MCP dispatch", () => {
  it("discovers the 55 registered tools with upload-only icon metadata schemas", async () => {
    const { tools } = await client.listTools();
    const names = entities.flatMap(({ name }) => ["list", "read", "create", "edit", "delete"].map(action => name + "_" + action));
    names.push(...icons.map(({ name }) => name + "_upload_icon"));
    expect(tools.map(tool => tool.name).sort()).toEqual(names.sort());
    expect(tools).toHaveLength(55);
    for (const { name } of icons) for (const action of ["create", "edit"]) {
      const schema = tools.find(tool => tool.name === name + "_" + action)!.inputSchema;
      const data = schema.properties!.data as { properties: { iconUrl: unknown } };
      expect(JSON.stringify(data.properties.iconUrl)).toContain('""');
      expect(JSON.stringify(data.properties.iconUrl)).not.toContain('"format":"uri"');
    }
  });

  it("binds verified dispatch to its own Request and rejects a separate direct mutation", async () => {
    store.seed("chains", "record");
    const patch = chainItem.PATCH;
    const claimedHeaders = { origin: appUrl, authorization: "Bearer test", "x-api-key": "test", "x-user-id": "admin", "x-admin-grant-id": "grant" };
    const direct = new Request(browser("/api/chains/record", "PATCH", { name: "Unverified" }), { headers: claimedHeaders });
    expect((await patch(direct, params)).status).toBe(401);
    expect(store.events).toEqual([]);
    vi.spyOn(chainItem, "PATCH").mockImplementationOnce(async (verified, context) => {
      const other = new Request(verified.clone(), { headers: claimedHeaders });
      expect((await patch(other, context)).status).toBe(401);
      expect(store.events).not.toContain("update:chains");
      return patch(verified, context);
    });
    expect(await call("chain_edit", { id: "record", data: { name: "Verified" } })).toMatchObject({ structuredContent: { data: { name: "Verified" } } });
    expect(mocks.session).toHaveBeenCalledTimes(2);
    expect(store.events.filter(event => event === "update:chains")).toHaveLength(1);
  });

  it.each(entities)("calls the real $name GET once per exact read, including misses and errors", async ({ name, folder, collection }) => {
    const table = folder.replaceAll("-", "_");
    store.seed(table, "record");
    store.seed(table, "missing-more");
    const get = vi.spyOn(collection, "GET");
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [id, failure] of [["record", false], ["missing", false], ["record", true]] as const) {
      get.mockClear();
      store.queries.length = 0;
      store.controls.failRead = failure;
      const result = await call(name + "_read", { id });
      expect(get).toHaveBeenCalledOnce();
      const url = new URL(get.mock.calls[0][0].url);
      expect(url.pathname).toBe("/api/" + folder);
      expect(Object.fromEntries(url.searchParams)).toEqual({ exactId: id, page: "1", pageSize: "1" });
      if (failure) expectError(result, /HTTP 500/);
      else {
        const page = store.queries.find(query => /limit \$\d+ offset \$\d+/i.test(query.sql));
        expect(page?.sql).toMatch(/\b\w+\.id\s*=\s*\$1\b/i);
        expect(page?.params).toEqual([id, 1, 0]);
        if (id === "missing") expectError(result, /not found/i);
        else expect(result).toMatchObject({ structuredContent: { data: { id } } });
      }
    }
  });

  it.each(icons)("rejects all supplied $name icon paths through browser and SDK create/edit", async ({ name, folder, collection, item, data }) => {
    mocks.session.mockResolvedValue({ user: { id: "admin", emailVerified: true } });
    const base = "icons/" + folder + "/record";
    const old = serve + base + ".png";
    store.seed(folder, "record", old);
    files.set(base + ".png", "existing");
    const getUrl = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected URL fetch"));
    for (const iconUrl of ["https://outside.example/icon.png", appUrl + serve + "icons/" + folder + "/neighbor.png", old, serve + base + ".gif", base + ".svg"]) {
      const body = { ...data, iconUrl };
      expect((await collection.POST(browser("/api/" + folder, "POST", body))).status).toBe(400);
      expect((await item.PATCH(browser("/api/" + folder + "/record", "PATCH", { iconUrl }), params)).status).toBe(400);
      expectError(await call(name + "_create", { data: body }), /iconUrl/);
      expectError(await call(name + "_edit", { id: "record", data: { iconUrl } }), /iconUrl/);
    }
    expect(store.events.filter(event => /^(insert|update|delete):/.test(event))).toEqual([]);
    expect(store.rows.get(folder + "/record")?.iconUrl).toBe(old);
    expectNoStorage();
    expect(getUrl).not.toHaveBeenCalled();
  });

  it.each(icons)("creates $name without an icon and distinguishes metadata omission from clearing", async ({ name, folder, collection, item, data }) => {
    mocks.session.mockResolvedValue({ user: { id: "admin", emailVerified: true } });
    store.seed("chains", "network");
    const old = serve + "icons/" + folder + "/record.png";
    for (const transport of ["browser", "mcp"]) {
      const created = transport === "browser"
        ? await (await collection.POST(browser("/api/" + folder, "POST", data))).json()
        : (await call(name + "_create", { data })).structuredContent;
      expect(created).toMatchObject({ data: { id: "created", iconUrl: null } });
      store.seed(folder, "record", old);
      for (const patch of [{ name: "Rename" }, { iconUrl: transport === "browser" ? "" : null }]) {
        const edited = transport === "browser"
          ? await (await item.PATCH(browser("/api/" + folder + "/record", "PATCH", patch), params)).json()
          : (await call(name + "_edit", { id: "record", data: patch })).structuredContent;
        expect(edited).toMatchObject({ data: { id: "record", iconUrl: "iconUrl" in patch ? null : old } });
      }
    }
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("rejects same-weekday backward/equal saves and preserves two explicit weekdays on a general schedule", async () => {
    mocks.session.mockResolvedValue({ user: { id: "admin", emailVerified: true } });
    const sunday = { start: "22:00", end: "24:00:00", state: "market" };
    const sessions = { sunday: [sunday], monday: [{ ...sunday, start: "00:00", end: "02:00" }],
      tuesday: [], wednesday: [], thursday: [], friday: [], saturday: [] };
    const hours = { sessions, holidays: ["12/25/2026"], earlyCloses: { "12/24/2026": "13:00" } };
    const data = { marketId: "market", exchId: "exchange", listingId: null, timeZoneId: "zone", hours };
    for (const end of ["02:00", "22:00"]) {
      const invalid = { ...hours, sessions: { ...sessions, sunday: [{ ...sunday, end }] } };
      expect((await marketHours.POST(browser("/api/market-hours", "POST", { ...data, hours: invalid }))).status).toBe(400);
      expect((await marketHoursItem.PATCH(browser("/api/market-hours/record", "PATCH", { hours: invalid }), params)).status).toBe(400);
      expectError(await call("market_hours_create", { data: { ...data, hours: invalid } }), /same weekday/);
      expectError(await call("market_hours_edit", { id: "record", data: { hours: invalid } }), /same weekday/);
    }
    expect(store.events).not.toContain("schedule-lock");
    expect(await call("market_hours_create", { data })).toMatchObject({ structuredContent: { data: { id: "created", ...data } } });
    const edited = { ...hours, sessions: { ...sessions, monday: [{ ...sessions.monday[0], end: "03:00" }] } };
    expect(await call("market_hours_edit", { id: "created", data: { hours: edited } })).toMatchObject({
      structuredContent: { data: { ...data, hours: edited } }
    });
    expect(store.rows.get("market_hours/created")).toMatchObject({ ...data, hours: edited });
  });
});

describe("authorized icon publication", () => {
  describe.each(icons)("$name upload", ({ name, folder }) => {
    const row = folder + "/record";
    const base = "icons/" + row;
    const png = base + ".png";
    const dest = base + ".webp";
    const liveAuthorization = ["auth-lock:grant", "auth-lock:key", "row-lock:market_api_keys:update"];
    const preflight = ["icon-wait:" + name + "/record", "icon-lock:" + name + "/record", ...liveAuthorization, "read-commit"];

    function seedPrevious() {
      files.set(png, "published");
      return store.seed(folder, "record", serve + png);
    }

    it("uploads after live preflight, reauthorizes publication, and cleans only after commit", async () => {
      const previous = seedPrevious();
      const foreign = "icons/" + (folder === "chains" ? "countries" : "chains") + "/record.png";
      store.seed(folder, "other", serve + dest);
      files.set(dest, "shared bytes");
      files.set(foreign, "foreign");
      files.set(base + "2.png", "neighbor");
      files.set(base + ".jpg", "stale");
      const commit = store.controls.commit = gate();
      const storage = gate();
      mocks.upload.mockImplementationOnce(async (bytes, key) => { await storage.wait(); return put(bytes, key); });
      const result = upload(name, "webp");
      try {
        await storage.entered;
        expect(store.events).toEqual(preflight);
        expect(store.rows.get(row)).toEqual(previous);
        expect(files.get(dest)).toBe("shared bytes");
        expect(mocks.remove).not.toHaveBeenCalled();
        storage.release();
        await commit.entered;
        expect(store.events).toEqual([...preflight, "upload:" + dest, ...liveAuthorization, "row-lock:" + folder + ":update", "update:" + folder]);
        expect(store.rows.get(row)).toEqual(previous);
        expect(files.get(png)).toBe("published");
        expect(files.get(dest)).toBe("new bytes");
        expect(mocks.remove).not.toHaveBeenCalled();
      } finally {
        storage.release();
        commit.release();
      }
      expect(await result).toMatchObject({ structuredContent: { data: { url: serve + dest, key: dest } } });
      expect(store.rows.get(folder + "/other")?.iconUrl).toBe(serve + dest);
      expect(store.rows.get(row)).toMatchObject({ iconUrl: serve + dest, updatedAt: expect.any(Date),
        ...(name === "crypto" || name === "listing" ? { logoMissing: false, logoCheckedAt: expect.any(Date) } : {}) });
      expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(Buffer.from("new bytes"), dest, "image/webp", 9);
      const firstRemoval = store.events.findIndex(event => event.startsWith("remove:"));
      expect(store.events[firstRemoval - 1]).toBe("commit");
      expect(files).toEqual(new Map([[foreign, "foreign"], [base + "2.png", "neighbor"], [dest, "new bytes"]]));
      expect(mocks.remove.mock.calls.map(([key]) => key)).not.toContain(dest);
    });

    it.each([
      { format: "png", partial: false }, { format: "webp", partial: false }, { format: "png", partial: true }
    ])("keeps the prior URL when a $format upload fails (partial write=$partial)", async ({ format, partial }) => {
      const previous = seedPrevious();
      mocks.upload.mockImplementationOnce((bytes: Buffer, key: string) => {
        if (partial) files.set(key, bytes.subarray(0, 3).toString());
        throw new Error("Upload failed");
      });
      expectError(await upload(name, format), /Upload failed/);
      expect(mocks.upload).toHaveBeenCalledOnce();
      expect(store.events).toEqual(preflight);
      expect(store.rows.get(row)).toEqual(previous);
      expect(files).toEqual(new Map([[png, partial ? "new" : "published"]]));
      expect(mocks.remove).not.toHaveBeenCalled();
    });

    describe("when another row already references the candidate", () => {
      beforeEach(() => {
        store.seed(folder, "other", serve + dest);
        files.set(dest, "shared bytes");
      });

      it.each(["revoked grant", "revoked key", "missing row"])("rejects %s at preflight before touching storage", async cause => {
        const previous = cause === "missing row" ? undefined : seedPrevious();
        if (cause === "revoked grant") store.grant.status = "revoked";
        if (cause === "revoked key") store.key.revocationRequestedAt = new Date();
        expectError(await upload(name, "webp"), cause === "missing row" ? /404/ : /403/);
        expect(store.rows.get(row)).toEqual(previous);
        expect(store.rows.get(folder + "/other")?.iconUrl).toBe(serve + dest);
        expect(files.get(dest)).toBe("shared bytes");
        expectNoStorage();
      });

      it.each(["revoked grant", "revoked key", "missing row", "zero affected"])("retains both files after %s at publication", async cause => {
        const previous = seedPrevious();
        mocks.upload.mockImplementationOnce((bytes, key) => {
          const uploaded = put(bytes, key);
          if (cause === "revoked grant") store.grant.status = "revoked";
          if (cause === "revoked key") store.key.revocationRequestedAt = new Date();
          if (cause === "missing row") store.rows.delete(row);
          if (cause === "zero affected") store.controls.affectedRows = 0;
          return uploaded;
        });
        expectError(await upload(name, "webp"), cause.startsWith("revoked") ? /403/ : /404/);
        expect(store.events.filter(event => event === "auth-lock:grant")).toHaveLength(2);
        expect(store.events).not.toContain("update:" + folder);
        expect(store.rows.get(row)).toEqual(cause === "missing row" ? undefined : previous);
        expect(store.rows.get(folder + "/other")?.iconUrl).toBe(serve + dest);
        expect(files).toEqual(new Map([[png, "published"], [dest, "new bytes"]]));
        expect(mocks.remove).not.toHaveBeenCalled();
      });

      it.each([
        ["rollback", "png"], ["rollback", "webp"], ["unapplied", "png"], ["applied", "png"]
      ] as const)("retains existing objects after %s publication replacing %s", async (outcome, oldFormat) => {
        const oldKey = base + "." + oldFormat;
        const previous = store.seed(folder, "record", serve + oldKey);
        files.set(oldKey, "published");
        const commit = store.controls.commit = gate();
        const result = upload(name, "webp");
        await commit.entered;
        if (outcome === "rollback") commit.reject(new Error("Rolled back"));
        else {
          store.controls.lostCommitAck = outcome;
          commit.release();
        }
        expectError(await result, outcome === "rollback" ? /Rolled back/ : /Commit acknowledgement lost/);
        expect(store.rows.get(folder + "/other")?.iconUrl).toBe(serve + dest);
        if (outcome === "applied") expect(store.rows.get(row)?.iconUrl).toBe(serve + dest);
        else expect(store.rows.get(row)).toEqual(previous);
        expect(files.get(dest)).toBe("new bytes");
        expect(files.get(oldKey)).toBe(oldKey === dest ? "new bytes" : "published");
        expect(mocks.remove).not.toHaveBeenCalled();
      });
    });
  });

  it("uses the current pointer for cleanup when a chain icon is cleared during upload", async () => {
    const png = "icons/chains/record.png";
    store.seed("chains", "record", serve + png);
    files.set(png, "published");
    const storage = gate();
    mocks.upload.mockImplementationOnce(async (bytes, key) => { await storage.wait(); return put(bytes, key); });
    const result = upload("chain", "webp");
    try {
      await storage.entered;
      expect(await call("chain_edit", { id: "record", data: { iconUrl: null } })).toMatchObject({
        structuredContent: { data: { iconUrl: null } }
      });
    } finally {
      storage.release();
    }
    expect(await result).toMatchObject({ structuredContent: { data: { key: "icons/chains/record.webp" } } });
    // The cleared PNG is a stale format. Only the current row's previous file carries a provider.
    expect(mocks.remove).toHaveBeenCalledWith(png, undefined);
    expect(files).toEqual(new Map([["icons/chains/record.webp", "new bytes"]]));
  });

  it.each([
    ["png", "webp", "commit"], ["webp", "png", "commit"], ["png", "webp", "revoked"], ["webp", "png", "rollback"]
  ])("serializes %s then %s through publication and cleanup (%s)", async (firstFormat, secondFormat, outcome) => {
    const base = "icons/chains/record.";
    mocks.session.mockResolvedValue({ user: { id: "admin", emailVerified: true } });
    store.seed("chains", "record", serve + base + "gif");
    files.set(base + "gif", "previous");
    const uploading = gate();
    const firstCommit = gate();
    const cleaning = gate();
    const secondCommit = outcome === "rollback" ? gate() : undefined;
    mocks.upload.mockImplementationOnce(async (bytes, key) => { await uploading.wait(); return put(bytes, key); });
    mocks.remove.mockImplementation(async key => { if (key === base + "gif") await cleaning.wait(); remove(key); });
    const first = upload("chain", firstFormat, "first");
    await uploading.entered;
    const second = upload("chain", secondFormat, "second");
    try {
      await vi.waitFor(() => expect(store.events.filter(event => event.startsWith("icon-wait:"))).toHaveLength(2));
      expect(store.events.filter(event => event === "auth-lock:grant")).toHaveLength(1);
      expect(store.rows.get("chains/record")?.iconUrl).toBe(serve + base + "gif");
      const edit = await call("chain_edit", { id: "record", data: { name: "Metadata during upload" } });
      expect(edit).toMatchObject({ structuredContent: { data: { iconUrl: serve + base + "gif" } } });
      expectError(await call("chain_edit", { id: "record", data: { iconUrl: serve + base + "gif" } }), /iconUrl/);
      store.controls.commit = firstCommit;
      uploading.release();
      await firstCommit.entered;
      expect(store.rows.get("chains/record")?.iconUrl).toBe(serve + base + "gif");
      expect(files.get(base + firstFormat)).toBe("first");
      expect(mocks.remove).not.toHaveBeenCalled();
      firstCommit.release();
      await cleaning.entered;
      expect(mocks.upload).toHaveBeenCalledTimes(1);
      expect(store.events.filter(event => event.startsWith("icon-lock:"))).toHaveLength(1);
      expect(store.events.filter(event => event === "auth-lock:grant")).toHaveLength(3); // Preflight, metadata edit, publication.
      if (outcome === "revoked") store.key.revocationRequestedAt = new Date();
      store.controls.commit = secondCommit;
    } finally {
      uploading.release();
      firstCommit.release();
      cleaning.release();
    }
    expect((await first).isError).not.toBe(true);
    if (secondCommit) {
      await secondCommit.entered;
      expect(mocks.upload).toHaveBeenCalledTimes(2);
      secondCommit.reject(new Error("Rollback"));
    }
    const result = await second;
    const success = outcome === "commit";
    if (success) expect(result.isError).not.toBe(true);
    else {
      expectError(result, /403|Rollback/);
      expect(mocks.upload).toHaveBeenCalledTimes(outcome === "revoked" ? 1 : 2);
      expect(mocks.remove).toHaveBeenCalledTimes(5); // Only the first upload's five stale formats.
    }
    const active = base + (success ? secondFormat : firstFormat);
    const remaining = new Map([[active, success ? "second" : "first"]]);
    if (outcome === "rollback") remaining.set(base + secondFormat, "second");
    expect(files).toEqual(remaining);
    expect(store.rows.get("chains/record")).toMatchObject({ name: "Metadata during upload", iconUrl: serve + active });
    const old = { iconUrl: serve + base + (success ? firstFormat : "gif") };
    expect((await chainItem.PATCH(browser("/api/chains/record", "PATCH", old), params)).status).toBe(400);
    expectError(await call("chain_edit", { id: "record", data: old }), /iconUrl/);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  describe.each(["listing_edit", "listing_delete"])("%s", tool => {
    const invoke = () => call(tool, tool === "listing_edit" ? { id: "record", data: { iconUrl: null } } : { id: "record" });
    it.each(["commit", "rollback", "denied grant", "denied key", "foreign pointer"])("cleans only its own file after actual commit (%s)", async outcome => {
      const key = outcome === "foreign pointer" ? "icons/listings/record2.png" : "icons/listings/record.png";
      store.seed("listings", "record", serve + key);
      files.set(key, "published");
      const denied = outcome.startsWith("denied");
      if (outcome === "denied grant") store.grant.status = "revoked";
      if (outcome === "denied key") store.key.revocationRequestedAt = new Date();
      const commit = denied ? undefined : store.controls.commit = gate();
      const handler = vi.spyOn(listingItem, tool === "listing_edit" ? "PATCH" : "DELETE");
      const result = invoke();
      if (commit) {
        await commit.entered;
        expect(store.rows.get("listings/record")?.iconUrl).toBe(serve + key);
        expectNoStorage();
        if (outcome === "rollback") {
          vi.spyOn(console, "error").mockImplementation(() => {});
          commit.reject(new Error("Rollback"));
        } else commit.release();
      }
      const response = await result;
      expect(handler).toHaveBeenCalledOnce();
      if (denied || outcome === "rollback") {
        expectError(response, /403|500/);
        expect(store.rows.get("listings/record")?.iconUrl).toBe(serve + key);
        expectNoStorage();
      } else {
        expect(response.isError).not.toBe(true);
        if (tool === "listing_edit") expect(store.rows.get("listings/record")).toMatchObject({ id: "record", iconUrl: null });
        else expect(store.rows.get("listings/record")).toBeNull();
        if (outcome === "foreign pointer") expectNoStorage();
        else {
          expect(mocks.remove.mock.calls.map(([file]) => file)).toEqual([key]);
          expect(store.events.indexOf("commit")).toBeLessThan(store.events.indexOf("remove:" + key));
        }
      }
      if (denied) expect(store.events).not.toContain(tool === "listing_edit" ? "update:listings" : "delete:listings");
      expect(files.has(key)).toBe(outcome !== "commit");
    });
  });

  describe.each(["key", "grant"])("revoked %s after initial authentication", revoked => {
    it.each(["metadata", "clear", "delete"])("denies a dispatch-owned chain %s before mutation", async action => {
      store.seed("chains", "record", serve + "icons/chains/record.png");
      if (revoked === "key") store.key.revocationRequestedAt = new Date();
      else store.grant.status = "revoked";
      const result = action === "delete" ? await call("chain_delete", { id: "record" })
        : await call("chain_edit", { id: "record", data: action === "clear" ? { iconUrl: null } : { name: "Denied" } });
      expectError(result, /403/);
      expect(store.events).toEqual(["auth-lock:grant", "auth-lock:key", "row-lock:market_api_keys:update", "rollback"]);
      expect(store.rows.get("chains/record")).toMatchObject({ name: "Original", iconUrl: serve + "icons/chains/record.png" });
      expectNoStorage();
    });
  });
});
