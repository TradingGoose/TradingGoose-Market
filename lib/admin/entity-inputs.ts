import { z } from "zod";

export function patchSchema<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  return schema.partial().refine(value => Object.keys(value).length > 0, {
    message: "At least one field must be provided."
  });
}

export const createChainSchema = z.object({
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(255),
  iconUrl: z.union([z.string().url().trim(), z.literal(""), z.null()]).optional()
});

export const updateChainSchema = patchSchema(createChainSchema);

export const createCitySchema = z.object({
  name: z.string().trim().min(1).max(255),
  countryId: z.string().trim().min(1),
  timeZoneId: z.string().trim().min(1)
});

export const updateCitySchema = patchSchema(createCitySchema.extend({
  countryId: z.union([z.string().trim().min(1), z.literal(""), z.null()])
}));

export const createCountrySchema = createChainSchema.extend({ code: z.string().trim().min(2).max(10) });

export const updateCountrySchema = patchSchema(createCountrySchema);

const contractAddressSchema = z.object({
  chainId: z.string().trim().min(1),
  address: z.string().trim().max(255).optional(),
  contractType: z.string().trim().max(255).optional()
});

export const createCryptoSchema = z.object({
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(255),
  contractAddresses: z.array(contractAddressSchema).min(1),
  active: z.boolean().optional(),
  iconUrl: z.union([z.string().url().trim(), z.literal(""), z.null()]).optional()
});

export const updateCryptoSchema = patchSchema(createCryptoSchema);

export const createCurrencySchema = createChainSchema;

export const updateCurrencySchema = patchSchema(createCurrencySchema);

export const createExchangeSchema = z.object({
  mic: z.string().trim().min(1).max(16),
  name: z.union([z.string().trim().max(255), z.literal(""), z.null()]).optional(),
  lei: z.union([z.string().trim().max(32), z.literal(""), z.null()]).optional(),
  url: z.union([z.string().trim().max(2048), z.literal(""), z.null()]).optional(),
  createdAt: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
  expiredAt: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
  countryId: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
  cityId: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
  active: z.boolean().optional(),
  isSegment: z.boolean().optional(),
  parentId: z.union([z.string().trim(), z.literal(""), z.null()]).optional()
});

export const updateExchangeSchema = patchSchema(createExchangeSchema);

const iconUrlSchema = z.union([
  z.string().trim().url(),
  z.string().trim().regex(/^\/|^api\/files\/serve\/|^icons\//i),
  z.literal(""),
  z.null()
]);

export const createListingSchema = z.object({
  base: z.string().trim().min(1).max(64),
  quote: z.union([z.string().trim().max(32), z.literal(""), z.null()]).optional(),
  name: z.union([z.string().trim().max(255), z.literal(""), z.null()]).optional(),
  marketId: z.union([z.string().trim().min(1), z.literal(""), z.null()]).optional(),
  primaryExchId: z.union([z.string().trim().min(1), z.literal(""), z.null()]).optional(),
  secondaryExchIds: z.array(z.string().trim().min(1)).max(50).optional(),
  active: z.boolean().optional(),
  assetClass: z
    .enum(["stock", "etf", "indice", "mutualfund", "future"])
    .optional(),
  iconUrl: iconUrlSchema.optional()
});

export const updateListingSchema = patchSchema(createListingSchema);

export const createMarketSchema = z.object({
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(255),
  countryId: z.string().trim().min(1),
  cityId: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
  timeZoneId: z.union([z.string().trim(), z.literal(""), z.null()]).optional(),
  url: z.union([z.string().trim().max(2048), z.literal(""), z.null()]).optional()
});

export const updateMarketSchema = patchSchema(createMarketSchema.extend({
  countryId: z.union([z.string().trim().min(1), z.literal(""), z.null()])
}));

export const createTimeZoneSchema = z.object({
  name: z.string().trim().min(1).max(255),
  offset: z.string().trim().min(1).max(32),
  offsetDst: z.string().trim().min(1).max(32).nullable().optional(),
  observesDst: z.boolean().optional()
});

export const updateTimeZoneSchema = patchSchema(createTimeZoneSchema);
