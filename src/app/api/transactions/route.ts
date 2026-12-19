import { requireUserTeam } from "@/lib/api-auth";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    const teamAuth = await requireUserTeam();
    if (teamAuth.response) return teamAuth.response;
    const teamId = teamAuth.teamId;
    const transactions = await prisma.transaction.findMany({
      where: { teamId },
      orderBy: { date: "desc" },
      take: 50,
    });
    return NextResponse.json(transactions);
  } catch {
    return NextResponse.json({ error: "Impossible de charger les transactions." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const teamAuth = await requireUserTeam();
    if (teamAuth.response) return teamAuth.response;
    const teamId = teamAuth.teamId;
    const body = (await req.json()) as {
      amount?: number;
      type?: string;
      category?: string;
      isRecurring?: boolean;
    };

    if (!body.amount || !body.type || !body.category) {
      return NextResponse.json(
        { error: "amount, type et category sont obligatoires." },
        { status: 400 }
      );
    }

    const transaction = await prisma.transaction.create({
      data: {
        amount: body.amount,
        type: body.type,
        category: body.category,
        isRecurring: body.isRecurring ?? false,
        teamId,
      },
    });

    return NextResponse.json(transaction, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Impossible de créer la transaction." }, { status: 500 });
  }
}
