/**
 * syncDeliveryCompanies — Central sync function
 * Called by cron route and manual sync buttons.
 * Anti-lock: prevents concurrent runs via module-level flag.
 */
import { prisma } from "@/lib/prisma";
import { getColissimoConfig, listColis, getColisDetails } from "./colissimo";
import {
  getInstaDeliveryConfig,
  syncInstaDeliveryTracking,
  syncAllInstaDeliveryRevenue,
} from "./instavia-delivery";
import { resolveCosmosConfig } from "./cosmos-config";
import { syncAllCosmosOrders } from "./cosmos-api";
import { resolveIntigoConfig } from "./intigo-config";
import { getParcel } from "./intigo-parcels";
import { mapIntigoStatusCode, intigoStatusLabel } from "./intigo-domain";
import { parseOperationDate } from "./date-utils";
import {
  buildOrderNaturalKey,
  formatSyncSummary,
  hasOrderChanged,
  upsertDeliveryRevenueIdempotent,
  withNaturalKeyLock,
  type IdempotentAction,
} from "./sync-idempotency";

// ── Per-team sync lock ───────────────────────────────────────────────
const activeTeamSyncs = new Set<string>();
let lastSyncAt: Date | null = null;
let lastSyncError: string | null = null;

export function getSyncStatus(teamId?: string) {
  return {
    isSyncing: teamId ? activeTeamSyncs.has(teamId) : activeTeamSyncs.size > 0,
    lastSyncAt,
    lastSyncError,
  };
}

export interface SyncProviderResult {
  provider: string;
  status: "SUCCESS" | "PARTIAL" | "ERROR" | "SKIPPED";
  ordersCreated: number;
  ordersUpdated: number;
  ordersSkipped: number;
  paymentsCreated: number;
  paymentsUpdated: number;
  paymentsSkipped: number;
  errorsCount: number;
  errorMessage?: string;
}

export interface SyncAllResult {
  success: boolean;
  message: string;
  providers: SyncProviderResult[];
  failedProviders: Array<{ provider: string; error: string }>;
  totalCreated: number;
  totalUpdated: number;
  totalSkipped: number;
  totalErrors: number;
  totalOrders: number;
  totalPayments: number;
  duration: number;
}

// ── Main entry ───────────────────────────────────────────────────────
export async function syncDeliveryCompanies(teamId: string): Promise<SyncAllResult> {
  if (activeTeamSyncs.has(teamId)) {
    return {
      success: false,
      message: "Synchronisation déjà en cours pour cette équipe.",
      providers: [],
      failedProviders: [],
      totalCreated: 0,
      totalUpdated: 0,
      totalSkipped: 0,
      totalErrors: 0,
      totalOrders: 0,
      totalPayments: 0,
      duration: 0,
    };
  }

  activeTeamSyncs.add(teamId);
  const start = Date.now();
  const results: SyncProviderResult[] = [];

  try {
    // Run providers independently — one failure does NOT block the other
    const [colResult, instaResult, cosmosResult, intigoResult] = await Promise.allSettled([
      syncColissimo(teamId),
      syncInstaDelivery(teamId),
      syncCosmos(teamId),
      syncIntigo(teamId),
    ]);

    const settled: Array<[string, PromiseSettledResult<SyncProviderResult>]> = [
      ["COLISSIMO", colResult],
      ["INSTADELIVERY", instaResult],
      ["COSMOS", cosmosResult],
      ["INTIGO", intigoResult],
    ];

    for (const [provider, item] of settled) {
      if (item.status === "fulfilled") {
        results.push(item.value);
      } else {
        results.push({
          provider,
          status: "ERROR",
          ordersCreated: 0,
          ordersUpdated: 0,
          ordersSkipped: 0,
          paymentsCreated: 0,
          paymentsUpdated: 0,
          paymentsSkipped: 0,
          errorsCount: 1,
          errorMessage: item.reason?.message ?? "Erreur inconnue",
        });
      }
    }

    lastSyncAt = new Date();
    lastSyncError = null;

    // Persist logs
    for (const r of results) {
      const logStatus =
        r.errorsCount > 0
          ? r.ordersCreated + r.ordersUpdated > 0
            ? "PARTIAL"
            : "ERROR"
          : "SUCCESS";
      r.status = logStatus;
      await prisma.deliverySyncLog.create({
        data: {
          provider: r.provider,
          status: logStatus,
          finishedAt: new Date(),
          ordersCreated: r.ordersCreated,
          ordersUpdated: r.ordersUpdated,
          paymentsCreated: r.paymentsCreated,
          paymentsUpdated: r.paymentsUpdated,
          errorsCount: r.errorsCount,
          errorMessage: r.errorMessage ?? null,
          rawSummary: JSON.stringify(r),
          team: { connect: { id: teamId } },
        },
      }).catch(e => console.error("[SyncLog] Failed to save log:", e));
    }

    const totalCreated = results.reduce((s, r) => s + r.ordersCreated, 0);
    const totalUpdated = results.reduce((s, r) => s + r.ordersUpdated, 0);
    const totalSkipped = results.reduce((s, r) => s + r.ordersSkipped, 0);
    const totalErrors = results.reduce((s, r) => s + r.errorsCount, 0);
    const totalOrders = totalCreated + totalUpdated;
    const totalPayments = results.reduce((s, r) => s + r.paymentsCreated + r.paymentsUpdated, 0);
    const failedProviders = results
      .filter((r) => r.errorsCount > 0 || Boolean(r.errorMessage))
      .map((r) => ({
        provider: r.provider,
        error: r.errorMessage || `${r.errorsCount} erreur(s)`,
      }));

    const message = formatSyncSummary({
      prefix: "Sync",
      created: totalCreated,
      updated: totalUpdated,
      skipped: totalSkipped,
      failedProviders,
    });

    return {
      success: true,
      message,
      providers: results,
      failedProviders,
      totalCreated,
      totalUpdated,
      totalSkipped,
      totalErrors,
      totalOrders,
      totalPayments,
      duration: Date.now() - start,
    };
  } catch (err) {
    lastSyncError = err instanceof Error ? err.message : "Erreur sync";
    throw err;
  } finally {
    activeTeamSyncs.delete(teamId);
  }
}

