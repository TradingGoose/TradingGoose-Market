import type { MarketTransaction } from "@tradinggoose/db";
import { marketApiKeys, marketApiUsageCompletion, marketApiUsageEvent, subscription, user, userStats } from "@tradinggoose/db/schema";
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decimalUsdToNanoUsd, nanoUsdToDecimalUsd } from "@/lib/billing/money";
import { handleMarketSubscriptionDeleted } from "@/lib/billing/webhooks/subscription";
import { handleKeyedMarketRoute } from "@/lib/market-api/core/access";
import { resolveKeyedMarketRoute } from "@/lib/market-api/core/manifest";
import { usageStripeFixture } from "./stripe-usage-fixture";

const initialStats = vi.hoisted(() => ({
  id: "stats_1", usageOwnerId: "owner_1", userId: "user_1", billingReferenceId: "user_1",
  grantedOnboardingAllowanceUsd: "25", customUsageLimit: "25", currentPeriodCost: "7", currentPeriodRequestQuantity: "7",
  billedOverageThisPeriod: "0", lastPeriodCost: "0", totalCost: "0", totalRequestQuantity: "0",
}));

const state = vi.hoisted(() => ({
  stats: { ...initialStats },
  events: [] as Array<typeof marketApiUsageEvent.$inferInsert>,
  readCost: "1",
  local: null as Record<string, unknown> | null,
  userCustomerId: "cus_market",
  paymentMethodId: "pm_market" as string | null,
  priceId: "price_market_payg",
  listResults: [] as Array<Array<{ id: string }>>,
  providers: new Map<string, Record<string, unknown>>(),
  list: vi.fn(),
  retrieve: vi.fn(),
  create: vi.fn(),
  validatePrice: vi.fn(),
  ensureCustomerState: vi.fn(),
  ensureStripeCustomer: vi.fn(),
  liveCustomer: vi.fn(),
  transaction: vi.fn(),
  lockTail: Promise.resolve(),
  transactionCount: 0,
  beforeTransaction: null as null | ((transactionNumber: number) => void),
}));

vi.mock("@/lib/db/locks", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/db/locks")>(),
  withBillingSubjectLock: async (_userId: string, callback: (database: unknown) => Promise<unknown>) => {
    const prior = state.lockTail;
    let release!: () => void;
    state.lockTail = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    try {
      return await state.transaction(callback);
    } finally {
      release();
    }
  },
}));

vi.mock("@/lib/environment", () => ({
  getMarketRuntimeConfig: () => ({
    billing: { enabled: true, stripePriceId: state.priceId, onboardingAllowanceUsd: "25", invoiceThresholdUsd: "100",
      usdPer1000Reads: String(Number(state.readCost) * 1000), requestNanoUsd: decimalUsdToNanoUsd(state.readCost) },
  }),
}));

vi.mock("@/lib/db/runtime", () => ({ requireDatabase: () => ({ ...transactionFixture(), transaction: state.transaction }) }));
vi.mock("@/lib/unkey/runtime", () => ({ getMarketKeyProvider: () => ({
  verifyKey: async () => ({ valid: true, code: "VALID", keyId: "key_1", permissions: ["market.public"], ratelimits: [] }),
}) }));

vi.mock("@/lib/billing/customer-state", () => ({
  ensureMarketCustomerState: state.ensureCustomerState,
  ensureStripeUserCustomer: state.ensureStripeCustomer,
}));

vi.mock("@/lib/billing/stripe-client", () => ({
  requireEnabledStripeClient: () => stripeFixture(),
  validateMarketStripePrice: state.validatePrice,
}));

import {
  activateMarketPayg,
  PaygActivationError,
} from "../../lib/billing/activation";
import {
  getPaygActivationAttemptId,
  withPaygActivationAttemptId,
  withoutPaygActivationAttemptId,
} from "../../lib/billing/subscription";

