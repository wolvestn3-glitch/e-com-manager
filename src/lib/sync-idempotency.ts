import { prisma } from "@/lib/prisma";

export type IdempotentAction = "created" | "updated" | "skipped";

const naturalKeyLocks = new Map<string, Promise<unknown>>();

/**
 * Normalizes and deduplicates tracking codes while preserving first-seen order.
 */
export function deduplicateTrackingCodes(codes: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of codes) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    const key = trimmed.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Builds a strictly team-scoped natural key for locking/deduplication.
 */
export function buildOrderNaturalKey(
  teamId: string,
  provider: string,
  trackingNumber?: string | null,
  reference?: string | null
): string {
  const idPart = String(trackingNumber || reference || "")
    .trim()
    .toUpperCase();
  return `${teamId}:${provider.trim().toUpperCase()}:${idPart}`;
}

/**
 * Serializes concurrent operations targeting the same team-scoped natural key.
 */
export async function withNaturalKeyLock<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = naturalKeyLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current, () => current);
  naturalKeyLocks.set(key, chained);

  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (naturalKeyLocks.get(key) === chained) {
      naturalKeyLocks.delete(key);
    }
  }
}

function datesEqual(
  a?: Date | string | null,
  b?: Date | string | null
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const da = a instanceof Date ? a.getTime() : new Date(a).getTime();
  const db = b instanceof Date ? b.getTime() : new Date(b).getTime();
  if (Number.isNaN(da) && Number.isNaN(db)) return true;
  return da === db;
}

function numbersEqual(a?: number | null, b?: number | null): boolean {
  const na = Number(a ?? 0);
  const nb = Number(b ?? 0);
  return Math.abs(na - nb) < 0.0001;
}

function stringsEqual(a?: string | null, b?: string | null): boolean {
  return (a ?? "").trim() === (b ?? "").trim();
}

export interface OrderSnapshotComparable {
  status?: string | null;
  apiStatus?: string | null;
  shippingProvider?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  shippingAddress?: string | null;
  shippingCity?: string | null;
  revenue?: number | null;
  validatedRevenue?: number | null;
  deliveryCostApplied?: number | null;
  returnCostApplied?: number | null;
  withholdingTaxApplied?: number | null;
  netProfit?: number | null;
  paymentNumber?: string | null;
  deliveredAt?: Date | string | null;
  pickedUpAt?: Date | string | null;
  operationDate?: Date | string | null;
}

/**
 * Returns true only when at least one tracked business field changed.
 */
export function hasOrderChanged(
  existing: OrderSnapshotComparable,
  next: OrderSnapshotComparable
): boolean {
  return !(
    stringsEqual(existing.status, next.status) &&
    stringsEqual(existing.apiStatus, next.apiStatus) &&
    stringsEqual(existing.shippingProvider, next.shippingProvider) &&
    stringsEqual(existing.customerName, next.customerName) &&
    stringsEqual(existing.customerPhone, next.customerPhone) &&
    stringsEqual(existing.shippingAddress, next.shippingAddress) &&
    stringsEqual(existing.shippingCity, next.shippingCity) &&
    numbersEqual(existing.revenue, next.revenue) &&
    numbersEqual(existing.validatedRevenue, next.validatedRevenue) &&
    numbersEqual(existing.deliveryCostApplied, next.deliveryCostApplied) &&
    numbersEqual(existing.returnCostApplied, next.returnCostApplied) &&
    numbersEqual(existing.withholdingTaxApplied, next.withholdingTaxApplied) &&
    numbersEqual(existing.netProfit, next.netProfit) &&
    stringsEqual(existing.paymentNumber, next.paymentNumber) &&
    datesEqual(existing.deliveredAt, next.deliveredAt) &&
    datesEqual(existing.pickedUpAt, next.pickedUpAt) &&
    datesEqual(existing.operationDate, next.operationDate)
  );
}

export interface UpsertRevenueInput {
  teamId: string;
  orderId: string;
  provider: string;
  trackingNumber?: string | null;
  reference?: string | null;
  apiStatus?: string | null;
  amount: number;
  deliveryFee: number;
  returnFee: number;
  withholdingTaxApplied: number;
  paymentNumber?: string | null;
  isPaymentReceived: boolean;
  customerName?: string | null;
  rawData?: unknown;
}

/**
 * Idempotently upserts a DeliveryRevenue row scoped to (teamId, provider, trackingNumber|paymentNumber).
 * Returns "skipped" without issuing an UPDATE when values are unchanged.
 */