// ── Colissimo sync ────────────────────────────────────────────────────
async function syncColissimo(teamId: string): Promise<SyncProviderResult> {
  const result: SyncProviderResult = {
    provider: "COLISSIMO",
    status: "SUCCESS",
    ordersCreated: 0, ordersUpdated: 0, ordersSkipped: 0,
    paymentsCreated: 0, paymentsUpdated: 0, paymentsSkipped: 0,
    errorsCount: 0,
  };

  const config = await getColissimoConfig(teamId);
  if (!config) return result; // Not configured — skip silently

  // Get all tracked Colissimo orders from DB
  const existingOrders = await prisma.order.findMany({
    where: {
      teamId,
      trackingNumber: { not: null },
      shippingProvider: { contains: "COLISSIMO", mode: "insensitive" },
    },
    select: { id: true, trackingNumber: true },
  });

  if (existingOrders.length === 0) return result;

  const codeBars = Array.from(new Set(
    existingOrders
      .map(o => o.trackingNumber?.trim())
      .filter((code): code is string => Boolean(code))
  ));

  // Process in batches of 50 (API v2 limit)
  const BATCH = 50;
  for (let i = 0; i < codeBars.length; i += BATCH) {
    const batch = codeBars.slice(i, i + BATCH);
    try {
      const bulkResult = await listColis(teamId, batch);
      const { colis, errors } = bulkResult.success && bulkResult.colis.length > 0
        ? bulkResult
        : batch.length === 1
          ? await (async () => {
              const r = await getColisDetails(teamId, batch[0]);
              return r.success && r.details
                ? { success: true, colis: [r.details], errors: [] }
                : { success: false, colis: [], errors: [r.error ?? bulkResult.errors[0] ?? "Erreur API"] };
            })()
          : bulkResult;

      for (const c of colis) {
        try {
          const r = await upsertColissimoOrder(teamId, c);
          if (r.action === "created") result.ordersCreated++;
          else if (r.action === "updated") result.ordersUpdated++;
          else result.ordersSkipped++;

          if (r.revenueAction === "created") result.paymentsCreated++;
          else if (r.revenueAction === "updated") result.paymentsUpdated++;
          else result.paymentsSkipped++;
        } catch (e) {
          result.errorsCount++;
          console.error("[Sync/Colissimo] upsert error:", e);
        }
      }
      result.errorsCount += errors.length;
      if (errors.length > 0 && !result.errorMessage) {
        result.errorMessage = errors[0];
      }
    } catch (e) {
      result.errorsCount++;
      console.error("[Sync/Colissimo] batch error:", e);
    }
  }

  // Update lastSyncAt
  await prisma.colissimoIntegration.update({
    where: { teamId },
    data: { lastSyncAt: new Date() },
  }).catch(() => {});

  return result;
}

