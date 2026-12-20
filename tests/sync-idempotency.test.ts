import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOrderNaturalKey,
  deduplicateTrackingCodes,
  formatSyncSummary,
  hasOrderChanged,
  withNaturalKeyLock,
} from "../src/lib/sync-idempotency";

test("deduplicateTrackingCodes preserves order and removes case-insensitive duplicates", () => {
  const deduped = deduplicateTrackingCodes([
    " 8743434s8 ",
    "1234567890",
    "8743434S8",
    "",
    "1234567890",
  ]);
  assert.deepEqual(deduped, ["8743434s8", "1234567890"]);
});

test("buildOrderNaturalKey scopes identical tracking+provider separately per team", () => {
  const alphaKey = buildOrderNaturalKey("team-alpha", "COLISSIMO", "1234567890");
  const betaKey = buildOrderNaturalKey("team-beta", "COLISSIMO", "1234567890");
  assert.notEqual(alphaKey, betaKey);
  assert.equal(alphaKey, "team-alpha:COLISSIMO:1234567890");
  assert.equal(betaKey, "team-beta:COLISSIMO:1234567890");
});

test("hasOrderChanged returns false when fields are identical and true when any tracked field changes", () => {
  const baseDate = new Date("2026-12-19T12:00:00.000Z");
  const existing = {
    status: "DELIVERED",
    apiStatus: "Livré",
    shippingProvider: "COLISSIMO",
    customerName: "Client Test",
    customerPhone: "20000000",
    shippingAddress: "Tunis",
    shippingCity: "Tunis",
    revenue: 100,
    validatedRevenue: 100,
    deliveryCostApplied: 8,
    returnCostApplied: 0,
    withholdingTaxApplied: 3,
    netProfit: 89,
    paymentNumber: "PAY-1",
    deliveredAt: baseDate,
    pickedUpAt: null,
    operationDate: baseDate,
  };

  assert.equal(hasOrderChanged(existing, { ...existing, deliveredAt: new Date(baseDate.getTime()) }), false);
  assert.equal(hasOrderChanged(existing, { ...existing, status: "PAID_DELIVERED" }), true);
  assert.equal(hasOrderChanged(existing, { ...existing, netProfit: 90 }), true);
});

test("withNaturalKeyLock serializes concurrent calls on the same key", async () => {
  const events: string[] = [];
  const key = "team-alpha:INTIGO:8743434S8";

  await Promise.all([
    withNaturalKeyLock(key, async () => {
      events.push("start-1");
      await new Promise((r) => setTimeout(r, 25));
      events.push("end-1");
    }),
    withNaturalKeyLock(key, async () => {
      events.push("start-2");
      events.push("end-2");
    }),
  ]);

  assert.deepEqual(events, ["start-1", "end-1", "start-2", "end-2"]);
});

test("formatSyncSummary reports updated, created, skipped, and provider errors clearly", () => {
  const summary = formatSyncSummary({
    prefix: "Sync",
    created: 1,
    updated: 2,
    skipped: 5,
    failedProviders: [{ provider: "COSMOS", error: "Timeout API" }],
  });
  assert.equal(
    summary,
    "Sync : 2 mise(s) à jour, 1 créée(s), 5 déjà à jour — Erreur(s) : COSMOS (Timeout API)"
  );
});
