import { NextRequest, NextResponse } from "next/server";
import { getColissimoConfig, getColisDetails, listColis } from "@/lib/colissimo";
import { getInstaDeliveryConfig, trackInstaDeliveryParcel } from "@/lib/instavia-delivery";
import { resolveIntigoConfig } from "@/lib/intigo-config";
import { getParcel } from "@/lib/intigo-parcels";
import { mapIntigoStatusCode, intigoStatusLabel, logIntigoHistory } from "@/lib/intigo-domain";
import { resolveCosmosConfig } from "@/lib/cosmos-config";
import { listCosmosOrders, fetchCosmosOrderFullDetails, type CosmosLabelParsedDetails } from "@/lib/cosmos-api";
import { mapCosmosStatus, cosmosStatusLabel } from "@/lib/cosmos-domain";
import { prisma } from "@/lib/prisma";
import { parseOperationDate } from "@/lib/date-utils";
import { requirePermission } from "@/lib/api-auth";
import {
  mapColissimoStatusStr,
  mapInstaDeliveryStatusCode,
  mapInstaDeliveryStatusStr,
  isReturnStatus,
} from "@/lib/delivery-status";
import { normalizeTrackingCode, parseTrackingCodes, isValidTrackingCode, detectTrackingProvider } from "@/lib/tracking-utils";
import {
  buildOrderNaturalKey,
  deduplicateTrackingCodes,
  ensureReturnStockMovementIdempotent,
  formatSyncSummary,
  hasOrderChanged,
  upsertDeliveryRevenueIdempotent,
  withNaturalKeyLock,
  type IdempotentAction,
} from "@/lib/sync-idempotency";

type ImportProvider = "AUTO" | "COLISSIMO" | "INSTADELIVERY" | "INTIGO" | "COSMOS";

function explainInstaDeliveryError(error?: string): string {
  if (!error) return "Colis non trouvé";
  if (/invalid barcode/i.test(error)) {
    return "Code-barres InstaDelivery invalide ou non rattaché au compte configuré. Vérifiez le code dans InstaDelivery.";
  }
  return error;
}

function codeOf(detail: any): string | null {
  const c = [detail?.status, detail?.status_code, detail?.statusCode, detail?.state, detail?.etat, detail?.parcel?.status];
  for (const x of c) if (x !== undefined && x !== null && String(x).trim() !== "") return String(x).trim();
  return null;
}

/**
 * Récupère un colis Intigo : tente avec le code-barres complet (ex: 8743434S8),
 * et si 404, repli sur le NID numérique de base (ex: 8743434).
 */
async function fetchIntigoParcel(teamId: string, tracking: string): Promise<{ ok: boolean; data?: any; error?: string }> {
  const clean = tracking.trim();
  const r1 = await getParcel(teamId, clean);
  if (r1.ok && (r1 as any).data) {
    const raw = (r1 as any).data;
    const parcel = raw?.parcel ?? raw?.data ?? raw;
    if (parcel && (parcel.nid || parcel.status !== undefined)) {
      return { ok: true, data: parcel };
    }
  }

  const match = clean.match(/^(\d{5,10})[A-Z]\d{1,3}$/i);
  if (match) {
    const baseNid = match[1];
    const r2 = await getParcel(teamId, baseNid);
    if (r2.ok && (r2 as any).data) {
      const raw = (r2 as any).data;
      const parcel = raw?.parcel ?? raw?.data ?? raw;
      if (parcel && (parcel.nid || parcel.status !== undefined)) {
        return { ok: true, data: parcel };
      }
    }
  }

  try {
    const { bulkParcelStatus } = await import("@/lib/intigo-parcels");
    const rBulk = await bulkParcelStatus(teamId, [clean]);
    if (rBulk.ok && Array.isArray((rBulk as any).data?.parcels) && (rBulk as any).data.parcels.length > 0) {
      const item = (rBulk as any).data.parcels[0];
      if (item.found) {
        return { ok: true, data: item };
      }
    }
  } catch {}

  const errMsg = !r1.ok ? (r1 as any).message : "Colis non trouvé chez Intigo";
  return { ok: false, error: errMsg };
}