async function upsertColissimoOrder(teamId: string, colis: any): Promise<{
  action: IdempotentAction;
  revenueAction: IdempotentAction;
}> {
  const lockKey = buildOrderNaturalKey(teamId, "COLISSIMO", colis.codeBar, colis.reference);
  return withNaturalKeyLock(lockKey, async () => {
    const isPaymentReceived =
      !!colis.numPaiement ||
      colis.mappedStatus === "PAID_DELIVERED" ||
      String(colis.etat ?? "").toLowerCase().includes("payé");

    const { getFinanceSettings, calculateOrderFinance } = await import("@/lib/finance");
    const settings = await getFinanceSettings(teamId, "COLISSIMO");
    const finance = calculateOrderFinance({
      totalAmount: colis.prix || 0,
      status: colis.mappedStatus,
      settings,
    });

    const existing = await prisma.order.findFirst({
      where: {
        teamId,
        shippingProvider: { contains: "COLISSIMO", mode: "insensitive" },
        OR: [
          ...(colis.codeBar ? [{ trackingNumber: colis.codeBar }] : []),
          ...(colis.reference ? [{ reference: colis.reference }] : []),
        ],
      },
    });

    let orderId: string;
    let action: IdempotentAction;

    if (existing) {
      const nextDeliveredAt = colis.dateLivraison ? new Date(colis.dateLivraison) : existing.deliveredAt;
      const nextPickedUpAt = colis.dateEnlevement ? new Date(colis.dateEnlevement) : existing.pickedUpAt;
      const nextData = {
        status: colis.mappedStatus || existing.status,
        apiStatus: colis.etat || existing.apiStatus,
        customerName: colis.client || existing.customerName,
        customerPhone: colis.tel1 || existing.customerPhone,
        shippingAddress: colis.adresse || existing.shippingAddress,
        shippingCity: colis.ville || existing.shippingCity,
        revenue: colis.prix > 0 ? colis.prix : existing.revenue,
        validatedRevenue: finance.validatedRevenue,
        deliveryCostApplied: finance.deliveryCostApplied,
        returnCostApplied: finance.returnCostApplied,
        withholdingTaxApplied: finance.withholdingTaxApplied,
        netProfit: finance.netProfit,
        paymentNumber: colis.numPaiement || existing.paymentNumber,
        deliveredAt: nextDeliveredAt,
        pickedUpAt: nextPickedUpAt,
        shippingProvider: "COLISSIMO",
      };

      if (hasOrderChanged(existing, nextData)) {
        await prisma.order.update({
          where: { id: existing.id },
          data: nextData,
        });
        action = "updated";
      } else {
        action = "skipped";
      }
      orderId = existing.id;
    } else {
      const newOrder = await prisma.order.create({
        data: {
          teamId, status: colis.mappedStatus || "UNKNOWN",
          revenue: colis.prix || 0, cost: 0, profit: 0,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          shippingProvider: "COLISSIMO",
          trackingNumber: colis.codeBar,
          reference: colis.reference,
          customerName: colis.client,
          customerPhone: colis.tel1,
          shippingAddress: colis.adresse,
          shippingCity: colis.ville,
          shippingZip: colis.gouvernorat,
          apiStatus: colis.etat,
          paymentNumber: colis.numPaiement,
          deliveredAt: colis.dateLivraison ? new Date(colis.dateLivraison) : undefined,
          pickedUpAt: colis.dateEnlevement ? new Date(colis.dateEnlevement) : undefined,
        },
      });
      orderId = newOrder.id;
      action = "created";
    }

    const revenueAction = await upsertDeliveryRevenueIdempotent({
      teamId,
      orderId,
      provider: "COLISSIMO",
      trackingNumber: colis.codeBar,
      reference: colis.reference,
      apiStatus: colis.etat,
      amount: colis.prix || 0,
      deliveryFee: colis.fraisLivraison || 0,
      returnFee: colis.fraisRetour || 0,
      withholdingTaxApplied: finance.withholdingTaxApplied,
      paymentNumber: colis.numPaiement,
      isPaymentReceived,
      customerName: colis.client,
      rawData: colis,
    });

    return { action, revenueAction };
  });
}

