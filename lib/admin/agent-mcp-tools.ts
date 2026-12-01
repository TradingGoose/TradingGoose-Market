import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { adminEntityCall, withEntityTransaction } from "@/lib/db/entity";
import { getMarketRuntimeConfig } from "@/lib/environment";
import type { AdminToolAccess } from "@/lib/market-api/core/access";
import * as inputs from "./entity-inputs";
import { createMarketHoursSchema, updateMarketHoursSchema } from "@/app/api/market-hours/input";
import * as chainCollection from "@/app/api/chains/route";
import * as chainItem from "@/app/api/chains/[id]/route";
import * as cityCollection from "@/app/api/cities/route";
import * as cityItem from "@/app/api/cities/[id]/route";
import * as countryCollection from "@/app/api/countries/route";
import * as countryItem from "@/app/api/countries/[id]/route";
import * as cryptoCollection from "@/app/api/cryptos/route";
import * as cryptoItem from "@/app/api/cryptos/[id]/route";
import * as currencyCollection from "@/app/api/currencies/route";
import * as currencyItem from "@/app/api/currencies/[id]/route";
import * as exchangeCollection from "@/app/api/exchanges/route";
import * as exchangeItem from "@/app/api/exchanges/[id]/route";
import * as listingCollection from "@/app/api/listings/route";
import * as listingItem from "@/app/api/listings/[id]/route";
import * as marketCollection from "@/app/api/markets/route";
import * as marketItem from "@/app/api/markets/[id]/route";
import * as timeZoneCollection from "@/app/api/time-zones/route";
import * as timeZoneItem from "@/app/api/time-zones/[id]/route";
import * as marketHoursCollection from "@/app/api/market-hours/route";
import * as marketHoursItem from "@/app/api/market-hours/[id]/route";
import { POST as uploadChainIcon } from "@/app/api/uploads/chain-icon/route";
import { POST as uploadCountryIcon } from "@/app/api/uploads/country-icon/route";
import { POST as uploadCryptoIcon } from "@/app/api/uploads/crypto-icon/route";
import { POST as uploadCurrencyIcon } from "@/app/api/uploads/currency-icon/route";
import { POST as uploadListingIcon } from "@/app/api/uploads/listing-icon/route";

type Handler = (request: Request) => Promise<Response>;
type ItemHandler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;
type CollectionPage = { data: { id: string }[]; total: number };

type TransactionOwner = "dispatch" | "handler";

