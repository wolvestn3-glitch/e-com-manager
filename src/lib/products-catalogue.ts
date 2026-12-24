export type StockStatusKey = "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK";
export type StockFilterKey = "ALL" | "LOW_STOCK" | "OUT_OF_STOCK";

export const MIN_INT32 = -2_147_483_648;
export const MAX_INVENTORY_QUANTITY = 2_147_483_647;
export const MAX_INVENTORY_ITEMS = 500;

export interface CatalogueProductLike {
  id: string;
  name: string;
  sku: string;
  stockQuantity: number;
  lowStockThreshold: number;
}

/**
 * Classifies stock status solely from `Product.stockQuantity` and `Product.lowStockThreshold`.
 * 0 => OUT_OF_STOCK ("Rupture"), >0 and < lowStockThreshold => LOW_STOCK ("Stock bas"), else IN_STOCK ("En stock").
 */
export function getStockStatus(
  stockQuantity: number,
  lowStockThreshold: number
): { key: StockStatusKey; label: string } {
  if (stockQuantity <= 0) {
    return { key: "OUT_OF_STOCK", label: "Rupture" };
  }
  if (stockQuantity < lowStockThreshold) {
    return { key: "LOW_STOCK", label: "Stock bas" };
  }
  return { key: "IN_STOCK", label: "En stock" };
}

export function filterCatalogueProducts<T extends CatalogueProductLike>(
  products: readonly T[],
  search: string,
  filter: StockFilterKey
): {
  searched: T[];
  filtered: T[];
  counts: { all: number; lowStock: number; outOfStock: number };
} {
  const q = search.trim().toLowerCase();
  const searched = q
    ? products.filter(
        (p) =>
          p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)
      )
    : [...products];

  let lowStock = 0;
  let outOfStock = 0;
  for (const p of searched) {
    const st = getStockStatus(p.stockQuantity, p.lowStockThreshold).key;
    if (st === "OUT_OF_STOCK") outOfStock += 1;
    else if (st === "LOW_STOCK") lowStock += 1;
  }

  const filtered =
    filter === "ALL"
      ? searched
      : searched.filter(
          (p) => getStockStatus(p.stockQuantity, p.lowStockThreshold).key === filter
        );

  return {
    searched,
    filtered,
    counts: {
      all: searched.length,
      lowStock,
      outOfStock,
    },
  };
}

/**
 * Parses a physical count string. Blank ("") means not counted (`null`).
 * Explicit "0" parses to 0. Rejects negatives, decimals, non-digits, or out-of-range values.
 */
export function parsePhysicalCountInput(
  raw: string
): { valid: true; value: number | null } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { valid: true, value: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, error: "Entier positif ou nul requis." };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 0 || num > MAX_INVENTORY_QUANTITY) {
    return { valid: false, error: "Valeur hors limites." };
  }
  return { valid: true, value: num };
}

export function formatSignedDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `−${Math.abs(delta)}`;
  return "0";
}