// ── InstaDelivery sync ────────────────────────────────────────────────
async function syncInstaDelivery(teamId: string): Promise<SyncProviderResult> {
  const result: SyncProviderResult = {
    provider: "INSTADELIVERY",
    status: "SUCCESS",
    ordersCreated: 0, ordersUpdated: 0, ordersSkipped: 0,
    paymentsCreated: 0, paymentsUpdated: 0, paymentsSkipped: 0,
    errorsCount: 0,
  };

  const config = await getInstaDeliveryConfig(teamId);
  if (!config) return result;

  try {
    // Sync tracking for all existing InstaDelivery orders
    const orders = await prisma.order.findMany({
      where: {
        teamId,
        trackingNumber: { not: null },
        shippingProvider: { contains: "INSTA", mode: "insensitive" },
      },
      select: { trackingNumber: true }
    });
    let created = 0, synced = 0, skipped = 0, failed = 0;
    for (const o of orders) {
      if (!o.trackingNumber) continue;
      try {
        // Use config.id (real configId) so credentials are fetched correctly
        const r = await syncInstaDeliveryTracking(config.id, o.trackingNumber);
        if (r.success && r.action === "created") created++;
        else if (r.success && r.action === "updated") synced++;
        else if (r.success && r.action === "ignored") skipped++;
        else if (!r.success) failed++;
      } catch {
        failed++;
      }
    }
    result.ordersCreated += created;
    result.ordersUpdated += synced;
    result.ordersSkipped += skipped;
    result.errorsCount += failed;
  } catch (e) {
    result.errorsCount++;
    result.errorMessage = e instanceof Error ? e.message : "Erreur sync tracking";
  }

  try {
    // Sync payments/revenues
    const revenueResult = await syncAllInstaDeliveryRevenue(teamId);
    result.paymentsCreated += revenueResult.imported || 0;
    result.paymentsUpdated += revenueResult.updated || 0;
  } catch (e) {
    result.errorsCount++;
    console.error("[Sync/InstaDelivery] revenue sync error:", e);
  }

  return result;
}

// ── Cosmos sync ───────────────────────────────────────────────────────
async function syncCosmos(teamId: string): Promise<SyncProviderResult> {
  const result: SyncProviderResult = {
    provider: "COSMOS",
    status: "SUCCESS",
    ordersCreated: 0,
    ordersUpdated: 0,
    ordersSkipped: 0,
    paymentsCreated: 0,
    paymentsUpdated: 0,
    paymentsSkipped: 0,
    errorsCount: 0,
  };

  const config = await resolveCosmosConfig(teamId);
  if (!config) return result;

  try {
    const res = await syncAllCosmosOrders(teamId);
    if (res.success) {
      result.ordersCreated = res.created;
      result.ordersUpdated = res.updated;
    } else {
      result.errorsCount = 1;
      result.errorMessage = res.error;
    }
  } catch (err: any) {
    result.errorsCount++;
    result.errorMessage = err?.message || "Erreur sync Cosmos";
  }

  return result;
}

