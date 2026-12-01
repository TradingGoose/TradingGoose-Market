import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { updateListingSchema } from "@/lib/admin/entity-inputs";

import { schema, type MarketTransaction } from "@tradinggoose/db";
import { withEntityTransaction } from "@/lib/db/entity";
import { withIconStorageLock, withMarketHoursWriteLock } from "@/lib/db/locks";
import { AccessResponseError } from "@/lib/market-api/core/access";

import { cleanupIcon } from "@/lib/admin/entity-icons";
import {
  fetchListingsFromDb,
  extractPgConstraint,
  resolveCurrencyId,
  resolveExchId,
  resolveMarketId,
  resolveExchIds
} from "../lib";
import { createSystemAdminRoutePolicy } from "@/lib/market-api/core/entity-route";
import { normalizeNullableString, extractPgErrorCode } from "@/lib/api-utils";


const routePolicy = createSystemAdminRoutePolicy("/api/listings/[id]");

type UpdateListingInput = z.infer<typeof updateListingSchema>;

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await routePolicy.authorize(request);
  if (auth.error) return auth.error;

  const { id: listingId } = await params;

  if (!listingId) {
    return NextResponse.json({ error: "Listing id is required." }, { status: 400 });
  }

  let payload: UpdateListingInput;
  try {
    const body = await request.json();
    if (body && typeof body === "object" && "iconUrl" in body) {
      const iconUrl = (body as { iconUrl?: unknown }).iconUrl;
      if (typeof iconUrl === "string" ? iconUrl.trim().length > 0 : iconUrl != null) {
        return NextResponse.json(
          { error: "iconUrl can only be set via the upload endpoint." },
          { status: 400 }
        );
      }
    }
    payload = updateListingSchema.parse(body);
  } catch (error) {
    const message = error instanceof z.ZodError ? error.errors[0]?.message ?? "Invalid payload." : "Invalid payload.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const save = async () => {
    const updated = await withEntityTransaction(tx => updateListing(tx, listingId, payload));
    if (updated instanceof Response) return updated;
    if (updated.removedIcon) await cleanupIcon("listing", listingId, updated.removedIcon);
    return NextResponse.json({ data: updated.listing });
  };
  try {
    return payload.iconUrl === undefined ? await save() : await withIconStorageLock("listing", listingId, save);
  } catch (error) {
    if (error instanceof AccessResponseError) return error.response;
    const code = extractPgErrorCode(error);
    if (code === "23505" || extractPgConstraint(error) === "listings_base_quote_primary_exch_idx") {
      return NextResponse.json(
        { error: "Listing already exists for the same base, quote, primary exchange, asset class, and market." },
        { status: 409 }
      );
    }
    if (code === "23503") {
      return NextResponse.json({ error: "Primary exchange or quote currency not found." }, { status: 400 });
    }
    console.error("[listings:update] API error:", error);
    return NextResponse.json({ error: "Failed to update listing." }, { status: 500 });
  }
}

