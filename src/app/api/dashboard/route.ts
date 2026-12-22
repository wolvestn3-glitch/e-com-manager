import { NextResponse } from "next/server";
import { forbiddenResponse, requireUserTeam } from "@/lib/api-auth";
import { permissionsHavePermission } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { calculateFinanceMetrics, isDeliveredStatus, isReturnStatus } from "@/lib/finance";
import { DASHBOARD_TIMEZONE, resolveDashboardDateRange } from "@/lib/dashboard-date";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
};

export async function GET(request: Request) {
  try {
    const teamAuth = await requireUserTeam();
    if (teamAuth.response) return teamAuth.response;

    if (!permissionsHavePermission(teamAuth.user.permissions, "dashboard:read")) {
      return forbiddenResponse();
    }

    const teamId = teamAuth.teamId;
    const { searchParams } = new URL(request.url);
    const resolved = resolveDashboardDateRange({
      preset: searchParams.get("preset"),
      startDate: searchParams.get("startDate"),
      endDate: searchParams.get("endDate"),
    });

    if (!resolved.ok) {
      return NextResponse.json(
        { error: resolved.error },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const { range } = resolved;

    const [
      periodFinance,
      productCount,
      expenseBreakdown,
      orderStats,
      productStats,
      paymentStats,
      topProducts,
    ] = await Promise.all([
      calculateFinanceMetrics(teamId, range.startUtc, range.endExclusiveUtc, {
        endExclusive: true,
      }),
      prisma.product.count({ where: { teamId } }),
      prisma.expense.groupBy({
        by: ["category"],
        where: { teamId, isActive: true },
        _sum: { amount: true },
      }),
      prisma.order.groupBy({
        by: ["status"],
        where: { teamId },
        _count: { id: true },
      }),
      prisma.product.findMany({
        where: { teamId, stockQuantity: { lte: 5 } },
        select: { id: true },
      }),
      prisma.instaDeliveryPayment.findMany({
        where: { teamId },
        select: { status: true },
      }),
      prisma.product.findMany({
        where: { teamId },
        orderBy: { salesCount: "desc" },
        take: 5,
        select: {
          id: true,
          name: true,
          salesCount: true,
          revenue: true,
          stockQuantity: true,
          stockEnAttente: true,
        },
      }),
    ]);

    let pendingOrders = 0;
    let shippedOrders = 0;
    let totalCommandesVal = 0;

    for (const stat of orderStats) {
      const count = Number(stat._count.id) || 0;
      totalCommandesVal += count;
      const statusUpper = (stat.status || "").toUpperCase();
      if (!isDeliveredStatus(statusUpper) && !isReturnStatus(statusUpper)) {
        if (statusUpper.includes("PENDING") || statusUpper.includes("ATTENTE")) {
          pendingOrders += count;
        } else if (statusUpper.includes("SHIPPED") || statusUpper.includes("EXPEDIE")) {
          shippedOrders += count;
        }
      }
    }

    const deliveredOrders = periodFinance.deliveredOrdersCount;
    const returnedOrders = periodFinance.returnedOrdersCount;
    const pendingPayments = paymentStats.filter((p) => p.status === "PAYMENT_RECEIVED").length;
    const validatedPayments = paymentStats.filter(
      (p) => p.status === "PAYMENT_RECEIVED_VALIDATED_MANUAL"
    ).length;

    return NextResponse.json(
      {
        period: {
          preset: range.preset,
          startDate: range.startYmd,
          endDate: range.endYmd,
          startUtc: range.startUtc.toISOString(),
          endExclusiveUtc: range.endExclusiveUtc.toISOString(),
          timezone: DASHBOARD_TIMEZONE,
          label: range.label,
        },
        totalCommandes: totalCommandesVal,
        commandesLivrees: deliveredOrders,
        commandesRetour: returnedOrders,
        coutRetour: periodFinance.totalReturnFees,
        commandesRecentes: deliveredOrders,
        kpis: {
          revenue: {
            value: periodFinance.chiffreAffaires,
          },
          orders: {
            value: deliveredOrders,
          },
          totalOrders: {
            value: totalCommandesVal,
            delivered: deliveredOrders,
            returned: returnedOrders,
            pending: pendingOrders,
            shipped: shippedOrders,
          },
          products: {
            value: productCount,
            lowStock: productStats.length,
          },
          logistics: {
            deliveryFees: periodFinance.totalDeliveryFees,
            returnFees: periodFinance.totalReturnFees,
            withholdingTax: periodFinance.totalWithholdingTax,
            total: periodFinance.totalLogisticsAndTax,
          },
          payments: {
            pending: pendingPayments,
            validated: validatedPayments,
          },
          stockValue: {
            value: periodFinance.stockValue,
            totalQuantity: periodFinance.totalStockQuantity,
            lowStock: periodFinance.lowStockCount,
            productsCount: periodFinance.totalProductsCount,
          },
        },
        finance: {
          chiffreAffaires: periodFinance.chiffreAffaires,
          netProfit: periodFinance.netProfit,
          totalDeliveryFees: periodFinance.totalDeliveryFees,
          totalReturnFees: periodFinance.totalReturnFees,
          totalWithholdingTax: periodFinance.totalWithholdingTax,
          totalLogisticsAndTax: periodFinance.totalLogisticsAndTax,
          deliveredOrdersCount: periodFinance.deliveredOrdersCount,
          returnedOrdersCount: periodFinance.returnedOrdersCount,
          totalOrdersCount: periodFinance.totalOrdersCount,
          stockValue: periodFinance.stockValue,
          totalStockQuantity: periodFinance.totalStockQuantity,
          totalProductsCount: periodFinance.totalProductsCount,
          lowStockCount: periodFinance.lowStockCount,
        },
        orderStatuses: orderStats.map((item) => ({
          status: item.status,
          count: item._count.id,
        })),
        returnRate:
          deliveredOrders + returnedOrders > 0
            ? Number(((returnedOrders / (deliveredOrders + returnedOrders)) * 100).toFixed(1))
            : 0,
        expenseBreakdown: expenseBreakdown.map((item) => ({
          category: item.category,
          total: item._sum.amount || 0,
        })),
        topProducts: topProducts.map((product) => ({
          id: product.id,
          name: product.name,
          salesCount: product.salesCount,
          revenue: product.revenue,
          stockQuantity: product.stockQuantity,
          pendingStock: product.stockEnAttente,
        })),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error("[Dashboard] Error:", err);
    return NextResponse.json(
      { error: "Impossible de charger le tableau de bord." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