// ── Intigo Sync ───────────────────────────────────────────────────────
async function syncIntigo(teamId: string): Promise<SyncProviderResult> {
  const result: SyncProviderResult = {
    provider: "INTIGO",
    status: "SUCCESS",
    ordersCreated: 0,
    ordersUpdated: 0,
    ordersSkipped: 0,
    paymentsCreated: 0,
    paymentsUpdated: 0,
    paymentsSkipped: 0,
    errorsCount: 0,
  };

  const config = await resolveIntigoConfig(teamId);
  if (!config) return result;

  try {
    const existingOrders = await prisma.order.findMany({
      where: {
        teamId,
        shippingProvider: { in: ["INTIGO", "Intigo"] },
        trackingNumber: { not: null },
      },
      select: {
        id: true,
        trackingNumber: true,
        reference: true,
        status: true,
        apiStatus: true,
        shippingProvider: true,
        customerName: true,
        customerPhone: true,
        shippingAddress: true,
        shippingCity: true,
        revenue: true,
        validatedRevenue: true,
        deliveryCostApplied: true,
        returnCostApplied: true,
        withholdingTaxApplied: true,
        netProfit: true,
        paymentNumber: true,
        deliveredAt: true,
        pickedUpAt: true,
        operationDate: true,
      },
    });

    if (existingOrders.length === 0) return result;

    const nids = Array.from(
      new Set(
        existingOrders
          .map((o) => o.trackingNumber?.trim())
          .filter((code): code is string => Boolean(code))
      )
    );

    const { getFinanceSettings, calculateOrderFinance } = await import("@/lib/finance");
    const settings = await getFinanceSettings(teamId, "INTIGO");

    const BATCH = 50;
    for (let i = 0; i < nids.length; i += BATCH) {
      const batch = nids.slice(i, i + BATCH);
      for (const nid of batch) {
        try {
          const detailRes = await getParcel(teamId, nid);
          if (!detailRes.ok || !detailRes.data) {
            result.errorsCount++;
            continue;
          }

          const p = (detailRes.data as any).parcel ?? (detailRes.data as any).data ?? detailRes.data;
          const rawCode = p.status ?? p.status_code ?? p.statusCode;
          const mappedStatus = mapIntigoStatusCode(rawCode);
          const statusLabel = p.status_label || intigoStatusLabel(rawCode);
          const price = parseFloat(p.price || 0) || 0;
          const finance = calculateOrderFinance({
            totalAmount: price,
            status: mappedStatus,
            settings,
          });

          const opDate = parseOperationDate(p.updated_at || p.created_at) || null;
          const isDelivered = mappedStatus === "DELIVERED" || mappedStatus === "PAID_DELIVERED";
          const isPickedUp = mappedStatus === "PICKED_UP";

          const matchingOrder = existingOrders.find(
            (o) => o.trackingNumber?.trim().toUpperCase() === nid.toUpperCase()
          );

          if (matchingOrder) {
            await withNaturalKeyLock(
              buildOrderNaturalKey(teamId, "INTIGO", nid, matchingOrder.reference),
              async () => {
                const nextData = {
                  status: mappedStatus,
                  apiStatus: statusLabel,
                  shippingProvider: matchingOrder.shippingProvider,
                  customerName: matchingOrder.customerName,
                  customerPhone: matchingOrder.customerPhone,
                  shippingAddress: matchingOrder.shippingAddress,
                  shippingCity: matchingOrder.shippingCity,
                  revenue: price > 0 ? price : matchingOrder.revenue,
                  validatedRevenue: finance.validatedRevenue,
                  deliveryCostApplied: finance.deliveryCostApplied,
                  returnCostApplied: finance.returnCostApplied,
                  withholdingTaxApplied: finance.withholdingTaxApplied,
                  netProfit: finance.netProfit,
                  paymentNumber: matchingOrder.paymentNumber,
                  operationDate: opDate ?? matchingOrder.operationDate,
                  deliveredAt: isDelivered && opDate ? opDate : matchingOrder.deliveredAt,
                  pickedUpAt: isPickedUp && opDate ? opDate : matchingOrder.pickedUpAt,
                };

                if (hasOrderChanged(matchingOrder, nextData)) {
                  await prisma.order.update({
                    where: { id: matchingOrder.id },
                    data: {
                      status: mappedStatus,
                      apiStatus: statusLabel,
                      validatedRevenue: finance.validatedRevenue,
                      deliveryCostApplied: finance.deliveryCostApplied,
                      returnCostApplied: finance.returnCostApplied,
                      withholdingTaxApplied: finance.withholdingTaxApplied,
                      netProfit: finance.netProfit,
                      ...(price > 0 ? { revenue: price } : {}),
                      ...(opDate ? { operationDate: opDate } : {}),
                      ...(isDelivered && opDate ? { deliveredAt: opDate } : {}),
                      ...(isPickedUp && opDate ? { pickedUpAt: opDate } : {}),
                    },
                  });
                  result.ordersUpdated++;
                } else {
                  result.ordersSkipped++;
                }
              }
            );
          }
        } catch (itemErr) {
          result.errorsCount++;
          console.error(`[Sync/Intigo] Error syncing ${nid}:`, itemErr);
        }
      }
    }

    await (prisma as any).intigoIntegration.updateMany({
      where: { teamId },
      data: { lastSyncAt: new Date() },
    }).catch(() => {});
  } catch (err: any) {
    result.errorsCount++;
    result.errorMessage = err?.message || "Erreur sync Intigo";
  }

  return result;
}
