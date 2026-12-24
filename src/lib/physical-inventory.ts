import { prisma } from "@/lib/prisma";
import {
  MAX_INVENTORY_ITEMS,
  MAX_INVENTORY_QUANTITY,
  MIN_INT32,
} from "@/lib/products-catalogue";

export interface PhysicalInventoryItemInput {
  productId: string;
  expectedStockQuantity: number;
  countedQuantity: number;
}

export interface PhysicalInventoryActor {
  id: string;
  name?: string | null;
  email?: string | null;
}

export class PhysicalInventoryError extends Error {
  status: number;
  stale?: boolean;
  constructor(status: number, message: string, options?: { stale?: boolean }) {
    super(message);
    this.status = status;
    this.stale = options?.stale;
  }
}

export interface PhysicalInventoryAdjustment {
  productId: string;
  sku: string;
  name: string;
  before: number;
  after: number;
  delta: number;
}

export async function confirmPhysicalInventory(input: {
  teamId: string;
  sessionKey: string;
  items: PhysicalInventoryItemInput[];
  actor: PhysicalInventoryActor;
  onBeforeUpdateItem?: (productId: string, index: number) => Promise<void>;
}): Promise<{ adjustedCount: number; adjustments: PhysicalInventoryAdjustment[] }> {
  const { teamId, sessionKey, items, actor, onBeforeUpdateItem } = input;

  if (!sessionKey.trim()) {
    throw new PhysicalInventoryError(400, "Identifiant de session d'inventaire requis.");
  }

  if (items.length === 0) {
    throw new PhysicalInventoryError(400, "Aucun produit à ajuster.");
  }

  if (items.length > MAX_INVENTORY_ITEMS) {
    throw new PhysicalInventoryError(
      400,
      `Maximum ${MAX_INVENTORY_ITEMS} produits autorisés par confirmation.`
    );
  }

  const seenIds = new Set<string>();
  for (const item of items) {
    if (!item.productId) {
      throw new PhysicalInventoryError(400, "Identifiant produit invalide.");
    }
    if (seenIds.has(item.productId)) {
      throw new PhysicalInventoryError(400, "Produit en double dans la soumission.");
    }
    seenIds.add(item.productId);

    if (
      !Number.isInteger(item.expectedStockQuantity) ||
      item.expectedStockQuantity < MIN_INT32 ||
      item.expectedStockQuantity > MAX_INVENTORY_QUANTITY ||
      !Number.isInteger(item.countedQuantity) ||
      item.countedQuantity < 0 ||
      item.countedQuantity > MAX_INVENTORY_QUANTITY
    ) {
      throw new PhysicalInventoryError(400, "Quantités d'inventaire invalides.");
    }
  }

  return prisma.$transaction(async (tx) => {
    // Serialize concurrent confirms for the same inventory session key within the team.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${teamId}:${sessionKey}`}))`;

    const existingAudit = await tx.activityLog.findFirst({
      where: {
        teamId,
        action: "inventory.physical_adjusted",
        entityType: "InventorySession",
        entityId: sessionKey,
      },
      select: { id: true },
    });

    if (existingAudit) {
      throw new PhysicalInventoryError(409, "Cette session d'inventaire a déjà été confirmée.");
    }

    const productIds = [...seenIds];
    const products = await tx.product.findMany({
      where: { teamId, id: { in: productIds } },
      select: { id: true, name: true, sku: true, stockQuantity: true },
    });

    if (products.length !== productIds.length) {
      throw new PhysicalInventoryError(404, "Produit introuvable pour cette équipe.");
    }

    const productsById = new Map(products.map((p) => [p.id, p]));
    const adjustments: PhysicalInventoryAdjustment[] = [];

    for (const item of items) {
      const product = productsById.get(item.productId);
      if (!product) {
        throw new PhysicalInventoryError(404, "Produit introuvable pour cette équipe.");
      }

      if (product.stockQuantity !== item.expectedStockQuantity) {
        throw new PhysicalInventoryError(
          409,
          "Le stock disponible a changé depuis le comptage. Veuillez actualiser et vérifier à nouveau.",
          { stale: true }
        );
      }

      const delta = item.countedQuantity - product.stockQuantity;
      if (delta !== 0) {
        adjustments.push({
          productId: product.id,
          sku: product.sku,
          name: product.name,
          before: product.stockQuantity,
          after: item.countedQuantity,
          delta,
        });
      }
    }

    if (adjustments.length === 0) {
      throw new PhysicalInventoryError(400, "Aucun écart à ajuster.");
    }

    for (let index = 0; index < adjustments.length; index++) {
      const adj = adjustments[index];
      if (onBeforeUpdateItem) {
        await onBeforeUpdateItem(adj.productId, index);
      }
      const updated = await tx.product.updateMany({
        where: {
          id: adj.productId,
          teamId,
          stockQuantity: adj.before,
        },
        data: {
          stockQuantity: adj.after,
        },
      });

      if (updated.count === 0) {
        throw new PhysicalInventoryError(
          409,
          "Le stock disponible a changé pendant la confirmation. Veuillez actualiser et réessayer.",
          { stale: true }
        );
      }
    }

    await tx.activityLog.create({
      data: {
        teamId,
        userId: actor.id,
        action: "inventory.physical_adjusted",
        entityType: "InventorySession",
        entityId: sessionKey,
        metadata: {
          confirmedByUserId: actor.id,
          confirmedByName: actor.name ?? null,
          confirmedByEmail: actor.email ?? null,
          confirmedAt: new Date().toISOString(),
          adjustedCount: adjustments.length,
          adjustments: adjustments.map((adj) => ({
            productId: adj.productId,
            sku: adj.sku,
            name: adj.name,
            before: adj.before,
            after: adj.after,
            delta: adj.delta,
          })),
        },
      },
    });

    return {
      adjustedCount: adjustments.length,
      adjustments,
    };
  });
}
