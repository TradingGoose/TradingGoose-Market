import { eq, getTableName, sql } from "drizzle-orm";
import mime from "mime";
import { schema } from "@tradinggoose/db";
import { deleteFile, extractStorageKey, uploadFileWithKey } from "@uploads/core/storage-client";
import { withEntityTransaction } from "@/lib/db/entity";
import { withIconStorageLock } from "@/lib/db/locks";

const iconTables = {
  chain: schema.chains,
  country: schema.countries,
  crypto: schema.cryptos,
  currency: schema.currencies,
  listing: schema.listings
};
const allowedTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];
const iconExtensions = ["png", "jpg", "jpeg", "webp", "gif", "svg"];

type IconEntity = keyof typeof iconTables;

function iconBase(entity: IconEntity, id: string) {
  return `icons/${getTableName(iconTables[entity])}/${id}`;
}

export async function cleanupIcon(entity: IconEntity, id: string, previousUrl: string | null, activeKey?: string) {
  const previous = extractStorageKey(previousUrl);
  const base = iconBase(entity, id);
  const owned = iconExtensions.map(ext => `${base}.${ext}`);
  const stale = activeKey ? owned.filter(key => key !== activeKey) : owned.filter(key => key === previous?.key);
  await Promise.all(stale.map(async key => {
    try {
      await deleteFile(key, key === previous?.key ? previous.provider : undefined);
    } catch (error) {
      console.error("[icons:cleanup] Failed to delete icon.", error);
    }
  }));
}

export async function uploadEntityIcon(request: Request, entity: IconEntity) {
  const form = await request.formData();
  const idField = entity === "listing" ? "listing_id" : `${entity}Id`;
  const id = form.get(idField);
  const file = form.get("file");
  if (typeof id !== "string" || !id.trim() || !file || typeof file === "string") {
    return Response.json({ error: `${idField} and file are required.` }, { status: 400 });
  }
  if (file.size > 512 * 1024) return Response.json({ error: "File too large (max 512KB)." }, { status: 413 });
  if (!allowedTypes.includes(file.type)) return Response.json({ error: "Unsupported file type." }, { status: 415 });

  const table = iconTables[entity];
  const entityId = id.trim();
  const where = eq(table.id, entityId);
  const bytes = Buffer.from(await file.arrayBuffer());
  const notFound = () => Response.json({ error: `${entity[0].toUpperCase()}${entity.slice(1)} not found.` }, { status: 404 });

  return withIconStorageLock(entity, entityId, async () => {
    const [target] = await withEntityTransaction(tx =>
      tx.select({ iconUrl: table.iconUrl }).from(table).where(where).limit(1)
    );
    if (!target) return notFound();

    const key = `${iconBase(entity, entityId)}.${mime.getExtension(file.type) ?? "png"}`;
    const uploaded = await uploadFileWithKey(bytes, key, file.type, bytes.length);
    const previous = await withEntityTransaction(async tx => {
      const [current] = await tx.select({ iconUrl: table.iconUrl }).from(table).where(where).for("update");
      if (!current) return null;
      const updated = await tx.update(table).set({
        iconUrl: uploaded.path,
        updatedAt: sql`now()`,
        ...(entity === "listing" || entity === "crypto" ? { logoMissing: false, logoCheckedAt: sql`now()` } : {})
      }).where(where).returning({ id: table.id });
      return updated.length === 1 ? current : null;
    });
    if (!previous) return notFound();

    // Until commit is confirmed, either canonical file may still be in use.
    await cleanupIcon(entity, entityId, previous.iconUrl, uploaded.key);
    return Response.json({ data: { url: uploaded.path, key: uploaded.key } });
  });
}
