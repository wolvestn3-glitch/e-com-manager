import { requireUserTeam } from "@/lib/api-auth";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    const teamAuth = await requireUserTeam();
    if (teamAuth.response) return teamAuth.response;
    const teamId = teamAuth.teamId;
    const payments = await prisma.$queryRaw`
      SELECT id, "externalPaymentId", "deliveryCompany", "orderRef", amount, "paidAt", status 
      FROM "DeliveryPayment" 
      WHERE "teamId" = ${teamId}
      ORDER BY "paidAt" DESC 
      LIMIT 200
    `;

    return NextResponse.json(payments);
  } catch {
    return NextResponse.json(
      { error: "Impossible de charger les paiements livraison." },
      { status: 500 }
    );
  }
}