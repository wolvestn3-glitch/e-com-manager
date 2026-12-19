import { NextResponse } from "next/server";
import { requireUserTeam } from "@/lib/api-auth";
import { calculateFinanceMetrics } from "@/lib/finance";

export async function GET(request: Request) {
  try {
    const teamAuth = await requireUserTeam();
    if (teamAuth.response) return teamAuth.response;
    const teamId = teamAuth.teamId;
    const { searchParams } = new URL(request.url);

    const startDateParam = searchParams.get("startDate");
    const endDateParam = searchParams.get("endDate");
    const startDate = startDateParam ? new Date(startDateParam) : undefined;
    const endDate = endDateParam ? new Date(endDateParam) : undefined;

    const metrics = await calculateFinanceMetrics(teamId, startDate, endDate);

    return NextResponse.json({
      success: true,
      data: metrics
    });

  } catch (error) {
    console.error("[Finance API Error]", error);
    return NextResponse.json(
      { 
        success: false, 
        message: "Erreur chargement finance", 
        error: error instanceof Error ? error.message : String(error) 
      }, 
      { status: 500 }
    );
  }
}
