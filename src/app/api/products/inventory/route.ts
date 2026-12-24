import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api-auth";
import {
  MAX_INVENTORY_ITEMS,
  MAX_INVENTORY_QUANTITY,
  MIN_INT32,
} from "@/lib/products-catalogue";
import {
  confirmPhysicalInventory,
  PhysicalInventoryError,
} from "@/lib/physical-inventory";

const inventorySchema = z.object({
  sessionKey: z.string().trim().min(1).max(120),
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        expectedStockQuantity: z.number().int().min(MIN_INT32).max(MAX_INVENTORY_QUANTITY),
        countedQuantity: z.number().int().min(0).max(MAX_INVENTORY_QUANTITY),
      })
    )
    .min(1)
    .max(MAX_INVENTORY_ITEMS),
});

export async function POST(req: Request) {
  const { user, response } = await requirePermission("products:write");
  if (response) return response;

  const teamId = user?.teamId;
  if (!teamId) {
    return NextResponse.json({ error: "Organisation introuvable." }, { status: 400 });
  }

  const parsed = inventorySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Données d'inventaire invalides." },
      { status: 400 }
    );
  }

  try {
    const result = await confirmPhysicalInventory({
      teamId,
      sessionKey: parsed.data.sessionKey,
      items: parsed.data.items,
      actor: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });

    return NextResponse.json({ success: true, ...result }, { status: 200 });
  } catch (error) {
    if (error instanceof PhysicalInventoryError) {
      return NextResponse.json(
        { error: error.message, stale: Boolean(error.stale) },
        { status: error.status }
      );
    }
    console.error("[products inventory POST] Error:", error);
    return NextResponse.json(
      { error: "Impossible de confirmer l'inventaire physique." },
      { status: 500 }
    );
  }
}