beforeEach(() => {
  state.stats = { ...initialStats };
  state.readCost = "1";
  state.events.length = 0;
  state.local = localSubscription();
  state.userCustomerId = "cus_market";
  state.paymentMethodId = "pm_market";
  state.priceId = "price_market_payg";
  state.listResults = [];
  state.providers.clear();
  state.transactionCount = 0;
  state.lockTail = Promise.resolve();
  state.beforeTransaction = null;
  state.list.mockReset().mockImplementation(() => state.listResults.shift() ?? []);
  state.retrieve.mockReset().mockImplementation(async (id: string) => {
    const provider = state.providers.get(id);
    if (!provider) throw new Error(`Missing provider fixture ${id}`);
    return provider;
  });
  state.create.mockReset();
  state.validatePrice.mockReset().mockResolvedValue({ id: "price_market_payg" });
  state.ensureCustomerState.mockReset().mockImplementation(async () => ({ subscription: { ...state.local } }));
  state.ensureStripeCustomer.mockReset().mockResolvedValue(undefined);
  state.liveCustomer.mockReset().mockImplementation(async (id: string) => ({
    id,
    invoice_settings: { default_payment_method: state.paymentMethodId },
  }));
  state.transaction.mockReset().mockImplementation(async (callback) => {
    state.transactionCount += 1;
    state.beforeTransaction?.(state.transactionCount);
    return callback(transactionFixture());
  });
});

