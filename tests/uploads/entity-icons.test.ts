import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chain } from "@/app/api/uploads/chain-icon/route";
import { POST as country } from "@/app/api/uploads/country-icon/route";
import { POST as crypto } from "@/app/api/uploads/crypto-icon/route";
import { POST as currency } from "@/app/api/uploads/currency-icon/route";
import { POST as listing } from "@/app/api/uploads/listing-icon/route";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), lockTransaction: vi.fn(), upload: vi.fn(), remove: vi.fn()
}));
vi.mock("@/lib/market-api/core/entity-route", () => ({
  createSystemAdminRoutePolicy: () => ({ authorize: async () => ({}) })
}));
vi.mock("@/lib/db/entity", () => ({ withEntityTransaction: mocks.transaction }));
vi.mock("@/lib/environment", () => ({ getMarketRuntimeConfig: () => ({ databaseUrl: "unused" }) }));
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
let iconUrl: string | null;
let exists: boolean;
let failCommit: boolean;

beforeEach(() => {
  files.clear();
  vi.clearAllMocks();
  iconUrl = null;
  exists = true;
  failCommit = false;
  let lockTail = Promise.resolve();
  mocks.lockTransaction.mockImplementation(async work => {
    let release = () => {};
    try {
      return await work({ execute: async () => {
        const previous = lockTail;
        lockTail = new Promise<void>(resolve => { release = resolve; });
        await previous;
      } });
    } finally {
      release();
    }
  });
  mocks.transaction.mockImplementation(async work => {
    let update: { iconUrl: string } | undefined;
    const rows = () => exists ? [{ id: "record", iconUrl }] : [];
    const result = await work({
      select: () => ({ from: () => ({ where: () => ({ for: rows, limit: rows }) }) }),
      update: () => ({ set: (values: { iconUrl: string }) => ({ where: () => ({
        returning: () => { update = values; return [{ id: "record" }]; }
      }) }) })
    });
    if (update) {
      if (failCommit) throw new Error("Commit failed");
      iconUrl = update.iconUrl;
    }
    return result;
  });
  mocks.upload.mockImplementation(async (bytes: Buffer, key: string) => {
    files.set(key, bytes.toString());
    return { path: serve + key, key };
  });
  mocks.remove.mockImplementation(async (key: string) => { files.delete(key); });
});

function uploadRequest(field: string, contentType: string, content: string) {
  const form = new FormData();
  form.set(field, "record");
  form.set("file", new Blob([content], { type: contentType }), "client-filename.txt");
  return new Request("https://market.example.com/upload", { method: "POST", body: form });
}

describe("canonical entity icon replacement", () => {
  it.each([
    ["chains", "chainId", chain],
    ["countries", "countryId", country],
    ["cryptos", "cryptoId", crypto],
    ["currencies", "currencyId", currency],
    ["listings", "listing_id", listing]
  ] as const)("overwrites the canonical %s icon and cleans only that icon's displaced files", async (folder, field, post) => {
    const base = `icons/${folder}/record`;
    const neighbor = `icons/${folder}/record2.gif`;
    files.set(neighbor, "another record");
    files.set(`${base}.jpeg`, "stale format");
    iconUrl = serve + neighbor;

    for (const content of ["first PNG", "replacement PNG"]) {
      const response = await post(uploadRequest(field, "image/png", content));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { key: `${base}.png`, url: serve + `${base}.png` } });
      expect(iconUrl).toBe(serve + `${base}.png`);
      expect(files).toEqual(new Map([[neighbor, "another record"], [`${base}.png`, content]]));
      expect(mocks.remove.mock.calls.map(([key]) => key)).not.toContain(`${base}.png`);
      expect(mocks.remove.mock.calls.map(([key]) => key)).not.toContain(neighbor);
    }

    const changed = await post(uploadRequest(field, "image/webp", "new format"));
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ data: { key: `${base}.webp`, url: serve + `${base}.webp` } });
    expect(iconUrl).toBe(serve + `${base}.webp`);
    expect(files).toEqual(new Map([[neighbor, "another record"], [`${base}.webp`, "new format"]]));
    expect(mocks.upload.mock.calls.map(([, key]) => key)).toEqual([`${base}.png`, `${base}.png`, `${base}.webp`]);
  });

  it("finishes cleanup before a concurrent replacement can reuse the displaced key", async () => {
    const png = "icons/listings/record.png";
    files.set(png, "original");
    iconUrl = serve + png;
    let finishCleanup!: () => void;
    const waiting = new Promise<void>(resolve => { finishCleanup = resolve; });
    mocks.remove.mockImplementation(async (key: string) => {
      if (key === png) await waiting;
      files.delete(key);
    });

    const first = listing(uploadRequest("listing_id", "image/webp", "first"));
    await vi.waitFor(() => expect(mocks.remove.mock.calls.some(([key]) => key === png)).toBe(true));
    const second = listing(uploadRequest("listing_id", "image/png", "second"));
    try {
      await vi.waitFor(() => expect(mocks.lockTransaction).toHaveBeenCalledTimes(2));
      expect(mocks.upload).toHaveBeenCalledTimes(1);
    } finally {
      finishCleanup();
    }
    expect((await Promise.all([first, second])).map(response => response.status)).toEqual([200, 200]);
    expect(iconUrl).toBe(serve + png);
    expect(files).toEqual(new Map([[png, "second"]]));
  });

  it.each(["image/png", "image/webp"])("preserves the published bytes when the %s replacement does not commit", async type => {
    const key = "icons/listings/record.png";
    files.set(key, "published");
    iconUrl = serve + key;
    failCommit = true;
    await expect(listing(uploadRequest("listing_id", type, "replacement"))).rejects.toThrow("Commit failed");
    expect(files.get(key)).toBe("published");
    expect(iconUrl).toBe(serve + key);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("leaves storage untouched when publication is denied", async () => {
    const key = "icons/listings/record.png";
    files.set(key, "published");
    iconUrl = serve + key;
    mocks.transaction.mockRejectedValueOnce(new Error("Grant revoked"));

    await expect(listing(uploadRequest("listing_id", "image/webp", "replacement"))).rejects.toThrow("Grant revoked");
    expect(iconUrl).toBe(serve + key);
    expect(files).toEqual(new Map([[key, "published"]]));
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("reports a storage failure after pointer commit and keeps the previous bytes", async () => {
    const oldKey = "icons/listings/record.png";
    files.set(oldKey, "published");
    iconUrl = serve + oldKey;
    mocks.upload.mockRejectedValueOnce(new Error("Upload failed"));
    await expect(listing(uploadRequest("listing_id", "image/webp", "replacement"))).rejects.toThrow("Upload failed");
    expect(iconUrl).toBe(serve + "icons/listings/record.webp");
    expect(files).toEqual(new Map([[oldKey, "published"]]));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing record before touching storage", async () => {
    exists = false;
    const response = await listing(uploadRequest("listing_id", "image/png", "unused"));
    expect(response.status).toBe(404);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