export async function upsertDeliveryRevenueIdempotent(
  input: UpsertRevenueInput
): Promise<IdempotentAction> {
  const tracking = input.trackingNumber?.trim() || null;
  const paymentNum = input.paymentNumber?.trim() || null;
  const lockKey = `rev:${input.teamId}:${input.provider}:${tracking || paymentNum || input.orderId}`;

  return withNaturalKeyLock(lockKey, async () => {
    const orClauses = [
      tracking ? { trackingNumber: tracking } : undefined,
      paymentNum ? { paymentNumber: paymentNum } : undefined,
    ].filter(Boolean) as Array<
      { trackingNumber: string } | { paymentNumber: string }
    >;

    const existing =
      orClauses.length > 0
        ? await prisma.deliveryRevenue.findFirst({
            where: {
              teamId: input.teamId,
              provider: input.provider,
              OR: orClauses,
            },
          })
        : await prisma.deliveryRevenue.findFirst({
            where: {
              teamId: input.teamId,
              provider: input.provider,
              orderId: input.orderId,
            },
          });

    const nextPaymentStatus = input.isPaymentReceived
      ? "RECEIVED"
      : existing?.paymentStatus ?? "PENDING";

    if (existing) {
      const nextAmount = input.amount > 0 ? input.amount : existing.amount;
      const nextApiStatus = input.apiStatus ?? existing.apiStatus;
      const nextPayNum = paymentNum ?? existing.paymentNumber;

      const unchanged =
        existing.orderId === input.orderId &&
        stringsEqual(existing.apiStatus, nextApiStatus) &&
        stringsEqual(existing.paymentStatus, nextPaymentStatus) &&
        numbersEqual(existing.amount, nextAmount) &&
        numbersEqual(
          existing.withholdingTaxApplied,
          input.withholdingTaxApplied
        ) &&
        stringsEqual(existing.paymentNumber, nextPayNum);

      if (unchanged) {
        return "skipped";
      }

      await prisma.deliveryRevenue.update({
        where: { id: existing.id },
        data: {
          orderId: input.orderId,
          apiStatus: nextApiStatus,
          paymentStatus: nextPaymentStatus,
          withholdingTaxApplied: input.withholdingTaxApplied || 0,
          ...(input.amount > 0 ? { amount: input.amount } : {}),
          ...(paymentNum ? { paymentNumber: paymentNum } : {}),
        },
      });
      return "updated";
    }

    const netAmount =
      input.amount > 0
        ? Math.max(
            0,
            input.amount -
              input.deliveryFee -
              input.returnFee -
              input.withholdingTaxApplied
          )
        : -(input.deliveryFee + input.returnFee + input.withholdingTaxApplied);

    await prisma.deliveryRevenue.create({
      data: {
        team: { connect: { id: input.teamId } },
        provider: input.provider,
        source: "API_SYNC",
        order: { connect: { id: input.orderId } },
        trackingNumber: tracking || undefined,
        reference: input.reference || undefined,
        customerName: input.customerName || undefined,
        amount: input.amount || 0,
        deliveryFee: input.deliveryFee || 0,
        returnFee: input.returnFee || 0,
        withholdingTaxApplied: input.withholdingTaxApplied || 0,
        netAmount,
        apiStatus: input.apiStatus ?? undefined,
        paymentNumber: paymentNum || undefined,
        paymentStatus: nextPaymentStatus,
        isValidated: false,
        ...(input.rawData !== undefined ? { rawData: input.rawData as any } : {}),
      },
    });
    return "created";
  });
}

/**
 * Atomically creates at most one RETURN_DELIVERED IN StockMovement per order.
 */
export async function ensureReturnStockMovementIdempotent(
  orderId: string
): Promise<"created" | "skipped"> {
  return withNaturalKeyLock(`stock-return:${orderId}`, async () => {
    return prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: { id: true, productId: true, quantity: true },
      });
      if (!order || !order.productId) {
        return "skipped";
      }

      const existing = await tx.stockMovement.findFirst({
        where: { orderId, type: "IN", source: "RETURN_DELIVERED" },
        select: { id: true },
      });
      if (existing) {
        return "skipped";
      }

      const qty = order.quantity || 1;
      await tx.stockMovement.create({
        data: {
          productId: order.productId,
          orderId,
          type: "IN",
          quantity: qty,
          source: "RETURN_DELIVERED",
        },
      });

      await tx.product.update({
        where: { id: order.productId },
        data: { stockQuantity: { increment: qty } },
      });

      return "created";
    });
  });
}

export interface SyncSummaryInput {
  prefix: string;
  created: number;
  updated: number;
  skipped: number;
  failedProviders?: Array<{ provider: string; error: string }>;
  failedCount?: number;
}

/**
 * Formats a human-readable French summary of what changed during sync/import.
 */
export function formatSyncSummary(input: SyncSummaryInput): string {
  const parts = [
    `${input.updated} mise(s) à jour`,
    `${input.created} créée(s)`,
    `${input.skipped} déjà à jour`,
  ];
  if (input.failedCount && input.failedCount > 0) {
    parts.push(`${input.failedCount} échec(s)`);
  }
  let msg = `${input.prefix} : ${parts.join(", ")}`;
  if (input.failedProviders && input.failedProviders.length > 0) {
    const errText = input.failedProviders
      .map((f) => `${f.provider} (${f.error})`)
      .join(" ; ");
    msg += ` — Erreur(s) : ${errText}`;
  }
  return msg;
}
