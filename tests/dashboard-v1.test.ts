import assert from "node:assert/strict";
import {
  resolveDashboardDateRange,
  MAX_CUSTOM_RANGE_DAYS,
} from "../src/lib/dashboard-date";
import {
  createDashboardFetchController,
  type DashboardFetcher,
  type DashboardFetchState,
} from "../src/lib/dashboard-fetch";
import { calculateFinanceFromData, type RawOrder } from "../src/lib/finance";

function test(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`ok - ${name}`);
    })
    .catch((err) => {
      console.error(`not ok - ${name}`);
      throw err;
    });
}

const FIXED_NOW = new Date("2026-12-21T20:15:00.000Z"); // 21:15:00 in Africa/Tunis

test("today preset uses Africa/Tunis [00:00+01:00, next 00:00+01:00)", () => {
  const res = resolveDashboardDateRange({ preset: "today" }, FIXED_NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.range.startYmd, "2026-12-21");
  assert.equal(res.range.endYmd, "2026-12-21");
  assert.equal(res.range.startUtc.toISOString(), "2026-12-20T23:00:00.000Z");
  assert.equal(res.range.endExclusiveUtc.toISOString(), "2026-12-21T23:00:00.000Z");
});

test("7d preset includes today and previous 6 days", () => {
  const res = resolveDashboardDateRange({ preset: "7d" }, FIXED_NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.range.startYmd, "2026-12-15");
  assert.equal(res.range.endYmd, "2026-12-21");
  assert.equal(res.range.startUtc.toISOString(), "2026-12-14T23:00:00.000Z");
  assert.equal(res.range.endExclusiveUtc.toISOString(), "2026-12-21T23:00:00.000Z");
});

