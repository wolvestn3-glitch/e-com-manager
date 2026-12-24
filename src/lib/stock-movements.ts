import { prisma } from "@/lib/prisma";

export interface ManifestLineInput {
  productId: string;
  quantity: number;
}

export function aggregateLinesByProduct(
  lines: readonly ManifestLineInput[]
): Array<[string, number]> {
  const totals = new Map<string, number>();
  for (const line of lines) {
    totals.set(line.productId, (totals.get(line.productId) ?? 0) + line.quantity);
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export async function applyDeliveryManifest(input: {
  teamId: string;
  manifestNumber: string;
  manifestDate: Date;
  deliveryCompanyName: string;
  totalPackages: number;
  notes?: string | null;
  lines: ManifestLineInput[];
}): Promise<{ id: string; exportedLines: number }> {
  const { teamId, manifestNumber, manifestDate, deliveryCompanyName, totalPackages, notes, lines } =
    input;
  const aggregated = aggregateLinesByProduct(lines);
  const uniqueProductIds = aggregated.map(([productId]) => productId);

  return prisma.$transaction(async (tx) => {
    const products = await tx.product.findMany({
      where: {
        teamId,
        id: { in: uniqueProductIds },
      },
      select: { id: true },
    });

    if (products.length !== uniqueProductIds.length) {
      throw new Error("PRODUCT_NOT_FOUND");
    }

    const manifest = await tx.deliveryNote.upsert({
      where: {
        teamId_noteNumber: {
          teamId,
          noteNumber: manifestNumber,
        },
      },
      update: {
        manifestDate,
        companyName: deliveryCompanyName,
        totalPackages,
      },
      create: {
        teamId,
        noteNumber: manifestNumber,
        manifestDate,
        companyName: deliveryCompanyName,
        totalPackages,
      },
      select: { id: true },
    });

    const previousLines = await tx.stockMovement.findMany({
      where: { deliveryNoteId: manifest.id, type: "OUT" },
      select: { productId: true, quantity: true },
    });

    for (const [prevProductId, prevQty] of aggregateLinesByProduct(previousLines)) {
      await tx.product.updateMany({
        where: { id: prevProductId, teamId },
        data: { stockQuantity: { increment: prevQty } },
      });
    }

    await tx.stockMovement.deleteMany({
      where: { deliveryNoteId: manifest.id, type: "OUT" },
    });

    for (const [productId, totalQty] of aggregated) {
      const decremented = await tx.product.updateMany({
        where: {
          id: productId,
          teamId,
          stockQuantity: { gte: totalQty },
        },
        data: { stockQuantity: { decrement: totalQty } },
      });

      if (decremented.count === 0) {
        throw new Error("INSUFFICIENT_STOCK");
      }
    }

    for (const line of lines) {
      await tx.stockMovement.create({
        data: {
          type: "OUT",
          status: "COMPLETED",
          quantity: line.quantity,
          productId: line.productId,
          deliveryNoteId: manifest.id,
          source: "DELIVERY_MANIFEST",
          notes: notes?.trim() || null,
        },
      });
    }

    return { id: manifest.id, exportedLines: lines.length };
  });
}

export async function applyLegacyStockMovement(input: {
  teamId: string;
  mode: "IN" | "OUT";
  productId: string;
  quantity: number;
  referenceNumber: string;
  partnerName: string;
}): Promise<{ id: string; stockQuantity: number }> {
  const { teamId, mode, productId, quantity, referenceNumber, partnerName } = input;

  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({
      where: { id: productId, teamId },
      select: { id: true },
    });

    if (!product) {
      throw new Error("PRODUCT_NOT_FOUND");
    }

    if (mode === "OUT") {
      const decremented = await tx.product.updateMany({
        where: {
          id: productId,
          teamId,
          stockQuantity: { gte: quantity },
        },
        data: { stockQuantity: { decrement: quantity } },
      });

      if (decremented.count === 0) {
        throw new Error("INSUFFICIENT_STOCK");
      }

      const note = await tx.deliveryNote.upsert({
        where: { teamId_noteNumber: { teamId, noteNumber: referenceNumber } },
        update: {
          companyName: partnerName,
          totalPackages: quantity,
        },
        create: {
          noteNumber: referenceNumber,
          companyName: partnerName,
          totalPackages: quantity,
          teamId,
        },
        select: { id: true },
      });

      await tx.stockMovement.create({
        data: {
          type: "OUT",
          status: "COMPLETED",
          quantity,
          productId,
          deliveryNoteId: note.id,
          source: "MANUAL",
        },
      });
    } else {
      await tx.product.updateMany({
        where: { id: productId, teamId },
        data: { stockQuantity: { increment: quantity } },
      });

      const invoice = await tx.purchaseInvoice.upsert({
        where: { teamId_invoiceNumber: { teamId, invoiceNumber: referenceNumber } },
        update: { supplierName: partnerName },
        create: {
          invoiceNumber: referenceNumber,
          supplierName: partnerName,
          teamId,
        },
        select: { id: true },
      });

      await tx.stockMovement.create({
        data: {
          type: "IN",
          status: "COMPLETED",
          quantity,
          productId,
          purchaseInvoiceId: invoice.id,
          source: "MANUAL",
        },
      });
    }

    return tx.product.findFirstOrThrow({
      where: { id: productId, teamId },
      select: { id: true, stockQuantity: true },
    });
  });
}