async function updateListing(tx: MarketTransaction, listingId: string, payload: UpdateListingInput) {
  const updateData: Record<string, unknown> = {};
  const [existingRow] = await tx
    .select({
      iconUrl: schema.listings.iconUrl,
      base: schema.listings.base,
      quote: schema.listings.quote,
      marketId: schema.listings.marketId,
      primaryExchId: schema.listings.primaryExchId,
      assetClass: schema.listings.assetClass
    })
    .from(schema.listings)
    .where(eq(schema.listings.id, listingId))
    .for("update");
  if (!existingRow) return NextResponse.json({ error: "Listing not found." }, { status: 404 });

  if (payload.base !== undefined) {
    updateData.base = payload.base;
  }
  if (payload.quote !== undefined) {
    const normalized = normalizeNullableString(payload.quote);
    const currencyId = await resolveCurrencyId(normalized ?? null);
    if (normalized && !currencyId) {
      return NextResponse.json({ error: "Quote currency not found." }, { status: 400 });
    }
    updateData.quote = currencyId;
  }
  if (payload.name !== undefined) {
    updateData.name = normalizeNullableString(payload.name);
  }
  if (payload.marketId !== undefined) {
    const normalized = normalizeNullableString(payload.marketId);
    const resolvedMarketId = await resolveMarketId(normalized ?? null);
    if (normalized && !resolvedMarketId) {
      return NextResponse.json({ error: "Market not found." }, { status: 400 });
    }
    updateData.marketId = resolvedMarketId;
  }
  if (payload.primaryExchId !== undefined) {
    const normalized = normalizeNullableString(payload.primaryExchId);
    const resolvedExchId = await resolveExchId(normalized ?? null);
    if (normalized && !resolvedExchId) {
      return NextResponse.json({ error: "Primary exchange not found." }, { status: 400 });
    }
    updateData.primaryExchId = resolvedExchId;
  }
  if (payload.secondaryExchIds !== undefined) {
    const deduped = Array.from(new Set(payload.secondaryExchIds));
    const resolvedSecondary = await resolveExchIds(deduped);
    if (deduped.length && resolvedSecondary.length !== deduped.length) {
      return NextResponse.json({ error: "One or more secondary exchanges were not found." }, { status: 400 });
    }
    updateData.secondaryExchIds = resolvedSecondary;
  }
  if (payload.active !== undefined) {
    updateData.active = payload.active;
  }
  if (payload.assetClass !== undefined) {
    updateData.assetClass = payload.assetClass;
  }
  if (payload.iconUrl !== undefined) {
    updateData.iconUrl = null;
  }

  if (Object.keys(updateData).length === 0) {
    return NextResponse.json({ error: "No valid fields to update." }, { status: 400 });
  }

  const nextBase = (updateData.base as string | undefined) ?? existingRow.base;
  const nextQuote = (updateData.quote as string | null | undefined) ?? existingRow.quote;
  const nextMarketId = (updateData.marketId as string | null | undefined) ?? existingRow.marketId;
  const nextPrimaryExchId =
    (updateData.primaryExchId as string | null | undefined) ?? existingRow.primaryExchId;
  const nextAssetClass = (updateData.assetClass as string | undefined) ?? existingRow.assetClass;

  if (nextPrimaryExchId) {
    const duplicate = (await tx.execute(sql`
      SELECT id
      FROM listings
      WHERE base = ${nextBase}
        AND ${nextQuote === null ? sql`quote IS NULL` : sql`quote = ${nextQuote}`}
        AND ${nextMarketId === null ? sql`market_id IS NULL` : sql`market_id = ${nextMarketId}`}
        AND primary_exch_id = ${nextPrimaryExchId}
        AND asset_class = ${nextAssetClass}
        AND id <> ${listingId}
      LIMIT 1
    `)) as { id: string }[];

    if (duplicate.length) {
      return NextResponse.json(
        {
          error: "Listing already exists for the same base, quote, primary exchange, asset class, and market.",
          conflictId: duplicate[0]?.id ?? null
        },
        { status: 409 }
      );
    }
  }

  const result = await tx.update(schema.listings)
    .set({ ...updateData, updatedAt: sql`now()` })
    .where(eq(schema.listings.id, listingId))
    .returning({ id: schema.listings.id });
  if (result.length !== 1) {
    return NextResponse.json({ error: "Listing not found." }, { status: 404 });
  }

  const { data: [listing] } = await fetchListingsFromDb({ page: 1, pageSize: 1, exactId: listingId });
  return { listing, removedIcon: payload.iconUrl !== undefined ? existingRow.iconUrl : null };
}

export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } | Promise<{ id: string }> }
) {
  const auth = await routePolicy.authorize(_request);
  if (auth.error) return auth.error;


  const { id: listingId } = await params;
  if (!listingId) {
    return NextResponse.json({ error: "Listing id is required." }, { status: 400 });
  }

  try {
    return await withIconStorageLock("listing", listingId, async () => {
      const [deleted] = await withMarketHoursWriteLock(tx =>
        tx.delete(schema.listings).where(eq(schema.listings.id, listingId)).returning({ iconUrl: schema.listings.iconUrl })
      );
      if (!deleted) return NextResponse.json({ error: "Listing not found." }, { status: 404 });
      if (deleted.iconUrl) await cleanupIcon("listing", listingId, deleted.iconUrl);
      return NextResponse.json({ data: { id: listingId } });
    });
  } catch (error) {
    if (error instanceof AccessResponseError) return error.response;
    const message = error instanceof Error ? error.message : "Failed to delete listing.";
    console.error("[listings:delete] API error:", message);
    return NextResponse.json({ error: "Failed to delete listing." }, { status: 500 });
  }
}

export const OPTIONS = routePolicy.options;
export const GET = routePolicy.get;
export const HEAD = routePolicy.rejectHead;
export const POST = routePolicy.post;
export const PUT = routePolicy.put;
