import assert from "node:assert/strict";
import {
  filterCatalogueProducts,
  formatSignedDelta,
  getStockStatus,
  parsePhysicalCountInput,
} from "../src/lib/products-catalogue";
import { prisma } from "../src/lib/prisma";
import {
  confirmPhysicalInventory,
  PhysicalInventoryError,
} from "../src/lib/physical-inventory";

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

function assertLocalTestDb() {
  const url = process.env.DATABASE_URL ?? "";
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`Refusing to run DB integration test against non-local host: ${host}`);
  }
}

async function main() {
  assertLocalTestDb();

  await test("1. Stock status classification uses stockQuantity vs lowStockThreshold only", () => {
    assert.deepEqual(getStockStatus(0, 5), { key: "OUT_OF_STOCK", label: "Rupture" });
    assert.deepEqual(getStockStatus(4, 5), { key: "LOW_STOCK", label: "Stock bas" });
    assert.deepEqual(getStockStatus(5, 5), { key: "IN_STOCK", label: "En stock" });
    assert.deepEqual(getStockStatus(10, 5), { key: "IN_STOCK", label: "En stock" });
  });

  await test("2. Search (case-insensitive name/SKU) + single-choice filter counts", () => {
    const sample = [
      { id: "1", name: "Veste Denim", sku: "VST-01", stockQuantity: 8, lowStockThreshold: 5 },
      { id: "2", name: "Chemise Lin", sku: "CHM-02", stockQuantity: 3, lowStockThreshold: 5 },
      { id: "3", name: "Sac Minimal", sku: "SAC-03", stockQuantity: 0, lowStockThreshold: 5 },
    ];
    const all = filterCatalogueProducts(sample, "", "ALL");
    assert.deepEqual(all.counts, { all: 3, lowStock: 1, outOfStock: 1 });
    assert.equal(all.filtered.length, 3);

    const bySku = filterCatalogueProducts(sample, "chm-02", "LOW_STOCK");
    assert.deepEqual(bySku.counts, { all: 1, lowStock: 1, outOfStock: 0 });
    assert.equal(bySku.filtered[0].id, "2");

    const byNameOut = filterCatalogueProducts(sample, "sac", "OUT_OF_STOCK");
    assert.equal(byNameOut.filtered.length, 1);
    assert.equal(byNameOut.filtered[0].id, "3");
  });

  await test("3. Physical count input parser: blank vs 0 vs invalid", () => {
    assert.deepEqual(parsePhysicalCountInput(""), { valid: true, value: null });
    assert.deepEqual(parsePhysicalCountInput("   "), { valid: true, value: null });
    assert.deepEqual(parsePhysicalCountInput("0"), { valid: true, value: 0 });
    assert.deepEqual(parsePhysicalCountInput("12"), { valid: true, value: 12 });
    assert.equal(parsePhysicalCountInput("-1").valid, false);
    assert.equal(parsePhysicalCountInput("2.5").valid, false);
    assert.equal(parsePhysicalCountInput("abc").valid, false);
    assert.equal(parsePhysicalCountInput("999999999999").valid, false);
    assert.equal(formatSignedDelta(2), "+2");
    assert.equal(formatSignedDelta(-1), "−1");
    assert.equal(formatSignedDelta(0), "0");
  });

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const [userA, userB] = await Promise.all([
    prisma.user.create({
      data: { email: `inv_a_${suffix}@example.com`, name: "Inventaire A", password: "h", role: "admin", status: "APPROVED" },
    }),
    prisma.user.create({
      data: { email: `inv_b_${suffix}@example.com`, name: "Inventaire B", password: "h", role: "admin", status: "APPROVED" },
    }),
  ]);
  const [teamA, teamB] = await Promise.all([
    prisma.team.create({ data: { name: `Inv Team A ${suffix}`, slug: `inv-ta-${suffix}`, ownerId: userA.id } }),
    prisma.team.create({ data: { name: `Inv Team B ${suffix}`, slug: `inv-tb-${suffix}`, ownerId: userB.id } }),
  ]);

  const [p1, p2, p3, pB] = await Promise.all([
    prisma.product.create({
      data: { name: "Veste 8/2", sku: `INV-1-${suffix}`, stockQuantity: 8, stockEnAttente: 2, lowStockThreshold: 5, margin: 10, teamId: teamA.id },
    }),
    prisma.product.create({
      data: { name: "Chemise 3/0", sku: `INV-2-${suffix}`, stockQuantity: 3, stockEnAttente: 0, lowStockThreshold: 5, margin: 10, teamId: teamA.id },
    }),
    prisma.product.create({
      data: { name: "Sac 0/1", sku: `INV-3-${suffix}`, stockQuantity: 0, stockEnAttente: 1, lowStockThreshold: 5, margin: 10, teamId: teamA.id },
    }),
    prisma.product.create({
      data: { name: "Autre Team", sku: `INV-B-${suffix}`, stockQuantity: 10, stockEnAttente: 0, lowStockThreshold: 5, margin: 10, teamId: teamB.id },
    }),
  ]);

  await test("4. Confirm physical inventory: 8/2 -> 7/2, stockEnAttente untouched, audit logged, no fake movements", async () => {
    const res = await confirmPhysicalInventory({
      teamId: teamA.id,
      sessionKey: `sess-1-${suffix}`,
      items: [
        { productId: p1.id, expectedStockQuantity: 8, countedQuantity: 7 },
        { productId: p2.id, expectedStockQuantity: 3, countedQuantity: 3 },
      ],
      actor: { id: userA.id, name: userA.name, email: userA.email },
    });
    assert.equal(res.adjustedCount, 1);
    assert.equal(res.adjustments[0].before, 8);
    assert.equal(res.adjustments[0].after, 7);
    assert.equal(res.adjustments[0].delta, -1);

    const [fresh1, fresh2, moves, invoices, notes, audit] = await Promise.all([
      prisma.product.findUniqueOrThrow({ where: { id: p1.id } }),
      prisma.product.findUniqueOrThrow({ where: { id: p2.id } }),
      prisma.stockMovement.count({ where: { productId: { in: [p1.id, p2.id] } } }),
      prisma.purchaseInvoice.count({ where: { teamId: teamA.id } }),
      prisma.deliveryNote.count({ where: { teamId: teamA.id } }),
      prisma.activityLog.findFirstOrThrow({
        where: { teamId: teamA.id, action: "inventory.physical_adjusted", entityId: `sess-1-${suffix}` },
      }),
    ]);

    assert.equal(fresh1.stockQuantity, 7);
    assert.equal(fresh1.stockEnAttente, 2);
    assert.equal(fresh2.stockQuantity, 3);
    assert.equal(moves, 0);
    assert.equal(invoices, 0);
    assert.equal(notes, 0);
    assert.equal(audit.userId, userA.id);
  });

  await test("5. Duplicate sessionKey, matching-only, stale expected stock (atomic rollback), and wrong-team rejected", async () => {
    // Duplicate sessionKey
    await assert.rejects(
      () =>
        confirmPhysicalInventory({
          teamId: teamA.id,
          sessionKey: `sess-1-${suffix}`,
          items: [{ productId: p1.id, expectedStockQuantity: 7, countedQuantity: 6 }],
          actor: { id: userA.id },
        }),
      (e: unknown) => e instanceof PhysicalInventoryError && e.status === 409
    );

    // Matching-only
    await assert.rejects(
      () =>
        confirmPhysicalInventory({
          teamId: teamA.id,
          sessionKey: `sess-match-${suffix}`,
          items: [{ productId: p1.id, expectedStockQuantity: 7, countedQuantity: 7 }],
          actor: { id: userA.id },
        }),
      (e: unknown) => e instanceof PhysicalInventoryError && e.status === 400
    );

    // Stale expected stock on second item rolls back first item
    await assert.rejects(
      () =>
        confirmPhysicalInventory({
          teamId: teamA.id,
          sessionKey: `sess-stale-${suffix}`,
          items: [
            { productId: p1.id, expectedStockQuantity: 7, countedQuantity: 9 },
            { productId: p2.id, expectedStockQuantity: 999, countedQuantity: 5 },
          ],
          actor: { id: userA.id },
        }),
      (e: unknown) => e instanceof PhysicalInventoryError && e.status === 409 && e.stale === true
    );
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p1.id } })).stockQuantity, 7);

    // Wrong-team product
    await assert.rejects(
      () =>
        confirmPhysicalInventory({
          teamId: teamA.id,
          sessionKey: `sess-team-${suffix}`,
          items: [{ productId: pB.id, expectedStockQuantity: 10, countedQuantity: 5 }],
          actor: { id: userA.id },
        }),
      (e: unknown) => e instanceof PhysicalInventoryError && e.status === 404
    );
  });

  await test("6. Concurrent duplicate confirms apply only once; explicit 0 and positive adjustment work", async () => {
    const conc = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        confirmPhysicalInventory({
          teamId: teamA.id,
          sessionKey: `sess-conc-${suffix}`,
          items: [
            { productId: p2.id, expectedStockQuantity: 3, countedQuantity: 0 },
            { productId: p3.id, expectedStockQuantity: 0, countedQuantity: 4 },
          ],
          actor: { id: userA.id },
        })
      )
    );
    assert.equal(conc.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p2.id } })).stockQuantity, 0);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p3.id } })).stockQuantity, 4);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: p3.id } })).stockEnAttente, 1);
  });

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
