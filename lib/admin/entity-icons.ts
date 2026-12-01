import { eq, sql } from "drizzle-orm";
import mime from "mime";
import { schema } from "@tradinggoose/db";
import { deleteFile, extractStorageKey, uploadFile } from "@uploads/core/storage-client";
import { withEntityTransaction } from "@/lib/db/entity";

const iconTables = {
  chain: schema.chains,
  country: schema.countries,
  crypto: schema.cryptos,
  currency: schema.currencies,
  listing: schema.listings
};
const allowedTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];

export async function cleanupIcon(path: string | null) {
  try {
    const target = extractStorageKey(path);
    if (target) await deleteFile(target.key, target.provider);
  } catch (error) {
    console.error("[icons:cleanup] Failed to delete icon.", error);
  }
}

export async function uploadEntityIcon(request: Request, entity: keyof typeof iconTables) {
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
  const where = eq(table.id, id.trim());
  const bytes = Buffer.from(await file.arrayBuffer());
  const uploaded = await uploadFile(bytes, `${entity}.${mime.getExtension(file.type) ?? "png"}`, file.type, bytes.length);
  let pointerUpdated = false;
  try {
    await withEntityTransaction(async tx => {
      const [current] = await tx.select({ iconUrl: table.iconUrl }).from(table).where(where).for("update");
      if (!current) return;
      const updated = await tx.update(table).set({
        iconUrl: uploaded.path,
        updatedAt: sql`now()`,
        ...(entity === "listing" || entity === "crypto" ? { logoMissing: false, logoCheckedAt: sql`now()` } : {})
      }).where(where).returning({ id: table.id });
      pointerUpdated = updated.length === 1;
    });
  } finally {
    // A lost commit acknowledgement can still mean the new URL was published.
    if (!pointerUpdated) await cleanupIcon(uploaded.path);
  }
  if (!pointerUpdated) {
    return Response.json({ error: `${entity[0].toUpperCase()}${entity.slice(1)} not found.` }, { status: 404 });
  }
  return Response.json({ data: { url: uploaded.path, key: uploaded.key } });
}
