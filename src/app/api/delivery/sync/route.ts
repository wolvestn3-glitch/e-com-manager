import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, requirePermission, unauthorizedResponse } from "@/lib/api-auth";
import { syncDeliveryCompanies, getSyncStatus } from "@/lib/sync-delivery";

// POST /api/delivery/sync — déclenche la sync de tous les providers actifs
export async function POST(req: NextRequest) {
  try {
    const auth = await requirePermission("orders:write");
    if (auth.response) return auth.response;
    if (!auth.user.teamId) return unauthorizedResponse();
    const teamId = auth.user.teamId;
    const body = await req.json().catch(() => ({}));
    const { provider } = body; // optional: "COLISSIMO" | "INSTADELIVERY"

    const status = getSyncStatus(teamId);
    if (status.isSyncing) {
      return NextResponse.json({ success: false, message: "Synchronisation déjà en cours." }, { status: 429 });
    }

    const result = await syncDeliveryCompanies(teamId);
    if (!result.success) {
      return NextResponse.json({ success: false, message: result.message, result }, { status: 429 });
    }

    return NextResponse.json({
      success: true,
      message: result.message,
      result,
    });
  } catch (err) {
    console.error("[POST /api/delivery/sync]", err);
    return NextResponse.json({ success: false, message: err instanceof Error ? err.message : "Erreur serveur" }, { status: 500 });
  }
}

// GET /api/delivery/sync — retourne le statut de la sync
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user?.teamId) return unauthorizedResponse();
    const teamId = user.teamId;
    const status = getSyncStatus(teamId);

    // Last 10 logs
    const logs = await (async () => {
      try {
        const { prisma } = await import("@/lib/prisma");
        return await prisma.deliverySyncLog.findMany({
          where: { teamId },
          orderBy: { startedAt: "desc" },
          take: 10,
        });
      } catch { return []; }
    })();

    return NextResponse.json({ ...status, logs });
  } catch (err) {
    return NextResponse.json({ error: "Erreur" }, { status: 500 });
  }
}