describe("PAYG activation lifecycle", () => {
  it("charges only paid reads and debits new free usage once across reactivations", async () => {
    Object.assign(state.stats, { currentPeriodCost: "0", currentPeriodRequestQuantity: "0" });
    const stripe = usageStripeFixture();
    state.list.mockImplementation(() => [...state.providers.values()]);
    state.create.mockImplementation(async () => {
      const provider = { ...providerSubscription(), id: `sub_${state.providers.size + 1}` };
      state.providers.set(provider.id, provider);
      return provider;
    });
    const activate = () => activateMarketPayg("user_1");
    const cancel = async (id: string) => {
      const provider = state.providers.get(id)!;
      Object.assign(provider, { status: "canceled", default_payment_method: "pm_market" });
      await handleMarketSubscriptionDeleted(stripe.client, provider as unknown as Stripe.Subscription);
      expect(state.local?.stripeSubscriptionId).toBeNull();
    };
    const read = async (cost: string) => {
      state.readCost = cost;
      const request = new Request("https://market.test/api/search/countries?version=v1", { headers: { "x-api-key": "test" } });
      const response = await handleKeyedMarketRoute(request, resolveKeyedMarketRoute("/api/search/countries")!, async () => Response.json({}));
      expect(response.status).toBe(200);
    };
    const balance = (grant: string, used: string, last: string) => {
      expect(state.stats).toMatchObject({ grantedOnboardingAllowanceUsd: grant, customUsageLimit: "25", currentPeriodCost: used, lastPeriodCost: last });
    };

    await read("7");
    balance("25", "7", "0");
    const first = await activate();
    balance("18", "0", "7");
    await read("4");
    await cancel(first.stripeSubscriptionId!);
    balance("18", "7", "4");
    expect(stripe.charges).toEqual([400]);
    const immediate = await activate();
    balance("18", "0", "4");
    await cancel(immediate.stripeSubscriptionId!);
    await read("3");
    balance("18", "10", "4");
    const next = await activate();
    balance("15", "0", "3");
    await cancel(next.stripeSubscriptionId!);
    await activate();
    balance("15", "0", "3");
    expect(stripe.charges).toEqual([400]);
    expect(state.events.map(event => [event.stripeSubscriptionId, event.billableCostUsd])).toEqual([
      [null, "7"], [first.stripeSubscriptionId, "4"], [null, "3"],
    ]);
  });

  it("validates the configured Price before provisioning a Stripe Customer", async () => {
    const incompatible = new Error("Configured Market PAYG Stripe Price is incompatible");
    state.validatePrice.mockRejectedValueOnce(incompatible);

    await expect(activateMarketPayg("user_1")).rejects.toBe(incompatible);

    expect(state.validatePrice).toHaveBeenCalledWith(expect.anything());
    expect(state.ensureStripeCustomer).not.toHaveBeenCalled();
    expect(state.liveCustomer).not.toHaveBeenCalled();
  });

  it("binds one exact active provider result and removes only the attempt metadata", async () => {
    state.listResults.push([]);
    const provider = providerSubscription();
    state.providers.set(String(provider.id), provider);
    state.create.mockResolvedValue(provider);

    const result = await activateMarketPayg("user_1");

    expect(result).toEqual({
      success: true,
      status: "activated",
      stripeSubscriptionId: "sub_provider",
    });
    expect(state.local).toEqual(
      expect.objectContaining({
        stripeCustomerId: "cus_market",
        stripeSubscriptionId: "sub_provider",
        status: "active",
        metadata: { retained: "value" },
      }),
    );
    expect(state.stats).toMatchObject({ grantedOnboardingAllowanceUsd: "18", currentPeriodCost: "0", lastPeriodCost: "7" });
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_market",
        items: [{ price: "price_market_payg", quantity: 1 }],
        metadata: {
          paygActivationAttemptId: expect.any(String),
          userId: "user_1",
          subscriptionId: "sub_default_user_1",
          referenceId: "user_1",
        },
      }),
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(
          /^payg-activate:sub_default_user_1:[0-9a-f-]+:cus_market$/,
        ),
      }),
    );
    expect(state.create.mock.calls[0][0]).not.toHaveProperty("default_payment_method");
  });

  it("retries the identical create payload after a lost response and a Customer card change", async () => {
    const provider = providerSubscription();
    state.providers.set(String(provider.id), provider);
    let frozenParameters: string | undefined;
    let frozenKey: string | undefined;
    state.create.mockImplementation(async (parameters, options) => {
      const serialized = JSON.stringify(parameters);
      if (!frozenParameters) {
        frozenParameters = serialized;
        frozenKey = options.idempotencyKey;
        throw new Error("create response lost");
      }
      if (serialized !== frozenParameters || options.idempotencyKey !== frozenKey) {
        throw new Error("Stripe idempotency parameter mismatch");
      }
      return provider;
    });
    await expect(activateMarketPayg("user_1")).rejects.toThrow("create response lost");
    state.paymentMethodId = "pm_repaired";
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ status: "activated" });
    expect(state.create).toHaveBeenCalledTimes(2);
    expect(state.create.mock.calls[0][0]).not.toHaveProperty("default_payment_method");
    expect(state.create.mock.calls[1]).toEqual(state.create.mock.calls[0]);
  });

  it("creates with a fresh attempt after a lost response and confirmed Customer replacement", async () => {
    const original = providerSubscription();
    const replacement = { ...providerSubscription({ customer: "cus_replacement" }), id: "sub_replacement" };
    state.create.mockImplementationOnce(async (parameters) => {
      Object.assign(original.metadata, parameters.metadata);
      state.providers.set(original.id, original);
      throw new Error("create response lost");
    }).mockImplementationOnce(async () => {
      state.providers.set(replacement.id, replacement);
      return replacement;
    });
    await expect(activateMarketPayg("user_1")).rejects.toThrow("create response lost");
    const priorAttempt = getPaygActivationAttemptId(state.local?.metadata);
    original.status = "canceled";
    state.ensureStripeCustomer.mockImplementationOnce(async () => {
      state.userCustomerId = "cus_replacement";
      state.local!.metadata = withoutPaygActivationAttemptId(state.local!.metadata);
    });
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({
      stripeSubscriptionId: replacement.id,
    });
    const newAttempt = getPaygActivationAttemptId(replacement.metadata);
    expect(newAttempt).toEqual(expect.any(String));
    expect(newAttempt).not.toBe(priorAttempt);
    expect(state.create.mock.calls[0][1].idempotencyKey)
      .toBe(`payg-activate:sub_default_user_1:${priorAttempt}:cus_market`);
    expect(state.create.mock.calls[1][1].idempotencyKey)
      .toBe(`payg-activate:sub_default_user_1:${newAttempt}:cus_replacement`);
    expect(state.local).toMatchObject({ stripeCustomerId: "cus_replacement", metadata: { retained: "value" } });
    expect([...state.providers.values()].filter((provider) => provider.status === "active"))
      .toHaveLength(1);
  });

  it("recovers an inventoried subscription after its binding transaction rolls back", async () => {
    const existing = providerSubscription();
    installInventory([existing]);
    state.beforeTransaction = (number) => {
      if (number === 2) throw new Error("binding transaction failed");
    };
    await expect(activateMarketPayg("user_1")).rejects.toThrow("binding transaction failed");
    expect(state.local?.metadata).toMatchObject({ paygActivationCandidateId: existing.id });
    state.beforeTransaction = null;
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ stripeSubscriptionId: existing.id });
    expect(state.local?.metadata).toEqual({ retained: "value" });
    expect(state.create).not.toHaveBeenCalled();
  });

  it("does not retire an uncertain create when its Customer card is removed", async () => {
    state.create.mockRejectedValueOnce(new Error("create response lost"));
    await expect(activateMarketPayg("user_1")).rejects.toThrow("create response lost");
    const retainedAttempt = getPaygActivationAttemptId(state.local?.metadata);
    state.paymentMethodId = null;
    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({ code: "PAYMENT_METHOD_REQUIRED" });
    expect(getPaygActivationAttemptId(state.local?.metadata)).toBe(retainedAttempt);
    expect(state.create).toHaveBeenCalledTimes(1);
    state.paymentMethodId = "pm_repaired";
    const provider = providerSubscription();
    state.providers.set(String(provider.id), provider);
    state.create.mockResolvedValue(provider);
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ status: "activated" });
    expect(state.create.mock.calls[1]).toEqual(state.create.mock.calls[0]);
  });

  it("never replays a pending attempt under a changed configured Price", async () => {
    state.create.mockRejectedValueOnce(new Error("create response lost"));
    await expect(activateMarketPayg("user_1")).rejects.toThrow("create response lost");
    const retainedMetadata = state.local?.metadata;
    state.priceId = "price_changed";
    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({ code: "PAYG_ACTIVATION_RETRY_REQUIRED" });
    expect(state.local?.metadata).toEqual(retainedMetadata);
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.ensureStripeCustomer).toHaveBeenCalledTimes(1);
    state.priceId = "price_market_payg";
    const provider = providerSubscription();
    state.providers.set(String(provider.id), provider);
    state.create.mockResolvedValue(provider);
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ status: "activated" });
    expect(state.create.mock.calls[1]).toEqual(state.create.mock.calls[0]);
  });

  it("retains the attempt when an active provider object has malformed shape", async () => {
    state.create.mockRejectedValueOnce(new Error("reply lost"));
    await expect(activateMarketPayg("user_1")).rejects.toThrow("reply lost");
    state.create.mockClear();
    const malformed = providerSubscription({ omitQuantity: true });
    installInventory([malformed]);

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_AMBIGUOUS",
    } satisfies Partial<PaygActivationError>);

    expect(getPaygActivationAttemptId(state.local?.metadata)).toEqual(
      expect.any(String),
    );
    expect(state.local?.metadata).toEqual(
      expect.objectContaining({ retained: "value" }),
    );
    expect(state.create).not.toHaveBeenCalled();
  });

  it("clears the exact attempt before create when zero active inventory has no payment method", async () => {
    state.listResults.push([]);
    state.paymentMethodId = null;

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYMENT_METHOD_REQUIRED",
    } satisfies Partial<PaygActivationError>);

    expect(state.local?.metadata).toEqual({ retained: "value" });
    expect(state.create).not.toHaveBeenCalled();
  });

  it("clears only after authoritative rejection and a second zero-inventory read", async () => {
    state.listResults.push([], []);
    state.create.mockRejectedValue({ type: "StripeCardError", statusCode: 402 });

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_PROVIDER_REJECTED",
      status: 402,
    } satisfies Partial<PaygActivationError>);

    expect(state.list).toHaveBeenCalledTimes(4);
    expect(state.local?.metadata).toEqual({ retained: "value" });
  });

  it("serializes a stale missing-card snapshot with later provider creation", async () => {
    const readingMissingCard = deferred();
    const finishMissingCard = deferred();
    state.liveCustomer.mockImplementationOnce(async () => {
      readingMissingCard.resolve();
      await finishMissingCard.promise;
      return { id: "cus_market", invoice_settings: { default_payment_method: null } };
    });
    const provider = providerSubscription();
    state.providers.set(provider.id, provider);
    state.create.mockResolvedValue(provider);
    const first = activateMarketPayg("user_1").catch((error: unknown) => error);
    await readingMissingCard.promise;
    const second = activateMarketPayg("user_1");
    await vi.waitFor(() => expect(state.validatePrice).toHaveBeenCalledTimes(2));
    expect(state.liveCustomer).toHaveBeenCalledTimes(1);
    expect(state.create).not.toHaveBeenCalled();

    finishMissingCard.resolve();
    expect(await first).toMatchObject({ code: "PAYMENT_METHOD_REQUIRED" });
    await expect(second).resolves.toMatchObject({ stripeSubscriptionId: provider.id });
    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({ code: "SUBSCRIPTION_ALREADY_BOUND" });
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.local?.stripeSubscriptionId).toBe(provider.id);
  });

  it("retires a rejected create before a queued activation starts a replacement attempt", async () => {
    const creating = deferred();
    const rejectCreate = deferred();
    const provider = providerSubscription();
    state.providers.set(provider.id, provider);
    state.create.mockImplementationOnce(async () => {
      creating.resolve();
      await rejectCreate.promise;
      throw { type: "StripeCardError", statusCode: 402 };
    }).mockResolvedValue(provider);
    const first = activateMarketPayg("user_1");
    const outstanding: Promise<unknown>[] = [first];
    try {
      await Promise.race([
        creating.promise,
        first.then(() => { throw new Error("Activation completed before Stripe subscription creation"); }),
      ]);
      const rejectedAttempt = getPaygActivationAttemptId(state.local?.metadata);
      const second = activateMarketPayg("user_1");
      const activated = second.then(value => ({ value }), (error: unknown) => ({ error }));
      outstanding.push(activated);
      await vi.waitFor(() => expect(state.validatePrice).toHaveBeenCalledTimes(2));
      expect(getPaygActivationAttemptId(state.local?.metadata)).toBe(rejectedAttempt);
      expect(state.create).toHaveBeenCalledTimes(1);
      rejectCreate.resolve();
      await expect(first).rejects.toMatchObject({ code: "PAYG_PROVIDER_REJECTED" });
      expect(await activated).toMatchObject({ value: { stripeSubscriptionId: provider.id } });
      expect(state.create).toHaveBeenCalledTimes(2);
      expect(state.create.mock.calls[1][1].idempotencyKey).not.toBe(state.create.mock.calls[0][1].idempotencyKey);
    } finally {
      rejectCreate.resolve();
      await Promise.allSettled(outstanding);
    }
  });

  it("recovers a remotely created subscription after an uncertain create without retiring its attempt", async () => {
    const provider = providerSubscription();
    state.create.mockImplementationOnce(async (params) => {
      Object.assign(provider.metadata, params.metadata);
      state.providers.set(provider.id, provider);
      throw new Error("provider response lost");
    });
    await expect(activateMarketPayg("user_1")).rejects.toThrow("provider response lost");
    const retainedAttempt = getPaygActivationAttemptId(state.local?.metadata);
    expect(retainedAttempt).toEqual(expect.any(String));
    installInventory([provider]);
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ stripeSubscriptionId: provider.id });
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.local?.metadata).toEqual({ retained: "value" });
  });

  it("retains the attempt when provider rejection is followed by active ambiguity", async () => {
    const malformed = providerSubscription({ customer: "cus_other" });
    state.listResults.push([], [], [], [{ id: malformed.id }]);
    state.providers.set(malformed.id, malformed);
    state.create.mockRejectedValue({ type: "StripeCardError", statusCode: 402 });

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_AMBIGUOUS",
    } satisfies Partial<PaygActivationError>);

    expect(getPaygActivationAttemptId(state.local?.metadata)).toEqual(
      expect.any(String),
    );
  });

  it("skips unrelated terminal history and refreshes live inventory before binding", async () => {
    const active = providerSubscription();
    state.providers.set(active.id, active);
    state.list.mockReturnValue([
      { id: "sub_canceled", status: "canceled", metadata: {} },
      { id: "sub_expired", status: "incomplete_expired", metadata: {} },
      active,
    ]);
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ stripeSubscriptionId: active.id });
    expect(state.retrieve.mock.calls.flat()).toEqual([active.id, active.id, active.id]);
    expect(state.create).not.toHaveBeenCalled();
  });

  it("preserves the pending attempt and forbids creation after a partial scan", async () => {
    state.list.mockReturnValueOnce([]).mockImplementationOnce(async function* () {
      yield { id: "sub_canceled", status: "canceled", metadata: {} };
      throw new Error("next inventory page failed");
    });
    await expect(activateMarketPayg("user_1")).rejects.toThrow("next inventory page failed");
    expect(state.local?.metadata).toMatchObject({ paygActivationPostPossible: false });
    expect(state.create).not.toHaveBeenCalled();
    expect(state.retrieve).not.toHaveBeenCalled();
  });

  it("retains a pending attempt when a live subscription lacks its attempt identity", async () => {
    state.create.mockRejectedValueOnce(new Error("response lost"));
    await expect(activateMarketPayg("user_1")).rejects.toThrow("response lost");
    const metadata = state.local?.metadata;
    installInventory([providerSubscription()]);
    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({ code: "PAYG_ACTIVATION_RETRY_REQUIRED" });
    expect(state.local?.metadata).toEqual(metadata);
    expect(state.local?.stripeSubscriptionId).toBeNull();
    expect(state.create).toHaveBeenCalledTimes(1);
  });

  it("retains the attempt after an uncertain provider failure", async () => {
    state.listResults.push([]);
    state.create.mockRejectedValue(new Error("provider transport timeout"));

    await expect(activateMarketPayg("user_1")).rejects.toThrow(
      "provider transport timeout",
    );

    expect(getPaygActivationAttemptId(state.local?.metadata)).toEqual(
      expect.any(String),
    );
  });

  it.each([
    { statusCode: 409, code: "idempotency_key_in_use" },
    { statusCode: 409, code: undefined },
    { statusCode: 400, code: "idempotency_key_in_use" },
  ])("retains an in-flight create identity for Stripe conflict $statusCode/$code", async (raw) => {
    const conflict = new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      message: "The idempotent request is still executing",
      ...raw,
    });
    const provider = providerSubscription();
    state.providers.set(provider.id, provider);
    state.create.mockRejectedValueOnce(conflict).mockResolvedValue(provider);

    await expect(activateMarketPayg("user_1")).rejects.toBe(conflict);
    const retainedAttempt = getPaygActivationAttemptId(state.local?.metadata);
    expect(retainedAttempt).toEqual(expect.any(String));
    // A second empty inventory is not authoritative while create is in flight.
    expect(state.list).toHaveBeenCalledTimes(3);
    expect(state.transaction).toHaveBeenCalledTimes(3);

    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({
      stripeSubscriptionId: provider.id,
    });
    expect(state.create).toHaveBeenCalledTimes(2);
    expect(state.create.mock.calls[1][1].idempotencyKey).toBe(state.create.mock.calls[0][1].idempotencyKey);
    expect(state.local?.metadata).toEqual({ retained: "value" });
  });

  it("retains the attempt when a resolved create returns an unusable provider object", async () => {
    state.listResults.push([]);
    const provider = providerSubscription({ invalidPeriod: true });
    state.providers.set(String(provider.id), provider);
    state.create.mockResolvedValue(provider);

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_AMBIGUOUS",
    } satisfies Partial<PaygActivationError>);

    expect(getPaygActivationAttemptId(state.local?.metadata)).toEqual(
      expect.any(String),
    );
  });

  it("retains the attempt when a resolved create has a non-active outcome", async () => {
    state.listResults.push([]);
    const provider = providerSubscription({ status: "incomplete" });
    state.providers.set(String(provider.id), provider);
    state.create.mockResolvedValue(provider);

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_ACTIVATION_RETRY_REQUIRED",
    } satisfies Partial<PaygActivationError>);

    expect(getPaygActivationAttemptId(state.local?.metadata)).toEqual(
      expect.any(String),
    );
  });

  it("treats a concurrent binding to the same provider ID as idempotent success", async () => {
    const provider = providerSubscription();
    installInventory([provider]);
    state.beforeTransaction = (transactionNumber) => {
      if (transactionNumber !== 2 || !state.local) return;
      Object.assign(state.local, {
        stripeCustomerId: "cus_market",
        stripeSubscriptionId: "sub_provider",
        status: "active",
        metadata: { retained: "value" },
      });
    };

    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({
      status: "activated",
      stripeSubscriptionId: "sub_provider",
    });
    expect(state.create).not.toHaveBeenCalled();
  });

  it("fences an old prepared contender before it can act on the replacement Customer", async () => {
    state.beforeTransaction = (transactionNumber) => {
      if (transactionNumber !== 2 || !state.local) return;
      state.userCustomerId = "cus_replacement";
      state.local.metadata = withPaygActivationAttemptId(
        state.local.metadata, "attempt_other", state.priceId, new Date(),
      );
    };

    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_ACTIVATION_RETRY_REQUIRED",
    } satisfies Partial<PaygActivationError>);
    expect(state.liveCustomer).not.toHaveBeenCalledWith("cus_replacement");
    expect(state.create).not.toHaveBeenCalled();
    expect(state.local?.stripeSubscriptionId).toBeNull();
    expect(getPaygActivationAttemptId(state.local?.metadata)).toBe("attempt_other");
  });

  it("never binds a cached active create response after its subscription was canceled", async () => {
    const cached = providerSubscription();
    state.providers.set(String(cached.id), cached);
    state.create.mockResolvedValue(cached);
    state.retrieve.mockRejectedValueOnce(new Error("local binding failed"));
    await expect(activateMarketPayg("user_1")).rejects.toThrow("local binding failed");
    const firstAttempt = getPaygActivationAttemptId(state.local?.metadata);
    expect(firstAttempt).toEqual(expect.any(String));

    state.providers.set(cached.id, { ...cached, status: "canceled", metadata: { ...cached.metadata, paygActivationAttemptId: firstAttempt } });
    expect(cached.status).toBe("active");
    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_ACTIVATION_RETRY_REQUIRED",
    });
    expect(state.local?.stripeSubscriptionId).toBeNull();
    expect(state.local?.status).toBeNull();
    expect(getPaygActivationAttemptId(state.local?.metadata)).toBeNull();
    expect(cached.status).toBe("active");
    expect(state.create.mock.calls[0][1].idempotencyKey).toBe(state.create.mock.calls[1][1].idempotencyKey);

    // The canceled attempt is retired, not reused indefinitely. A later
    // explicit activation can create a genuinely active replacement.
    const replacement = { ...providerSubscription(), id: "sub_replacement" };
    state.providers.set(replacement.id, replacement);
    state.create.mockResolvedValue(replacement);
    await expect(activateMarketPayg("user_1")).resolves.toMatchObject({ stripeSubscriptionId: replacement.id });
    expect(state.create.mock.calls[2][1].idempotencyKey).not.toBe(state.create.mock.calls[0][1].idempotencyKey);
  });

  it("retains the attempt on an uncertain fresh retrieval instead of trusting create", async () => {
    const cached = providerSubscription();
    state.create.mockResolvedValue(cached);
    state.retrieve.mockRejectedValueOnce(new Error("fresh retrieval timeout"));
    await expect(activateMarketPayg("user_1")).rejects.toThrow("fresh retrieval timeout");
    expect(state.local?.stripeSubscriptionId).toBeNull();
    expect(getPaygActivationAttemptId(state.local?.metadata)).toEqual(expect.any(String));
  });

  it("reads provider state after waiting for the binding lock", async () => {
    const cached = providerSubscription();
    state.create.mockResolvedValue(cached);
    state.providers.set(String(cached.id), cached);
    state.beforeTransaction = (number) => {
      if (number === 2) {
        cached.status = "canceled";
      }
    };
    await expect(activateMarketPayg("user_1")).rejects.toMatchObject({
      code: "PAYG_ACTIVATION_RETRY_REQUIRED",
    });
    expect(state.local?.stripeSubscriptionId).toBeNull();
    expect(getPaygActivationAttemptId(state.local?.metadata)).toBeNull();
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function transactionFixture() {
  const owner = { id: "owner_1", userId: "user_1" };
  const key = { id: "key_1", unkeyKeyId: "key_1", keyClass: "public", userId: owner.userId, usageOwnerId: owner.id };
  function select(selection?: Record<string, unknown>) {
    return { from(table: unknown) {
      const rows = () => {
        if (table === marketApiKeys) return selection?.key ? [{ key, owner, activeUserId: owner.userId, emailVerified: true }] : [key];
        if (table === subscription) {
          if (!state.local) return [];
          return selection?.subscription
            ? [{ subscription: state.local, stats: state.stats, stripeCustomerId: state.userCustomerId, customerId: state.userCustomerId }]
            : [state.local];
        }
        if (table === userStats) return selection?.owner ? [{ stats: state.stats, owner }] : [state.stats];
        if (table === user) return [{ id: owner.userId, stripeCustomerId: state.userCustomerId }];
        throw new Error("Unexpected lifecycle select");
      };
      const query = { innerJoin: () => query, where: () => query, for: () => query, limit: async () => rows() };
      return query;
    } };
  }

  return {
    execute: async () => [{ now: new Date().toISOString(), replayable: true }],
    transaction: state.transaction,
    select,
    insert: (table: unknown) => ({
      values: (event: typeof marketApiUsageEvent.$inferInsert) => {
        if (table === marketApiUsageEvent) { state.events.push(event); return; }
        if (table === marketApiUsageCompletion) return { onConflictDoNothing: () => ({ returning: async () => [event] }) };
        throw new Error("Unexpected lifecycle insert");
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => ({
          then(resolve: () => void) {
            if (table === userStats) {
              const stats: Record<string, unknown> = state.stats;
              for (const [field, value] of Object.entries(values)) {
                if (value instanceof SQL) {
                  const [increment = "1"] = new PgDialect().sqlToQuery(value).params;
                  stats[field] = nanoUsdToDecimalUsd(decimalUsdToNanoUsd(String(stats[field])) + decimalUsdToNanoUsd(String(increment)));
                } else stats[field] = value;
              }
            }
            resolve();
          },
          returning: async (selection?: unknown) => {
            if (!state.local || table !== subscription) return [];
            Object.assign(state.local, values);
            return selection ? [{ id: state.local.id }] : [{ ...state.local }];
          },
        }),
      }),
    }),
  } as unknown as MarketTransaction;
}

function stripeFixture() {
  return {
    customers: { retrieve: state.liveCustomer },
    subscriptions: {
      list: state.list,
      retrieve: state.retrieve,
      create: async (params: Stripe.SubscriptionCreateParams, options: Stripe.RequestOptions) => {
        const created = await state.create(params, options);
        // Stripe returns and persists the metadata from the original POST.
        Object.assign(created.metadata, params.metadata);
        return created;
      },
    },
  } as unknown as Stripe;
}

function installInventory(providers: Array<Record<string, unknown>>) {
  state.list.mockImplementation(() => providers);
  for (const provider of providers) state.providers.set(String(provider.id), provider);
}

function localSubscription() {
  return {
    id: "sub_default_user_1",
    plan: "payg",
    referenceType: "user",
    referenceId: "user_1",
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    status: null,
    periodStart: null,
    periodEnd: null,
    cancelAtPeriodEnd: null,
    seats: null,
    trialStart: null,
    trialEnd: null,
    metadata: { retained: "value" },
  };
}

function providerSubscription(
  overrides: {
    customer?: string;
    omitQuantity?: boolean;
    invalidPeriod?: boolean;
    status?: string;
  } = {},
) {
  return {
    id: "sub_provider",
    customer: overrides.customer ?? "cus_market",
    status: overrides.status ?? "active",
    cancel_at_period_end: false,
    trial_start: null,
    trial_end: null,
    metadata: {
      userId: "user_1",
      subscriptionId: "sub_default_user_1",
      referenceId: "user_1",
    },
    items: {
      data: [
        {
          price: { id: "price_market_payg" },
          ...(overrides.omitQuantity ? {} : { quantity: 1 }),
          current_period_start: overrides.invalidPeriod ? 0 : 1_787_875_200,
          current_period_end: 1_790_553_600,
        },
      ],
    },
  };
}
