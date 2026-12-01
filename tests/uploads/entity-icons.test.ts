import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chain } from "@/app/api/uploads/chain-icon/route";
import { POST as country } from "@/app/api/uploads/country-icon/route";
import { POST as crypto } from "@/app/api/uploads/crypto-icon/route";
import { POST as currency } from "@/app/api/uploads/currency-icon/route";
import { POST as listing } from "@/app/api/uploads/listing-icon/route";
import { gate, mockMarketDatabase } from "../api/admin-mcp-database.fixture";

const mocks = vi.hoisted(() => ({
  database: vi.fn(), lockTransaction: vi.fn(), session: vi.fn(), upload: vi.fn(), remove: vi.fn()
}));
vi.mock("@/lib/auth/server", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/billing/customer-state", () => ({ ensureMarketCustomerState: async () => {} }));
vi.mock("@/lib/admin/access", () => ({ getCurrentSystemAdmin: async () => ({ id: "grant" }) }));
vi.mock("@/lib/db/runtime", () => ({ requireDatabase: mocks.database }));
vi.mock("@/lib/environment", () => ({ getMarketRuntimeConfig: () => ({
  databaseUrl: "mock", appUrl: "https://market.example.com", betterAuth: { emailVerificationEnabled: true }
}) }));
vi.mock("@tradinggoose/db", async importOriginal => ({
  ...await importOriginal<typeof import("@tradinggoose/db")>(),
  createMarketDatabase: () => ({ transaction: mocks.lockTransaction })
}));
vi.mock("@uploads/core/setup.server", () => ({}));
vi.mock("@uploads/core/storage-client", async importOriginal => ({
  ...await importOriginal<typeof import("@uploads/core/storage-client")>(),
  uploadFileWithKey: mocks.upload, deleteFile: mocks.remove
}));

const serve = "/api/files/serve/";
const files = new Map<string, string>();
let store: ReturnType<typeof mockMarketDatabase>;

function put(bytes: Buffer, key: string) {
  files.set(key, bytes.toString());
  return { path: serve + key, key };
}

beforeEach(() => {
  files.clear();
  vi.clearAllMocks();
  store = mockMarketDatabase();
  mocks.database.mockReturnValue(store.db);
  mocks.lockTransaction.mockImplementation(store.lockDb.transaction);
  mocks.session.mockResolvedValue({ user: { id: "admin", emailVerified: true } });
  mocks.upload.mockImplementation(put);
  mocks.remove.mockImplementation(async (key: string) => { files.delete(key); });
});

function uploadRequest(field: string, contentType: string, content: string) {
  const form = new FormData();
  form.set(field, "record");
  form.set("file", new Blob([content], { type: contentType }), "client-filename.txt");
  return new Request("https://market.example.com/upload", { method: "POST", headers: { origin: "https://market.example.com" }, body: form });
}

describe.each([
  ["chains", "chainId", chain],
  ["countries", "countryId", country],
  ["cryptos", "cryptoId", crypto],
  ["currencies", "currencyId", currency],
  ["listings", "listing_id", listing]
] as const)("%s canonical icon replacement", (folder, field, post) => {
  const row = folder + "/record";
  const base = "icons/" + row;
  const png = base + ".png";

  it("overwrites the canonical icon and cleans only its displaced files", async () => {
    const neighbor = `icons/${folder}/record2.gif`;
    files.set(neighbor, "another record");
    files.set(`${base}.jpeg`, "stale format");
    store.seed(folder, "record", serve + neighbor);

    for (const content of ["first PNG", "replacement PNG"]) {
      const response = await post(uploadRequest(field, "image/png", content));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { key: png, url: serve + png } });
      expect(store.rows.get(row)?.iconUrl).toBe(serve + png);
      expect(files).toEqual(new Map([[neighbor, "another record"], [png, content]]));
      expect(mocks.remove.mock.calls.map(([key]) => key)).not.toContain(png);
      expect(mocks.remove.mock.calls.map(([key]) => key)).not.toContain(neighbor);
    }

    const changed = await post(uploadRequest(field, "image/webp", "new format"));
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ data: { key: `${base}.webp`, url: serve + `${base}.webp` } });
    expect(store.rows.get(row)?.iconUrl).toBe(serve + `${base}.webp`);
    expect(files).toEqual(new Map([[neighbor, "another record"], [`${base}.webp`, "new format"]]));
    expect(mocks.upload.mock.calls.map(([, key]) => key)).toEqual([png, png, `${base}.webp`]);
  });

  it.each([
    { format: "png", partial: false }, { format: "webp", partial: false }, { format: "png", partial: true }
  ])("keeps the prior URL and metadata on a rejected $format upload (partial write=$partial)", async ({ format, partial }) => {
    const previous = store.seed(folder, "record", serve + png);
    files.set(png, "published");
    mocks.upload.mockImplementationOnce((bytes: Buffer, key: string) => {
      if (partial) files.set(key, bytes.subarray(0, 3).toString());
      throw new Error("Upload failed");
    });
    await expect(post(uploadRequest(field, "image/" + format, "replacement"))).rejects.toThrow("Upload failed");
    expect(store.rows.get(row)).toEqual(previous);
    expect(store.events).not.toContain("update:" + folder);
    expect(files).toEqual(new Map([[png, partial ? "rep" : "published"]]));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each([
    ["png", "rollback"], ["webp", "rollback"], ["webp", "applied"], ["webp", "unapplied"]
  ] as const)("retains the %s upload after publication failure (%s)", async (format, outcome) => {
    const previous = store.seed(folder, "record", serve + png);
    files.set(png, "published");
    const commit = store.controls.commit = gate();
    const result = post(uploadRequest(field, "image/" + format, "replacement"));
    await commit.entered;
    if (outcome === "rollback") commit.reject(new Error("Rolled back"));
    else {
      store.controls.lostCommitAck = outcome;
      commit.release();
    }
    await expect(result).rejects.toThrow(outcome === "rollback" ? "Rolled back" : "Commit acknowledgement lost");
    if (outcome === "applied") expect(store.rows.get(row)?.iconUrl).toBe(serve + base + "." + format);
    else expect(store.rows.get(row)).toEqual(previous);
    expect(files.get(png)).toBe(format === "png" ? "replacement" : "published");
    expect(files.get(base + "." + format)).toBe("replacement");
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each(["missing row", "zero affected"])("returns 404 and retains both files after upload (%s)", async cause => {
    const previous = store.seed(folder, "record", serve + png);
    files.set(png, "published");
    mocks.upload.mockImplementationOnce((bytes, key) => {
      const uploaded = put(bytes, key);
      if (cause === "missing row") store.rows.delete(row);
      else store.controls.affectedRows = 0;
      return uploaded;
    });
    expect((await post(uploadRequest(field, "image/webp", "replacement"))).status).toBe(404);
    expect(store.rows.get(row)).toEqual(cause === "missing row" ? undefined : previous);
    expect(files).toEqual(new Map([[png, "published"], [base + ".webp", "replacement"]]));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing record before touching storage", async () => {
    const response = await post(uploadRequest(field, "image/png", "unused"));
    expect(response.status).toBe(404);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("requires the browser session before touching storage", async () => {
    const previous = store.seed(folder, "record", serve + png);
    files.set(png, "published");
    mocks.session.mockResolvedValueOnce(null);
    expect((await post(uploadRequest(field, "image/webp", "replacement"))).status).toBe(401);
    expect(store.rows.get(row)).toEqual(previous);
    expect(files).toEqual(new Map([[png, "published"]]));
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});

describe("listing icon upload", () => {
  it("finishes cleanup before a concurrent replacement can reuse the displaced key", async () => {
    const png = "icons/listings/record.png";
    files.set(png, "original");
    store.seed("listings", "record", serve + png);
    const cleaning = gate();
    mocks.remove.mockImplementation(async (key: string) => {
      if (key === png) await cleaning.wait();
      files.delete(key);
    });

    const first = listing(uploadRequest("listing_id", "image/webp", "first"));
    await cleaning.entered;
    const second = listing(uploadRequest("listing_id", "image/png", "second"));
    try {
      await vi.waitFor(() => expect(mocks.lockTransaction).toHaveBeenCalledTimes(2));
      expect(mocks.upload).toHaveBeenCalledTimes(1);
    } finally {
      cleaning.release();
    }
    expect((await Promise.all([first, second])).map(response => response.status)).toEqual([200, 200]);
    expect(store.rows.get("listings/record")?.iconUrl).toBe(serve + png);
    expect(files).toEqual(new Map([[png, "second"]]));
  });

  it("returns the committed replacement when deleting the previous file fails", async () => {
    const png = "icons/listings/record.png";
    const webp = "icons/listings/record.webp";
    store.seed("listings", "record", serve + png);
    files.set(png, "published");
    mocks.remove.mockImplementation(key => {
      if (key === png) throw new Error("Delete failed");
      files.delete(key);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await listing(uploadRequest("listing_id", "image/webp", "replacement"));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { url: serve + webp, key: webp } });
      expect(store.rows.get("listings/record")?.iconUrl).toBe(serve + webp);
      expect(files).toEqual(new Map([[png, "published"], [webp, "replacement"]]));
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});