test("default / month preset uses full Africa/Tunis calendar month", () => {
  const res = resolveDashboardDateRange({}, FIXED_NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.range.preset, "month");
  assert.equal(res.range.startYmd, "2026-12-01");
  assert.equal(res.range.endYmd, "2026-12-31");
  assert.equal(res.range.startUtc.toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(res.range.endExclusiveUtc.toISOString(), "2026-12-31T23:00:00.000Z");
});

test("custom preset supports single day and max 366 days", () => {
  const single = resolveDashboardDateRange(
    { preset: "custom", startDate: "2026-12-10", endDate: "2026-12-10" },
    FIXED_NOW
  );
  assert.equal(single.ok, true);
  if (single.ok) {
    assert.equal(single.range.startUtc.toISOString(), "2026-12-09T23:00:00.000Z");
    assert.equal(single.range.endExclusiveUtc.toISOString(), "2026-12-10T23:00:00.000Z");
  }

  const leapYear = resolveDashboardDateRange(
    { preset: "custom", startDate: "2024-01-01", endDate: "2024-12-31" },
    FIXED_NOW
  );
  assert.equal(leapYear.ok, true);
});

test("invalid presets, malformed dates, reversed ranges, and >366 days are rejected", () => {
  assert.equal(resolveDashboardDateRange({ preset: "quarter" }, FIXED_NOW).ok, false);
  assert.equal(
    resolveDashboardDateRange({ preset: "custom", startDate: "2026-02-30", endDate: "2026-03-01" }, FIXED_NOW).ok,
    false
  );
  assert.equal(
    resolveDashboardDateRange({ preset: "custom", startDate: "2026-12-12", endDate: "2026-12-10" }, FIXED_NOW).ok,
    false
  );
  assert.equal(
    resolveDashboardDateRange({ preset: "custom", startDate: "2025-01-01", endDate: "2026-01-03" }, FIXED_NOW).ok,
    false
  );
  assert.equal(MAX_CUSTOM_RANGE_DAYS, 366);
});

test("finance parity helper preserves precedence & calculates CA, fees, WHT", () => {
  const orders: RawOrder[] = [
    {
      id: "o1",
      status: "DELIVERED",
      revenue: 100,
      cost: 40,
      shippingProvider: "COLISSIMO",
      operationDate: "2026-12-12T10:00:00.000Z",
      deliveredAt: "2026-12-12T10:00:00.000Z",
      date: "2026-12-10T10:00:00.000Z",
    },
    {
      id: "o2",
      status: "RETURNED",
      revenue: 80,
      cost: 30,
      shippingProvider: "COLISSIMO",
      operationDate: "2026-12-12T15:00:00.000Z",
      returnedAt: "2026-12-12T15:00:00.000Z",
      date: "2026-12-05T10:00:00.000Z",
    },
  ];

  const metrics = calculateFinanceFromData({
    orders,
    expenses: [],
    transactions: [],
    settingsList: [{ provider: "COLISSIMO", deliveryCost: 8, returnCost: 3, withholdingTaxPercent: 1.5 }],
  });

  assert.equal(metrics.chiffreAffaires, 100);
  assert.equal(metrics.deliveredOrdersCount, 1);
  assert.equal(metrics.returnedOrdersCount, 1);
  assert.equal(metrics.totalDeliveryFees, 8);
  assert.equal(metrics.totalReturnFees, 3);
  assert.equal(metrics.totalWithholdingTax, 1.5);
  assert.equal(metrics.totalLogisticsAndTax, 12.5);
});

test("Fix 2 regression: end date 9999-12-31 (5-digit next-day ISO year) is rejected cleanly, never throws", () => {
  const resMaxEnd = resolveDashboardDateRange(
    { preset: "custom", startDate: "9999-12-30", endDate: "9999-12-31" },
    FIXED_NOW
  );
  assert.equal(resMaxEnd.ok, false);

  const resSingleMax = resolveDashboardDateRange(
    { preset: "custom", startDate: "9999-12-31", endDate: "9999-12-31" },
    FIXED_NOW
  );
  assert.equal(resSingleMax.ok, false);

  const resSafeMax = resolveDashboardDateRange(
    { preset: "custom", startDate: "9999-12-29", endDate: "9999-12-30" },
    FIXED_NOW
  );
  assert.equal(resSafeMax.ok, true);
});

async function runAsyncTests() {
  await test("Fix 1a: rapid preset switches with inverted response timing keep latest preset and data", async () => {
    const pending: Array<{
      url: string;
      aborted: boolean;
      resolve: (val: { ok: boolean; json: () => Promise<unknown> }) => void;
    }> = [];

    const fetcher: DashboardFetcher = (url, init) =>
      new Promise((resolve) => {
        const entry = { url, aborted: false, resolve };
        init.signal.addEventListener("abort", () => {
          entry.aborted = true;
        });
        pending.push(entry);
      });

    let latestState: DashboardFetchState<{ label: string }> | null = null;
    const ctrl = createDashboardFetchController<{ label: string }>({
      initialStart: "2026-12-21",
      initialEnd: "2026-12-21",
      fetcher,
      onStateChange: (s) => {
        latestState = s;
      },
    });

    const p1 = ctrl.selectPreset("7d");
    const p2 = ctrl.selectPreset("today");

    assert.equal(pending.length, 2);
    assert.equal(pending[0].aborted, true);
    assert.equal(pending[1].aborted, false);

    // Inverted resolution: latest ("today") resolves first, stale ("7d") resolves second
    pending[1].resolve({
      ok: true,
      json: async () => ({ label: "Aujourd’hui" }),
    });
    await p2;

    pending[0].resolve({
      ok: true,
      json: async () => ({ label: "7 derniers jours" }),
    });
    await p1;

    assert.equal(latestState?.selectedPreset, "today");
    assert.equal(latestState?.data?.label, "Aujourd’hui");
    assert.equal(latestState?.loading, false);
    assert.equal(latestState?.error, "");
  });

  await test("Fix 1b: editing draft custom inputs triggers no fetch, Apply triggers exactly one", async () => {
    const fetchedUrls: string[] = [];
    const fetcher: DashboardFetcher = async (url) => {
      fetchedUrls.push(url);
      return {
        ok: true,
        json: async () => ({ url }),
      };
    };

    const ctrl = createDashboardFetchController<{ url: string }>({
      initialStart: "2026-12-01",
      initialEnd: "2026-12-21",
      fetcher,
      onStateChange: () => {},
    });

    // Editing draft inputs must trigger 0 fetches
    ctrl.setDraftStart("2026-12-10");
    ctrl.setDraftEnd("2026-12-12");
    assert.equal(fetchedUrls.length, 0);

    // Applying triggers exactly 1 fetch with the draft range
    await ctrl.applyCustom();
    assert.equal(fetchedUrls.length, 1);
    assert.equal(
      fetchedUrls[0],
      "/api/dashboard?preset=custom&startDate=2026-12-10&endDate=2026-12-12"
    );
  });

  await test("netProfit same-range parity, returns, and recurring/null-date expense behavior match Finance engine", () => {
    const orders: RawOrder[] = [
      {
        id: "np-deliv",
        status: "DELIVERED",
        revenue: 150,
        cost: 50,
        shippingProvider: "COLISSIMO",
        operationDate: "2026-12-12T10:00:00.000Z",
      },
      {
        id: "np-ret",
        status: "RETURNED",
        revenue: 90,
        cost: 30,
        shippingProvider: "COLISSIMO",
        operationDate: "2026-12-12T15:00:00.000Z",
      },
    ];
    const settingsList = [
      { provider: "COLISSIMO", deliveryCost: 8, returnCost: 3, withholdingTaxPercent: 1.5 },
    ];

    // Recurring active expense in range (20 DT) + Meta Ads (10 DT) + inactive/null-date excluded
    const inRangeExpenses = [
      {
        id: "exp-rec",
        amount: 20,
        category: "OPERATING",
        frequency: "MONTHLY",
        isActive: true,
        startDate: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "exp-ads",
        amount: 10,
        source: "META_ADS",
        isActive: true,
        startDate: "2026-12-05T00:00:00.000Z",
      },
      {
        id: "exp-inactive",
        amount: 99,
        category: "OPERATING",
        isActive: false,
        startDate: "2026-12-05T00:00:00.000Z",
      },
      {
        id: "exp-carrier-dup",
        amount: 50,
        category: "LIVRAISON",
        isActive: true,
        startDate: "2026-12-05T00:00:00.000Z",
      },
    ];

    const financeMetrics = calculateFinanceFromData({
      orders,
      expenses: inRangeExpenses,
      transactions: [],
      settingsList,
    });

    // CA=150, COGS=50, delFee=8, retFee=3, WHT=2.25, general=20, ads=10 => netProfit = 56.75
    assert.equal(financeMetrics.netProfit, 56.75);

    // Return-only negative netProfit check
    const returnOnly = calculateFinanceFromData({
      orders: [orders[1]],
      expenses: [],
      transactions: [],
      settingsList,
    });
    assert.equal(returnOnly.netProfit, -3);
  });

  await test("netProfit two-team isolation: team A netProfit excludes team B orders and expenses", () => {
    const settingsList = [
      { provider: "COLISSIMO", deliveryCost: 8, returnCost: 3, withholdingTaxPercent: 1.5 },
    ];
    const teamA = calculateFinanceFromData({
      orders: [
        { id: "ta-1", status: "DELIVERED", revenue: 100, cost: 25, shippingProvider: "COLISSIMO" },
      ],
      expenses: [{ id: "ea-1", amount: 15, category: "OPERATING", isActive: true }],
      transactions: [],
      settingsList,
    });
    const teamB = calculateFinanceFromData({
      orders: [
        { id: "tb-1", status: "DELIVERED", revenue: 999, cost: 100, shippingProvider: "COLISSIMO" },
      ],
      expenses: [{ id: "eb-1", amount: 500, category: "OPERATING", isActive: true }],
      transactions: [],
      settingsList,
    });

    // Team A: 100 - 25 - 8 - 1.5 - 15 = 50.5 (never affected by Team B)
    assert.equal(teamA.netProfit, 50.5);
    assert.notEqual(teamA.netProfit, teamB.netProfit);
  });

  await test("year preset starts at Jan 1 Africa/Tunis and all preset includes out-of-year record", () => {
    const yearRes = resolveDashboardDateRange({ preset: "year" }, FIXED_NOW);
    assert.equal(yearRes.ok, true);
    if (!yearRes.ok) return;
    assert.equal(yearRes.range.startYmd, "2026-01-01");
    assert.equal(yearRes.range.endYmd, "2026-12-21");
    assert.equal(yearRes.range.startUtc.toISOString(), "2025-12-31T23:00:00.000Z");
    assert.equal(yearRes.range.endExclusiveUtc.toISOString(), "2026-12-21T23:00:00.000Z");

    const allRes = resolveDashboardDateRange({ preset: "all" }, FIXED_NOW);
    assert.equal(allRes.ok, true);
    if (!allRes.ok) return;
    assert.equal(allRes.range.startYmd, "2000-01-01");
    assert.equal(allRes.range.endYmd, "2026-12-21");
    assert.equal(allRes.range.startUtc.toISOString(), "1999-12-31T23:00:00.000Z");
    assert.equal(allRes.range.endExclusiveUtc.toISOString(), "2026-12-21T23:00:00.000Z");

    const oldOrderTs = new Date("2021-06-15T12:00:00.000Z").getTime();
    assert.equal(
      oldOrderTs >= yearRes.range.startUtc.getTime() &&
        oldOrderTs < yearRes.range.endExclusiveUtc.getTime(),
      false
    );
    assert.equal(
      oldOrderTs >= allRes.range.startUtc.getTime() &&
        oldOrderTs < allRes.range.endExclusiveUtc.getTime(),
      true
    );
  });

  await test("Fix 1 with new presets: rapid switch year -> all with inverted responses keeps all", async () => {
    const pending: Array<{
      url: string;
      aborted: boolean;
      resolve: (val: { ok: boolean; json: () => Promise<unknown> }) => void;
    }> = [];

    const fetcher: DashboardFetcher = (url, init) =>
      new Promise((resolve) => {
        const entry = { url, aborted: false, resolve };
        init.signal.addEventListener("abort", () => {
          entry.aborted = true;
        });
        pending.push(entry);
      });

    let latestState: DashboardFetchState<{ label: string }> | null = null;
    const ctrl = createDashboardFetchController<{ label: string }>({
      initialStart: "2026-12-21",
      initialEnd: "2026-12-21",
      fetcher,
      onStateChange: (s) => {
        latestState = s;
      },
    });

    const pYear = ctrl.selectPreset("year");
    const pAll = ctrl.selectPreset("all");

    assert.equal(pending.length, 2);
    assert.equal(pending[0].aborted, true);
    assert.equal(pending[1].url, "/api/dashboard?preset=all");

    pending[1].resolve({ ok: true, json: async () => ({ label: "Toutes les périodes" }) });
    await pAll;

    pending[0].resolve({ ok: true, json: async () => ({ label: "Cette année" }) });
    await pYear;

    assert.equal(latestState?.selectedPreset, "all");
    assert.equal(latestState?.data?.label, "Toutes les périodes");
    assert.equal(latestState?.loading, false);
  });
}

void runAsyncTests();