/**
 * POST /api/orders/import-tracking
 * Importe une liste de codeBars/tracking depuis Colissimo, InstaDelivery ou Intigo.
 * Crée ou met à jour les commandes en base.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requirePermission("orders:write");
    if (auth.response) return auth.response;

    const teamId = auth.user?.teamId;
    if (!teamId) {
      return NextResponse.json(
        { success: false, message: "Aucun workspace actif trouvé pour cet utilisateur." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const { trackingNumbers, codes, codeBars, text } = body;
    const selectedProvider: ImportProvider =
      body.provider === "COLISSIMO" || body.provider === "INSTADELIVERY" || body.provider === "INTIGO" || body.provider === "COSMOS"
        ? body.provider
        : "AUTO";
    
    let rawInput: string[] = [];
    if (Array.isArray(trackingNumbers)) rawInput = [...rawInput, ...trackingNumbers];
    if (Array.isArray(codes)) rawInput = [...rawInput, ...codes];
    if (Array.isArray(codeBars)) rawInput = [...rawInput, ...codeBars];
    if (typeof text === "string") rawInput = [...rawInput, ...parseTrackingCodes(text)];

    rawInput = rawInput.map(String);

    const rawCleaned = deduplicateTrackingCodes(rawInput.map(normalizeTrackingCode));

    if (rawCleaned.length === 0) {
      return NextResponse.json({ success: false, message: "Aucun code fourni" }, { status: 400 });
    }

    const colissimoCodes: string[] = [];
    const instaCodes: string[] = [];
    const intigoCodes: string[] = [];
    const cosmosCodes: string[] = [];
    const byProvider: Record<
      string,
      { created: number; updated: number; skipped: number; failed: number; error?: string }
    > = {};
    const results = { created: 0, updated: 0, skipped: 0, failed: 0, byProvider, details: [] as any[] };

    const recordOutcome = (provider: string, action: IdempotentAction) => {
      if (!byProvider[provider]) {
        byProvider[provider] = { created: 0, updated: 0, skipped: 0, failed: 0 };
      }
      if (action === "created") {
        results.created++;
        byProvider[provider].created++;
      } else if (action === "updated") {
        results.updated++;
        byProvider[provider].updated++;
      } else {
        results.skipped++;
        byProvider[provider].skipped++;
      }
    };

    const recordFailure = (provider: string, tracking: string, error: string) => {
      results.failed++;
      if (!byProvider[provider]) {
        byProvider[provider] = { created: 0, updated: 0, skipped: 0, failed: 0 };
      }
      byProvider[provider].failed++;
      if (!byProvider[provider].error) {
        byProvider[provider].error = error;
      }
      results.details.push({ tracking, provider, action: "failed", error });
    };

    for (const c of rawCleaned) {
      if (!isValidTrackingCode(c)) {
        results.failed++;
        results.details.push({ tracking: c, status: "FAILED", error: "Format invalide (attendu: 10 à 18 chiffres, ou code-barres Intigo ex: 8743434S8)" });
        continue;
      }
      const detected = detectTrackingProvider(c);

      if (selectedProvider === "COLISSIMO") {
        if (detected === "InstaDelivery" || detected === "Intigo" || detected === "Cosmos") {
          results.failed++;
          results.details.push({ tracking: c, status: "FAILED", error: `Ce code semble être ${detected}. Choisissez ${detected} ou Auto-détection.` });
          continue;
        }
        colissimoCodes.push(c);
        continue;
      }

      if (selectedProvider === "INSTADELIVERY") {
        if (detected === "Colissimo" || detected === "Intigo" || detected === "Cosmos") {
          results.failed++;
          results.details.push({ tracking: c, status: "FAILED", error: `Ce code semble être ${detected}. Choisissez ${detected} ou Auto-détection.` });
          continue;
        }
        instaCodes.push(c);
        continue;
      }

      if (selectedProvider === "INTIGO") {
        if (detected === "Colissimo" || detected === "InstaDelivery" || detected === "Cosmos") {
          results.failed++;
          results.details.push({ tracking: c, status: "FAILED", error: `Ce code semble être ${detected}. Choisissez ${detected} ou Auto-détection.` });
          continue;
        }
        intigoCodes.push(c);
        continue;
      }

      if (selectedProvider === "COSMOS") {
        if (detected === "Colissimo" || detected === "InstaDelivery" || detected === "Intigo") {
          results.failed++;
          results.details.push({ tracking: c, status: "FAILED", error: `Ce code semble être ${detected}. Choisissez ${detected} ou Auto-détection.` });
          continue;
        }
        cosmosCodes.push(c);
        continue;
      }

      // Mode AUTO
      if (detected === "Colissimo") {
        colissimoCodes.push(c);
      } else if (detected === "InstaDelivery") {
        instaCodes.push(c);
      } else if (detected === "Intigo") {
        intigoCodes.push(c);
      } else if (detected === "Cosmos") {
        cosmosCodes.push(c);
      } else {
        // Fallback si non déterminé : si contient une lettre, orienter vers Intigo
        if (/[A-Z]/i.test(c)) {
          intigoCodes.push(c);
        } else {
          // Si 12 chiffres, orienter vers Cosmos
          if (/^\d{12}$/.test(c)) {
            cosmosCodes.push(c);
          } else {
            results.failed++;
            results.details.push({ tracking: c, status: "FAILED", error: "Prestataire non détecté pour ce format de code" });
          }
        }
      }
    }

    if (colissimoCodes.length === 0 && instaCodes.length === 0 && intigoCodes.length === 0 && cosmosCodes.length === 0) {
      return NextResponse.json({
        success: true,
        message: results.failed > 0 ? "Tous les codes sont invalides" : "Aucun code détecté",
        results,
      });
    }

    console.log(`[import-tracking] Colissimo: ${colissimoCodes.length} | InstaDelivery: ${instaCodes.length} | Intigo: ${intigoCodes.length} | Cosmos: ${cosmosCodes.length}`);

    // ── Colissimo ────────────────────────────────────────────────────────
    if (colissimoCodes.length > 0) {
      try {
        const config = await getColissimoConfig(teamId);
        if (!config) {
          colissimoCodes.forEach(c => recordFailure("COLISSIMO", c, "Colissimo non configuré"));
        } else {
          const BATCH = 50;
          for (let i = 0; i < colissimoCodes.length; i += BATCH) {
            const batch = colissimoCodes.slice(i, i + BATCH);

            if (batch.length >= 1) {
              const r = await listColis(teamId, batch);
              if (r.success && r.colis.length > 0) {
                for (const c of r.colis) {
                  try {
                    const action = await upsertColissimoOrder(teamId, c);
                    recordOutcome("COLISSIMO", action);
                    results.details.push({ tracking: c.codeBar, status: c.etat, action, provider: "COLISSIMO" });
                  } catch (e) {
                    recordFailure("COLISSIMO", c.codeBar ?? "?", e instanceof Error ? e.message : String(e));
                  }
                }
                for (const err of r.errors) {
                  recordFailure("COLISSIMO", "?", err);
                }
                continue;
              }
              console.log(`[import-tracking] listColis v2 failed, fallback to individual getColis`);
            }

            // Traitement individuel
            for (const codeBar of batch) {
              try {
                const r = await getColisDetails(teamId, codeBar);
                console.log(`[import-tracking] Colissimo ${codeBar}: success=${r.success} error=${r.error ?? "-"}`);
                if (r.success && r.details) {
                  const action = await upsertColissimoOrder(teamId, r.details);
                  recordOutcome("COLISSIMO", action);
                  results.details.push({ tracking: codeBar, status: r.details.etat, action, provider: "COLISSIMO" });
                } else {
                  recordFailure("COLISSIMO", codeBar, r.error ?? "Colis non trouvé");
                }
              } catch (e) {
                recordFailure("COLISSIMO", codeBar, e instanceof Error ? e.message : String(e));
              }
            }
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        colissimoCodes.forEach(c => recordFailure("COLISSIMO", c, msg));
      }
    }

    // ── InstaDelivery ────────────────────────────────────────────────────
    if (instaCodes.length > 0) {
      try {
        const config = await getInstaDeliveryConfig(teamId);
        if (!config) {
          instaCodes.forEach(c => recordFailure("INSTADELIVERY", c, "InstaDelivery non configuré"));
        } else {
          for (const tracking of instaCodes) {
            try {
              const r = await trackInstaDeliveryParcel(tracking, config.id);
              console.log(`[import-tracking] InstaDelivery ${tracking}: success=${r.success} etat=${r.colis?.etat_str ?? "-"} error=${r.error ?? "-"}`);
              if (!r.success || !r.colis) {
                recordFailure("INSTADELIVERY", tracking, explainInstaDeliveryError(r.error));
                continue;
              }
              const action = await upsertInstaOrder(teamId, r.colis);
              recordOutcome("INSTADELIVERY", action);
              results.details.push({ tracking, status: r.colis.etat_str, action, provider: "INSTADELIVERY" });
            } catch (e) {
              const errMsg = e instanceof Error ? e.message : String(e);
              console.error(`[import-tracking] InstaDelivery ${tracking} exception:`, errMsg);
              recordFailure("INSTADELIVERY", tracking, errMsg);
            }
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        instaCodes.forEach(c => recordFailure("INSTADELIVERY", c, msg));
      }
    }

    // ── Intigo ───────────────────────────────────────────────────────────
    if (intigoCodes.length > 0) {
      try {
        const config = await resolveIntigoConfig(teamId);
        if (!config) {
          intigoCodes.forEach(c => recordFailure("INTIGO", c, "Intigo non configuré (clé API manquante)"));
        } else {
          for (const tracking of intigoCodes) {
            try {
              const r = await fetchIntigoParcel(teamId, tracking);
              console.log(`[import-tracking] Intigo ${tracking}: ok=${r.ok} error=${r.error ?? "-"}`);
              if (!r.ok || !r.data) {
                recordFailure("INTIGO", tracking, r.error || "Colis Intigo non trouvé");
                continue;
              }
              const action = await upsertIntigoOrder(teamId, tracking, r.data);
              const rawStatus = codeOf(r.data);
              const statusLabel = intigoStatusLabel(rawStatus);
              recordOutcome("INTIGO", action);
              results.details.push({ tracking, status: statusLabel, action, provider: "INTIGO" });
            } catch (e) {
              const errMsg = e instanceof Error ? e.message : String(e);
              console.error(`[import-tracking] Intigo ${tracking} exception:`, errMsg);
              recordFailure("INTIGO", tracking, errMsg);
            }
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        intigoCodes.forEach(c => recordFailure("INTIGO", c, msg));
      }
    }

    // ── Cosmos Delivery ──────────────────────────────────────────────────
    if (cosmosCodes.length > 0) {
      try {
        const config = await resolveCosmosConfig(teamId);
        if (!config) {
          cosmosCodes.forEach(c => recordFailure("COSMOS", c, "Cosmos Delivery non configuré"));
        } else {
          const BATCH = 50;
          for (let i = 0; i < cosmosCodes.length; i += BATCH) {
            const batch = cosmosCodes.slice(i, i + BATCH);
            const apiRes = await listCosmosOrders(teamId, { barcode: batch.join(","), limit: batch.length });
            const cosmosOrders = apiRes.ok && Array.isArray(apiRes.data?.data) ? apiRes.data.data : [];
            const cosmosMap = new Map<string, any>();
            for (const co of cosmosOrders) {
              if (co.barcode) cosmosMap.set(String(co.barcode).toUpperCase(), co);
              if (co.id) cosmosMap.set(String(co.id).toUpperCase(), co);
              if (co.integrationBarcode) cosmosMap.set(String(co.integrationBarcode).toUpperCase(), co);
              if (co.externalBarcode) cosmosMap.set(String(co.externalBarcode).toUpperCase(), co);
            }

            // Récupération des détails complets (destinataire, tel, adresse, montant) depuis les bordereaux Cosmos
            const barcodesToFetch = cosmosOrders.map((o) => o.barcode).filter(Boolean);
            const detailsMap = await fetchCosmosOrderFullDetails(teamId, barcodesToFetch);

            for (const code of batch) {
              const co = cosmosMap.get(code) || cosmosMap.get(code.padStart(12, "0"));
              if (!co) {
                recordFailure("COSMOS", code, "Colis non trouvé chez Cosmos");
                continue;
              }
              try {
                const details = detailsMap.get(co.barcode) || detailsMap.get(co.id);
                const action = await upsertCosmosOrder(teamId, co, details);
                recordOutcome("COSMOS", action);
                results.details.push({ tracking: code, status: cosmosStatusLabel(co.status), action, provider: "COSMOS" });
              } catch (e) {
                const errMsg = e instanceof Error ? e.message : String(e);
                recordFailure("COSMOS", code, errMsg);
              }
            }
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        cosmosCodes.forEach(c => recordFailure("COSMOS", c, msg));
      }
    }

    const failedProviders = Object.entries(byProvider)
      .filter(([, s]) => s.failed > 0 && s.error)
      .map(([provider, s]) => ({ provider, error: s.error! }));

    const message = formatSyncSummary({
      prefix: "Import",
      created: results.created,
      updated: results.updated,
      skipped: results.skipped,
      failedCount: results.failed,
      failedProviders,
    });

    console.log(`[import-tracking] Done: created=${results.created} updated=${results.updated} skipped=${results.skipped} failed=${results.failed}`);

    return NextResponse.json({
      success: true,
      message,
      results,
    });
  } catch (err) {
    console.error("[import-tracking] Error:", err);
    return NextResponse.json({ success: false, message: err instanceof Error ? err.message : "Erreur serveur" }, { status: 500 });
  }
}

// ── Upsert Colissimo order ────────────────────────────────────────────
async function upsertColissimoOrder(teamId: string, c: any): Promise<IdempotentAction> {
  return withNaturalKeyLock(
    buildOrderNaturalKey(teamId, "COLISSIMO", c.codeBar, c.reference),
    async () => {
      const mappedStatus = mapColissimoStatusStr(c.etat ?? "");
      const isPaid = mappedStatus === "PAID_DELIVERED" || !!c.numPaiement;
      const isReturn = isReturnStatus(mappedStatus);

      const { getFinanceSettings, calculateOrderFinance } = await import("@/lib/finance");
      const settings = await getFinanceSettings(teamId, "COLISSIMO");
      const finance = calculateOrderFinance({
        totalAmount: c.prix || 0,
        status: mappedStatus,
        settings,
      });

      const existing = await prisma.order.findFirst({
        where: {
          teamId,
          shippingProvider: "COLISSIMO",
          OR: [
            { trackingNumber: c.codeBar },
            ...(c.reference ? [{ reference: c.reference }] : []),
          ],
        },
      });

      const colisOpDate =
        parseOperationDate(c.dateLivraison) ||
        parseOperationDate(c.dateEnlevement) ||
        parseOperationDate(c.dateCreation) ||
        null;

      if (existing) {
        const nextData = {
          status: mappedStatus,
          apiStatus: c.etat || existing.apiStatus,
          shippingProvider: "COLISSIMO",
          customerName: c.client || existing.customerName,
          customerPhone: c.tel1 || existing.customerPhone,
          shippingAddress: c.adresse || existing.shippingAddress,
          shippingCity: c.ville || existing.shippingCity,
          revenue: c.prix > 0 ? c.prix : existing.revenue,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          paymentNumber: c.numPaiement || existing.paymentNumber,
          deliveredAt: c.dateLivraison ? new Date(c.dateLivraison) : existing.deliveredAt,
          pickedUpAt: c.dateEnlevement ? new Date(c.dateEnlevement) : existing.pickedUpAt,
          operationDate: colisOpDate ?? existing.operationDate,
        };
        const changed = hasOrderChanged(existing, nextData);
        if (changed) {
          await prisma.order.update({
            where: { id: existing.id },
            data: { ...nextData, importedAt: new Date() },
          });
        }
        if (isReturn) await maybeCreateReturnStockMovement(existing.id);
        await maybeUpsertRevenue(teamId, existing.id, "COLISSIMO", c.codeBar, c.reference, c.etat, finance.validatedRevenue || c.prix || 0, finance.deliveryCostApplied, finance.returnCostApplied, finance.withholdingTaxApplied, c.numPaiement, isPaid && !isReturn, c.client);
        return changed ? "updated" : "skipped";
      }

      const order = await prisma.order.create({
        data: {
          teamId, status: mappedStatus,
          revenue: c.prix || 0, cost: 0, profit: 0,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          shippingProvider: "COLISSIMO",
          trackingNumber: c.codeBar,
          reference: c.reference,
          customerName: c.client,
          customerPhone: c.tel1,
          shippingAddress: c.adresse,
          shippingCity: c.ville,
          shippingZip: c.gouvernorat,
          apiStatus: c.etat,
          paymentNumber: c.numPaiement,
          deliveredAt: c.dateLivraison ? new Date(c.dateLivraison) : undefined,
          pickedUpAt: c.dateEnlevement ? new Date(c.dateEnlevement) : undefined,
          operationDate: colisOpDate ?? undefined,
          date: parseOperationDate(c.dateCreation) ?? new Date(),
          importedAt: new Date(),
        },
      });
      if (isReturn) await maybeCreateReturnStockMovement(order.id);
      await maybeUpsertRevenue(teamId, order.id, "COLISSIMO", c.codeBar, c.reference, c.etat, finance.validatedRevenue || c.prix || 0, finance.deliveryCostApplied, finance.returnCostApplied, finance.withholdingTaxApplied, c.numPaiement, isPaid && !isReturn, c.client);
      return "created";
    }
  );
}

// ── Upsert InstaDelivery order ────────────────────────────────────────
async function upsertInstaOrder(teamId: string, colis: any): Promise<IdempotentAction> {
  const tracking = colis.code_barre ?? colis.tracking_number ?? colis.barcode ?? "";
  return withNaturalKeyLock(
    buildOrderNaturalKey(teamId, "INSTADELIVERY", tracking, colis.reference),
    async () => {
      const montant = parseFloat(colis.montant_reception ?? colis.amount ?? "0") || 0;
      const etatStr = colis.etat_str ?? colis.status ?? "";

      const mappedStatus = mapInstaDeliveryStatusCode(colis.etat ?? 0) || mapInstaDeliveryStatusStr(etatStr);
      const isPaid = ["PAID_DELIVERED", "DELIVERED", "DELIVERED_CLOSED"].includes(mappedStatus) && montant > 0;
      const isReturn = isReturnStatus(mappedStatus);

      const { getFinanceSettings, calculateOrderFinance } = await import("@/lib/finance");
      const settings = await getFinanceSettings(teamId, "INSTADELIVERY");
      const finance = calculateOrderFinance({
        totalAmount: montant,
        status: mappedStatus,
        settings,
      });

      const existing = await prisma.order.findFirst({
        where: {
          teamId,
          shippingProvider: "INSTADELIVERY",
          OR: [
            { trackingNumber: tracking },
            ...(colis.reference ? [{ reference: colis.reference }] : []),
          ],
        },
      });

      const instaOpDate = parseOperationDate(colis.last_operation_date) || null;
      const instaCreatedAt = parseOperationDate(colis.created_at) || null;

      const isDelivered = ["DELIVERED", "DELIVERED_CLOSED", "EXCHANGE_DELIVERED"].includes(mappedStatus);
      const isPickedUp = mappedStatus === "PICKED_UP";

      if (existing) {
        const nextData = {
          status: mappedStatus || existing.status,
          apiStatus: etatStr || existing.apiStatus,
          shippingProvider: "INSTADELIVERY",
          customerName: colis.nom_destinataire || existing.customerName,
          customerPhone: colis.tel_destinataire || existing.customerPhone,
          shippingAddress: colis.adresse_destinataire || existing.shippingAddress,
          shippingCity: existing.shippingCity,
          revenue: montant > 0 ? montant : existing.revenue,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          operationDate: instaOpDate ?? existing.operationDate,
          deliveredAt: isDelivered && instaOpDate ? instaOpDate : existing.deliveredAt,
          pickedUpAt: isPickedUp && instaOpDate ? instaOpDate : existing.pickedUpAt,
          paymentNumber: colis.payement_mode || existing.paymentNumber || null,
        };
        const changed = hasOrderChanged(existing, nextData);
        if (changed) {
          await prisma.order.update({
            where: { id: existing.id },
            data: { ...nextData, importedAt: new Date() },
          });
        }
        if (isReturn) await maybeCreateReturnStockMovement(existing.id);
        await maybeUpsertRevenue(teamId, existing.id, "INSTADELIVERY", tracking, colis.reference, etatStr, finance.validatedRevenue || montant, finance.deliveryCostApplied, finance.returnCostApplied, finance.withholdingTaxApplied, null, isPaid && !isReturn, colis.nom_destinataire);
        return changed ? "updated" : "skipped";
      }

      const order = await prisma.order.create({
        data: {
          teamId, status: mappedStatus,
          revenue: montant, cost: 0, profit: 0,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          shippingProvider: "INSTADELIVERY",
          trackingNumber: tracking,
          reference: colis.reference,
          customerName: colis.nom_destinataire,
          customerPhone: colis.tel_destinataire,
          shippingAddress: colis.adresse_destinataire,
          shippingCity: colis.ville_destinataire,
          apiStatus: etatStr,
          paymentNumber: colis.payement_mode || null,
          operationDate: instaOpDate ?? undefined,
          deliveredAt: isDelivered && instaOpDate ? instaOpDate : undefined,
          pickedUpAt: isPickedUp && instaOpDate ? instaOpDate : undefined,
          date: instaCreatedAt ?? new Date(),
          importedAt: new Date(),
        },
      });
      if (isReturn) await maybeCreateReturnStockMovement(order.id);
      await maybeUpsertRevenue(teamId, order.id, "INSTADELIVERY", tracking, colis.reference, etatStr, finance.validatedRevenue || montant, finance.deliveryCostApplied, finance.returnCostApplied, finance.withholdingTaxApplied, null, isPaid && !isReturn, colis.nom_destinataire);
      return "created";
    }
  );
}

// ── Upsert Intigo order ───────────────────────────────────────────────
async function upsertIntigoOrder(teamId: string, trackingInput: string, detail: any): Promise<IdempotentAction> {
  const parcelObj = detail?.parcel ?? detail?.data ?? detail;
  const nid = String(parcelObj.nid ?? parcelObj.barcode ?? parcelObj.code_barre ?? trackingInput).trim();
  const cid = parcelObj.cid ?? parcelObj.reference ?? parcelObj.client_id ?? null;

  return withNaturalKeyLock(
    buildOrderNaturalKey(teamId, "INTIGO", nid || trackingInput, cid),
    async () => {
      const recipientName = parcelObj.client_name ?? parcelObj.recipient_name ?? parcelObj.nom_destinataire ?? parcelObj.client ?? parcelObj.customer_name ?? "";
      const phone = parcelObj.client_phone ?? parcelObj.phone1 ?? parcelObj.phone ?? parcelObj.tel1 ?? parcelObj.tel_destinataire ?? "";
      const address = parcelObj.destination_address ?? parcelObj.adresse_destinataire ?? parcelObj.address ?? "";
      const city = parcelObj.destination_city ?? parcelObj.city_name ?? parcelObj.destination_city_name ?? (typeof parcelObj.destination_city === "string" ? parcelObj.destination_city : parcelObj.destination_city?.name) ?? parcelObj.ville ?? "";
      const price = parseFloat(parcelObj.price ?? parcelObj.cod_amount ?? parcelObj.codAmount ?? parcelObj.montant ?? "0") || 0;
      const productName = parcelObj.description ?? parcelObj.product_name ?? "Colis";
      const quantity = Number(parcelObj.package_size) || 1;

      const rawCode = codeOf(parcelObj);
      const mappedStatus = mapIntigoStatusCode(rawCode);
      const statusLabel = parcelObj.status_label ?? intigoStatusLabel(rawCode);
      const isPaid = (mappedStatus === "DELIVERED" || mappedStatus === "PAID_DELIVERED") && price > 0;
      const isReturn = isReturnStatus(mappedStatus);

      const { getFinanceSettings, calculateOrderFinance } = await import("@/lib/finance");
      const settings = await getFinanceSettings(teamId, "INTIGO");
      const finance = calculateOrderFinance({
        totalAmount: price,
        status: mappedStatus,
        settings,
      });

      const existing = await prisma.order.findFirst({
        where: {
          teamId,
          shippingProvider: "INTIGO",
          OR: [
            { trackingNumber: trackingInput },
            { trackingNumber: nid },
            ...(cid ? [{ reference: cid }] : []),
          ],
        },
      });

      const intigoOpDate = parseOperationDate(parcelObj.updated_at || parcelObj.last_operation_date || parcelObj.delivered_at) || null;
      const intigoCreatedAt = parseOperationDate(parcelObj.created_at || parcelObj.date_creation) || null;
      const isDelivered = mappedStatus === "DELIVERED" || mappedStatus === "PAID_DELIVERED";
      const isPickedUp = mappedStatus === "PICKED_UP";

      let orderId = "";
      let action: IdempotentAction = "created";

      if (existing) {
        orderId = existing.id;
        const nextData = {
          status: mappedStatus || existing.status,
          apiStatus: statusLabel || existing.apiStatus,
          shippingProvider: "INTIGO",
          customerName: recipientName || existing.customerName,
          customerPhone: phone || existing.customerPhone,
          shippingAddress: address || existing.shippingAddress,
          shippingCity: city || existing.shippingCity,
          revenue: price > 0 ? price : existing.revenue,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          paymentNumber: existing.paymentNumber,
          operationDate: intigoOpDate ?? existing.operationDate,
          deliveredAt: isDelivered && intigoOpDate ? intigoOpDate : existing.deliveredAt,
          pickedUpAt: isPickedUp && intigoOpDate ? intigoOpDate : existing.pickedUpAt,
        };
        const changed = hasOrderChanged(existing, nextData) ||
          (productName && productName !== existing.productName) ||
          (quantity && quantity !== existing.quantity);
        if (changed) {
          action = "updated";
          await prisma.order.update({
            where: { id: existing.id },
            data: {
              ...nextData,
              productName: productName || existing.productName,
              quantity: quantity || existing.quantity,
              importedAt: new Date(),
            },
          });
        } else {
          action = "skipped";
        }
      } else {
        action = "created";
        const order = await prisma.order.create({
          data: {
            teamId,
            status: mappedStatus,
            revenue: price,
            cost: 0,
            profit: 0,
            validatedRevenue: finance.validatedRevenue,
            deliveryCostApplied: finance.deliveryCostApplied,
            returnCostApplied: finance.returnCostApplied,
            withholdingTaxApplied: finance.withholdingTaxApplied,
            netProfit: finance.netProfit,
            shippingProvider: "INTIGO",
            trackingNumber: trackingInput,
            reference: cid || undefined,
            customerName: recipientName || "Client",
            customerPhone: phone || undefined,
            shippingAddress: address || undefined,
            shippingCity: city || undefined,
            productName: productName || undefined,
            quantity,
            apiStatus: statusLabel,
            operationDate: intigoOpDate ?? undefined,
            deliveredAt: isDelivered && intigoOpDate ? intigoOpDate : undefined,
            pickedUpAt: isPickedUp && intigoOpDate ? intigoOpDate : undefined,
            date: intigoCreatedAt ?? new Date(),
            importedAt: new Date(),
          },
        });
        orderId = order.id;
      }

      // Mettre à jour ou créer la ligne IntigoParcel (clé naturelle teamId_nid)
      try {
        const codeNum = Number.isInteger(Number(rawCode)) ? Number(rawCode) : null;
        await (prisma as any).intigoParcel.upsert({
          where: { teamId_nid: { teamId, nid } },
          create: {
            teamId,
            orderId,
            nid,
            cid: cid || undefined,
            statusCode: codeNum,
            statusLabel,
            codAmount: price,
            recipientName: recipientName ? String(recipientName).slice(0, 200) : undefined,
            phone: phone ? String(phone).slice(0, 60) : undefined,
            rawDetail: parcelObj,
            lastSyncAt: new Date(),
          },
          update: {
            orderId,
            statusCode: codeNum,
            statusLabel,
            codAmount: price,
            recipientName: recipientName ? String(recipientName).slice(0, 200) : undefined,
            phone: phone ? String(phone).slice(0, 60) : undefined,
            rawDetail: parcelObj,
            lastSyncAt: new Date(),
          },
        });
      } catch (err) {
        console.warn("[import-tracking] Intigo parcel upsert warn:", err);
      }

      if (isReturn) await maybeCreateReturnStockMovement(orderId);
      await maybeUpsertRevenue(teamId, orderId, "INTIGO", trackingInput, cid, statusLabel, finance.validatedRevenue || price, finance.deliveryCostApplied, finance.returnCostApplied, finance.withholdingTaxApplied, null, isPaid && !isReturn, recipientName);
      if (action !== "skipped") {
        await logIntigoHistory(teamId, { orderId, nid, action: "import", success: true, message: `${trackingInput} (${statusLabel})` });
      }

      return action;
    }
  );
}

// ── Upsert Cosmos Delivery order ──────────────────────────────────────
async function upsertCosmosOrder(teamId: string, co: any, details?: CosmosLabelParsedDetails): Promise<IdempotentAction> {
  const barcode = String(co.barcode || co.id || "").trim();
  const cosmosId = String(co.id || co.barcode || "").trim();
  return withNaturalKeyLock(
    buildOrderNaturalKey(teamId, "COSMOS", barcode || cosmosId, co.externalBarcode || co.integrationBarcode),
    async () => {
      const name = details?.customerName || co.name || "";
      const phone = details?.customerPhone || co.phone || "";
      const address = details?.shippingAddress || co.address || "";
      const city = details?.shippingCity || co.city || "";
      const productName = details?.productName || co.content || "";
      const quantity = details?.quantity || Number(co.quantity) || 1;
      const totalAmount = details?.totalAmount || Number(co.totalAmount) || 0;
      const status = co.status || "pending";
      const paymentStatus = co.paymentStatus || "unpaid";
      const mappedStatus = mapCosmosStatus(status);
      const statusLabel = cosmosStatusLabel(status);
      const isPaid = (mappedStatus === "DELIVERED" || mappedStatus === "PAID_DELIVERED" || paymentStatus === "paid") && totalAmount > 0;
      const isReturn = isReturnStatus(mappedStatus);

      const { getFinanceSettings, calculateOrderFinance } = await import("@/lib/finance");
      const settings = await getFinanceSettings(teamId, "COSMOS");
      const finance = calculateOrderFinance({
        totalAmount,
        status: mappedStatus,
        settings,
      });

      const existing = await prisma.order.findFirst({
        where: {
          teamId,
          shippingProvider: "COSMOS",
          OR: [
            { trackingNumber: barcode },
            { trackingNumber: cosmosId },
            ...(co.externalBarcode ? [{ reference: co.externalBarcode }] : []),
            ...(co.integrationBarcode ? [{ reference: co.integrationBarcode }] : []),
          ],
        },
      });

      const opDate = parseOperationDate(co.updatedAt || co.createdAt) || null;
      const isDelivered = mappedStatus === "DELIVERED" || mappedStatus === "PAID_DELIVERED";
      const isPickedUp = mappedStatus === "PICKED_UP" || mappedStatus === "READY_FOR_PICKUP";

      let orderId = "";
      let action: IdempotentAction = "created";

      if (existing) {
        orderId = existing.id;
        const nextData = {
          status: mappedStatus || existing.status,
          apiStatus: statusLabel || existing.apiStatus,
          shippingProvider: "COSMOS",
          customerName: name || existing.customerName,
          customerPhone: phone || existing.customerPhone,
          shippingAddress: address || existing.shippingAddress,
          shippingCity: city || existing.shippingCity,
          revenue: totalAmount > 0 ? totalAmount : existing.revenue,
          validatedRevenue: finance.validatedRevenue,
          deliveryCostApplied: finance.deliveryCostApplied,
          returnCostApplied: finance.returnCostApplied,
          withholdingTaxApplied: finance.withholdingTaxApplied,
          netProfit: finance.netProfit,
          paymentNumber: existing.paymentNumber,
          operationDate: opDate ?? existing.operationDate,
          deliveredAt: isDelivered && opDate ? opDate : existing.deliveredAt,
          pickedUpAt: isPickedUp && opDate ? opDate : existing.pickedUpAt,
        };
        const changed = hasOrderChanged(existing, nextData) ||
          (productName && productName !== existing.productName) ||
          (quantity && quantity !== existing.quantity);
        if (changed) {
          action = "updated";
          await prisma.order.update({
            where: { id: existing.id },
            data: {
              ...nextData,
              productName: productName || existing.productName,
              quantity: quantity || existing.quantity,
              importedAt: new Date(),
            },
          });
        } else {
          action = "skipped";
        }
      } else {
        action = "created";
        const order = await prisma.order.create({
          data: {
            teamId,
            status: mappedStatus,
            revenue: totalAmount,
            cost: 0,
            profit: 0,
            validatedRevenue: finance.validatedRevenue,
            deliveryCostApplied: finance.deliveryCostApplied,
            returnCostApplied: finance.returnCostApplied,
            withholdingTaxApplied: finance.withholdingTaxApplied,
            netProfit: finance.netProfit,
            shippingProvider: "COSMOS",
            trackingNumber: barcode,
            reference: co.externalBarcode || co.integrationBarcode || undefined,
            customerName: name || "Client",
            customerPhone: phone || undefined,
            shippingAddress: address || undefined,
            shippingCity: city || undefined,
            productName: productName || undefined,
            quantity,
            apiStatus: statusLabel,
            operationDate: opDate ?? undefined,
            deliveredAt: isDelivered && opDate ? opDate : undefined,
            pickedUpAt: isPickedUp && opDate ? opDate : undefined,
            date: parseOperationDate(co.createdAt) ?? new Date(),
            importedAt: new Date(),
          },
        });
        orderId = order.id;
      }

      // CosmosOrder upsert
      try {
        await (prisma as any).cosmosOrder.upsert({
          where: { teamId_cosmosId: { teamId, cosmosId } },
          create: {
            teamId,
            orderId,
            cosmosId,
            barcode,
            name: name ? String(name).slice(0, 200) : undefined,
            phone: phone ? String(phone).slice(0, 60) : undefined,
            address: address ? String(address).slice(0, 300) : undefined,
            city: city ? String(city).slice(0, 100) : undefined,
            status,
            paymentStatus,
            totalAmount,
            quantity: Number(co.quantity) || 1,
            content: productName ? String(productName).slice(0, 500) : undefined,
            printed: Boolean(co.printed),
            externalBarcode: co.externalBarcode,
            integrationBarcode: co.integrationBarcode,
            labelUrl: `/api/cosmos/labels?barcode=${barcode}`,
            rawDetail: co,
            lastSyncAt: new Date(),
          },
          update: {
            orderId,
            barcode,
            name: name ? String(name).slice(0, 200) : undefined,
            phone: phone ? String(phone).slice(0, 60) : undefined,
            address: address ? String(address).slice(0, 300) : undefined,
            city: city ? String(city).slice(0, 100) : undefined,
            status,
            paymentStatus,
            totalAmount,
            quantity: Number(co.quantity) || 1,
            content: productName ? String(productName).slice(0, 500) : undefined,
            printed: Boolean(co.printed),
            labelUrl: `/api/cosmos/labels?barcode=${barcode}`,
            rawDetail: co,
            lastSyncAt: new Date(),
          },
        });
      } catch (err) {
        console.warn("[import-tracking] Cosmos order upsert warn:", err);
      }

      if (isReturn) await maybeCreateReturnStockMovement(orderId);
      await maybeUpsertRevenue(
        teamId,
        orderId,
        "COSMOS",
        barcode,
        co.externalBarcode || co.integrationBarcode,
        statusLabel,
        finance.validatedRevenue || totalAmount,
        finance.deliveryCostApplied,
        finance.returnCostApplied,
        finance.withholdingTaxApplied,
        null,
        isPaid && !isReturn,
        name
      );

      return action;
    }
  );
}

// ── Revenue upsert helper ────────────────────────────────────────────
async function maybeUpsertRevenue(
  teamId: string, orderId: string, provider: string,
  trackingNumber: string, reference: string | null, apiStatus: string,
  amount: number, deliveryFee: number, returnFee: number, withholdingTaxApplied: number,
  paymentNumber: string | null, isPaymentReceived: boolean,
  customerName: string | null,
) {
  try {
    await upsertDeliveryRevenueIdempotent({
      teamId,
      orderId,
      provider,
      trackingNumber,
      reference,
      apiStatus,
      amount,
      deliveryFee,
      returnFee,
      withholdingTaxApplied,
      paymentNumber,
      isPaymentReceived,
      customerName,
    });
  } catch (e) {
    console.error("[import-tracking] revenue upsert error:", e);
  }
}

// ── Mouvement stock retour (anti-doublon) ────────────────────────────
async function maybeCreateReturnStockMovement(orderId: string) {
  try {
    await ensureReturnStockMovementIdempotent(orderId);
  } catch (e) {
    console.error("[import-tracking] stock movement error:", e);
  }
}
