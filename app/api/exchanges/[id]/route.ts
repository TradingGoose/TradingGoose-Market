import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { updateExchangeSchema } from "@/lib/admin/entity-inputs";

import { schema } from "@tradinggoose/db";
import { requireEntityDatabase } from "@/lib/db/entity";
import { withMarketHoursWriteLock } from "@/lib/db/locks";

import { fetchExchangesFromDb } from "../lib";
import { createSystemAdminRoutePolicy } from "@/lib/market-api/core/entity-route";


const routePolicy = createSystemAdminRoutePolicy("/api/exchanges/[id]");

type UpdateExchangeInput = z.infer<typeof updateExchangeSchema>;

function normalizeNullable(value: UpdateExchangeInput[keyof UpdateExchangeInput]) {
  if (value === undefined) return undefined;
  if (value === "") return null;
  return value as string | null;
}

function parseOptionalDate(value?: string | null) {
  const normalized = normalizeNullable(value);
  if (!normalized) return null;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid date value.");
  }
  return parsed;
}

export async function PATCH(
  request: Request,
  { params }: { params: { id: string } | Promise<{ id: string }> }
) {
  const auth = await routePolicy.authorize(request);
  if (auth.error) return auth.error;


  const { id: exchangeId } = await params;
  if (!exchangeId) {
    return NextResponse.json({ error: "Exchange id is required." }, { status: 400 });
  }

  let payload: UpdateExchangeInput;
  try {
    payload = updateExchangeSchema.parse(await request.json());
  } catch (error) {
    const message = error instanceof z.ZodError ? error.errors[0]?.message ?? "Invalid payload." : "Invalid payload.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const updateData: Record<string, unknown> = {};

  if (payload.mic !== undefined) updateData.mic = payload.mic;
  if (payload.name !== undefined) updateData.name = normalizeNullable(payload.name);
  if (payload.lei !== undefined) updateData.lei = normalizeNullable(payload.lei);
  if (payload.url !== undefined) updateData.url = normalizeNullable(payload.url);
  try {
    if (payload.createdAt !== undefined) updateData.createdAt = parseOptionalDate(payload.createdAt);
    if (payload.expiredAt !== undefined) updateData.expiredAt = parseOptionalDate(payload.expiredAt);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid date value.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
  if (payload.countryId !== undefined) updateData.countryId = normalizeNullable(payload.countryId);
  if (payload.cityId !== undefined) updateData.cityId = normalizeNullable(payload.cityId);
  if (payload.active !== undefined) updateData.active = payload.active;
  if (payload.isSegment !== undefined) updateData.isSegment = payload.isSegment;
  if (payload.parentId !== undefined) updateData.parentId = normalizeNullable(payload.parentId);
  if (payload.isSegment === false) updateData.parentId = null;

  if (Object.keys(updateData).length === 0) {
    return NextResponse.json({ error: "No valid fields to update." }, { status: 400 });
  }

  try {
    const result = await requireEntityDatabase()
      .update(schema.exchanges)
      .set({ ...updateData, updatedAt: sql`now()` })
      .where(eq(schema.exchanges.id, exchangeId))
      .returning({ id: schema.exchanges.id });

    if (!result.length) {
      return NextResponse.json({ error: "Exchange not found." }, { status: 404 });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update exchange.";
    console.error("[exchanges:update] API error:", message);
    return NextResponse.json({ error: "Failed to update exchange." }, { status: 500 });
  }

  const refreshed = await fetchExchangesFromDb({
    page: 1,
    pageSize: 1,
    id: exchangeId
  });

  const updatedExchange = refreshed.data.find(row => row.id === exchangeId) ?? null;
  return NextResponse.json({ data: updatedExchange });
}

export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } | Promise<{ id: string }> }
) {
  const auth = await routePolicy.authorize(_request);
  if (auth.error) return auth.error;


  const { id: exchangeId } = await params;
  if (!exchangeId) {
    return NextResponse.json({ error: "Exchange id is required." }, { status: 400 });
  }

  try {
    const [deleted] = await withMarketHoursWriteLock(async tx => {
      await tx.update(schema.marketHours).set({ exchId: null }).where(eq(schema.marketHours.exchId, exchangeId));
      return tx.delete(schema.exchanges).where(eq(schema.exchanges.id, exchangeId)).returning({ id: schema.exchanges.id });
    });
    if (!deleted) return NextResponse.json({ error: "Exchange not found." }, { status: 404 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to delete exchange.";
    console.error("[exchanges:delete] API error:", message);
    return NextResponse.json({ error: "Failed to delete exchange." }, { status: 500 });
  }

  return NextResponse.json({ data: { id: exchangeId } });
}

export const OPTIONS = routePolicy.options;
export const GET = routePolicy.get;
export const HEAD = routePolicy.rejectHead;
export const POST = routePolicy.post;
export const PUT = routePolicy.put;