function jsonRequest(method: string, data: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

export function createAdminMcpServer(access: AdminToolAccess) {
  const server = new McpServer({ name: "TradingGoose-Market", version: "0.1.0" });
  const id = z.string().trim().min(1);
  async function dispatch(path: string, handler: Handler, init?: RequestInit, owner: TransactionOwner = "dispatch") {
    const request = new Request(new URL(path, getMarketRuntimeConfig().appUrl), init);
    const invoke = async () => {
      const response = await handler(request);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      return response.json();
    };
    // Storage handlers open the authorized transaction around their database work.
    return adminEntityCall.run({ ...access, request }, () => owner === "handler" ? invoke() : withEntityTransaction(invoke));
  }

  async function result(work: () => Promise<Record<string, unknown>>) {
    const payload = await work();
    return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], structuredContent: payload };
  }

  function registerEntity(
    name: string, path: string, collection: { GET: Handler; POST: Handler },
    item: { PATCH: ItemHandler; DELETE: ItemHandler }, create: z.ZodTypeAny, edit: z.ZodTypeAny,
    filterNames: string, itemTransaction: TransactionOwner = "dispatch"
  ) {
    function list(page: number, pageSize: number, filters?: Record<string, string>): Promise<CollectionPage> {
      const query = new URLSearchParams({ ...filters, page: String(page), pageSize: String(pageSize) });
      return dispatch(`${path}?${query}`, collection.GET);
    }

    server.registerTool(`${name}_list`, {
      description: `List ${name} records by page.`,
      inputSchema: {
        page: z.number().int().positive().default(1),
        pageSize: z.number().int().positive().default(10),
        filters: z.record(z.string()).describe(`Table filters: ${filterNames}`).optional()
      }
    }, ({ page, pageSize, filters }) => result(() => list(page, pageSize, filters)));

    server.registerTool(`${name}_read`, {
      description: `Read one ${name} record by exact ID.`, inputSchema: { id }
    }, ({ id }) => result(async () => {
      const { data: [row] } = await list(1, 1, { exactId: id });
      if (!row) throw new Error(`${name} not found: ${id}`);
      return { data: row };
    }));

    server.registerTool(`${name}_create`, {
      description: `Create a ${name} record.`, inputSchema: { data: create }
    }, ({ data }) => result(() => dispatch(path, collection.POST, jsonRequest("POST", data))));

    server.registerTool(`${name}_edit`, {
      description: `Update fields of a ${name} record.`, inputSchema: { id, data: edit }
    }, ({ id, data }) => result(() => dispatch(`${path}/${encodeURIComponent(id)}`,
      request => item.PATCH(request, { params: Promise.resolve({ id }) }), jsonRequest("PATCH", data), itemTransaction
    )));

    server.registerTool(`${name}_delete`, {
      description: `Delete a ${name} record by ID.`, inputSchema: { id }
    }, ({ id }) => result(() => dispatch(`${path}/${encodeURIComponent(id)}`,
      request => item.DELETE(request, { params: Promise.resolve({ id }) }), { method: "DELETE" }, itemTransaction
    )));
  }

  function registerIcon(name: string, idField: string, handler: Handler) {
    server.registerTool(`${name}_upload_icon`, {
      description: `Upload a ${name} icon (up to 512 KiB).`,
      inputSchema: { id, contentType: z.string().min(1), base64: z.string().base64() }
    }, ({ id, contentType, base64 }) => result(() => {
      const form = new FormData();
      form.set(idField, id);
      form.set("file", new Blob([Buffer.from(base64, "base64")], { type: contentType }), "icon");
      return dispatch(`/api/uploads/${name}-icon`, handler, { method: "POST", body: form }, "handler");
    }));
  }

  registerEntity("chain", "/api/chains", chainCollection, chainItem,
    inputs.createChainSchema, inputs.updateChainSchema, "id, code, name");
  registerEntity("city", "/api/cities", cityCollection, cityItem,
    inputs.createCitySchema, inputs.updateCitySchema, "id, name, countryId, timeZoneId");
  registerEntity("country", "/api/countries", countryCollection, countryItem,
    inputs.createCountrySchema, inputs.updateCountrySchema, "id, code, name");
  registerEntity("crypto", "/api/cryptos", cryptoCollection, cryptoItem,
    inputs.createCryptoSchema, inputs.updateCryptoSchema, "id, query, code, name, chainId, assetType");
  registerEntity("currency", "/api/currencies", currencyCollection, currencyItem,
    inputs.createCurrencySchema, inputs.updateCurrencySchema, "id, code, name");
  registerEntity("exchange", "/api/exchanges", exchangeCollection, exchangeItem,
    inputs.createExchangeSchema, inputs.updateExchangeSchema, "id, countryId, cityId, active");
  registerEntity("listing", "/api/listings", listingCollection, listingItem,
    inputs.createListingSchema, inputs.updateListingSchema, "id, assetClass, base, quote, marketId, primaryExchId, countryId, active", "handler");
  registerEntity("market", "/api/markets", marketCollection, marketItem,
    inputs.createMarketSchema, inputs.updateMarketSchema, "id, code, name, countryId, cityId, timeZoneId");
  registerEntity("timezone", "/api/time-zones", timeZoneCollection, timeZoneItem,
    inputs.createTimeZoneSchema, inputs.updateTimeZoneSchema, "id, name, offset");
  registerEntity("market_hours", "/api/market-hours", marketHoursCollection, marketHoursItem,
    createMarketHoursSchema, updateMarketHoursSchema, "id, q, countryId, marketId, assetClass");

  registerIcon("chain", "chainId", uploadChainIcon);
  registerIcon("country", "countryId", uploadCountryIcon);
  registerIcon("crypto", "cryptoId", uploadCryptoIcon);
  registerIcon("currency", "currencyId", uploadCurrencyIcon);
  registerIcon("listing", "listing_id", uploadListingIcon);
  return server;
}
