"use client";

import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { useSearchParams } from "next/navigation";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FileText,
  History,
  Minus,
  Package,
  Plus,
  Search,
  Truck,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  filterCatalogueProducts,
  formatSignedDelta,
  getStockStatus,
  MAX_INVENTORY_ITEMS,
  parsePhysicalCountInput,
  type StockFilterKey,
} from "@/lib/products-catalogue";

type Product = {
  id: string;
  name: string;
  sku: string;
  stockQuantity: number;
  stockEnAttente: number;
  lowStockThreshold: number;
  supplierName: string | null;
  supplier: { id: string; name: string } | null;
  revenue?: number;
  margin?: number;
  salesCount?: number;
  demoInDelivery?: number;
};

type Supplier = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  createdAt: string;
  _count?: {
    products: number;
    purchaseInvoices: number;
  };
};

type Movement = {
  id: string;
  type: "IN" | "OUT";
  quantity: number;
  unitCost: number | null;
  notes: string | null;
  createdAt: string;
  product: { name: string; sku: string };
  purchaseInvoice: {
    invoiceNumber: string;
    invoiceDate: string;
    supplierName: string;
    supplier: { id: string; name: string } | null;
  } | null;
  deliveryNote: {
    noteNumber: string;
    manifestDate: string;
    companyName: string;
    totalPackages: number;
  } | null;
};

type StockLine = {
  productId: string;
  quantity: number;
  unitCost?: number;
};

const today = () => new Date().toISOString().slice(0, 10);
const emptyLine = (): StockLine => ({ productId: "", quantity: 1, unitCost: 0 });

const DEMO_PRODUCTS: Product[] = [
  {
    id: "demo-prod-1",
    name: "Veste Denim Atelier",
    sku: "DEMO-VST-001",
    stockQuantity: 8,
    stockEnAttente: 0,
    lowStockThreshold: 5,
    supplierName: "Atelier Nord",
    supplier: { id: "demo-sup-1", name: "Atelier Nord" },
    demoInDelivery: 2,
  },
  {
    id: "demo-prod-2",
    name: "Chemise Lin Blanc",
    sku: "DEMO-CHM-002",
    stockQuantity: 3,
    stockEnAttente: 0,
    lowStockThreshold: 5,
    supplierName: "Textile Sfax",
    supplier: { id: "demo-sup-2", name: "Textile Sfax" },
    demoInDelivery: 0,
  },
  {
    id: "demo-prod-3",
    name: "Sac Toile Minimal",
    sku: "DEMO-SAC-003",
    stockQuantity: 0,
    stockEnAttente: 0,
    lowStockThreshold: 5,
    supplierName: "Atelier Nord",
    supplier: { id: "demo-sup-1", name: "Atelier Nord" },
    demoInDelivery: 1,
  },
];

const BADGE_CLASS: Record<"IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK", string> = {
  IN_STOCK: "border-emerald-200 bg-emerald-50 text-emerald-700",
  LOW_STOCK: "border-amber-200 bg-amber-50 text-amber-800",
  OUT_OF_STOCK: "border-rose-200 bg-rose-50 text-rose-700",
};

function makeSessionKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `inv_${crypto.randomUUID()}`;
  }
  return `inv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export default function ProductsPage({ allowDemo = false }: { allowDemo?: boolean }) {
  const searchParams = useSearchParams();
  const isDemo = allowDemo && searchParams.get("demo") === "1";

  const [products, setProducts] = useState<Product[]>([]);
  const [demoProducts, setDemoProducts] = useState<Product[]>(DEMO_PRODUCTS);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const [success, setSuccess] = useState("");
  const [saving, setSaving] = useState(false);

  const [activeTab, setActiveTab] = useState<"catalogue" | "suppliers" | "movements">("catalogue");
  const [search, setSearch] = useState("");
  const [stockFilter, setStockFilter] = useState<StockFilterKey>("ALL");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Header menus / modals
  const [movementMenuOpen, setMovementMenuOpen] = useState(false);
  const movementMenuRef = useRef<HTMLDivElement | null>(null);
  const [showNewProductModal, setShowNewProductModal] = useState(false);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [showManifestModal, setShowManifestModal] = useState(false);

  // Physical inventory state
  const [inventoryStep, setInventoryStep] = useState<"idle" | "count" | "confirm">("idle");
  const [inventorySessionKey, setInventorySessionKey] = useState("");
  const [inventoryCounts, setInventoryCounts] = useState<Record<string, string>>({});
  const [inventorySubmitting, setInventorySubmitting] = useState(false);
  const [staleRefreshPending, setStaleRefreshPending] = useState(false);

  // Existing forms
  const [newSupplier, setNewSupplier] = useState({
    name: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
  });
  const [newProduct, setNewProduct] = useState({
    name: "",
    sku: "",
    supplierId: "",
  });
  const [purchaseForm, setPurchaseForm] = useState({
    invoiceNumber: "",
    invoiceDate: today(),
    supplierId: "",
    notes: "",
    lines: [emptyLine()],
  });
  const [manifestForm, setManifestForm] = useState({
    manifestNumber: "",
    manifestDate: today(),
    deliveryCompanyName: "",
    totalPackages: 1,
    notes: "",
    lines: [emptyLine()],
  });

  const displayedProducts = isDemo ? demoProducts : products;

  const { filtered: filteredProducts, counts: filterCounts } = useMemo(
    () => filterCatalogueProducts(displayedProducts, search, stockFilter),
    [displayedProducts, search, stockFilter]
  );

  const manifestLineTotal = useMemo(
    () => manifestForm.lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0),
    [manifestForm.lines]
  );

  const loadData = useCallback(async (options?: { preserveMessages?: boolean }): Promise<boolean> => {
    if (isDemo) {
      setLoading(false);
      return true;
    }
    setLoading(true);
    if (!options?.preserveMessages) {
      setError("");
    }
    try {
      const [productsRes, movementsRes, suppliersRes] = await Promise.all([
        fetch("/api/products"),
        fetch("/api/stock-movements"),
        fetch("/api/suppliers"),
      ]);

      if (!productsRes.ok || !movementsRes.ok || !suppliersRes.ok) {
        setError("Impossible de charger les données stock.");
        setLoading(false);
        return false;
      }

      const [productsData, movementsData, suppliersData] = await Promise.all([
        productsRes.json(),
        movementsRes.json(),
        suppliersRes.json(),
      ]);

      setProducts(Array.isArray(productsData) ? productsData : []);
      setMovements(Array.isArray(movementsData) ? movementsData : []);
      setSuppliers(Array.isArray(suppliersData) ? suppliersData : []);
      setLoading(false);
      return true;
    } catch {
      setError("Impossible de charger les données stock.");
      setLoading(false);
      return false;
    }
  }, [isDemo]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (movementMenuRef.current && !movementMenuRef.current.contains(e.target as Node)) {
        setMovementMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  function resetMessages() {
    setError("");
    setModalError("");
    setSuccess("");
  }

  function toggleExpanded(id: string) {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  // Physical inventory computed rows
  const inventoryRows = useMemo(() => {
    return displayedProducts.map((product) => {
      const raw = inventoryCounts[product.id] ?? "";
      const parsed = parsePhysicalCountInput(raw);
      const counted = parsed.valid ? parsed.value : null;
      const delta = counted !== null ? counted - product.stockQuantity : null;
      return {
        product,
        raw,
        valid: parsed.valid,
        error: parsed.valid ? null : parsed.error,
        counted,
        delta,
      };
    });
  }, [displayedProducts, inventoryCounts]);

  const inventorySummary = useMemo(() => {
    let countedCount = 0;
    let changedCount = 0;
    let invalidCount = 0;
    for (const row of inventoryRows) {
      if (!row.valid) invalidCount += 1;
      if (row.counted !== null) {
        countedCount += 1;
        if (row.delta !== 0) changedCount += 1;
      }
    }
    return { countedCount, changedCount, invalidCount };
  }, [inventoryRows]);

  const changedInventoryRows = useMemo(
    () => inventoryRows.filter((r) => r.valid && r.counted !== null && r.delta !== 0),
    [inventoryRows]
  );
  const inventoryExceedsLimit = changedInventoryRows.length > MAX_INVENTORY_ITEMS;

  function startPhysicalInventory() {
    resetMessages();
    setStaleRefreshPending(false);
    setInventorySessionKey(makeSessionKey());
    setInventoryCounts({});
    setInventoryStep("count");
    setActiveTab("catalogue");
  }

  function cancelPhysicalInventory() {
    setStaleRefreshPending(false);
    setInventoryStep("idle");
    setInventoryCounts({});
    setInventorySessionKey("");
  }

  async function handleConfirmInventory() {
    resetMessages();
    if (changedInventoryRows.length === 0 || inventoryExceedsLimit) return;

    if (isDemo) {
      const updates = new Map(changedInventoryRows.map((r) => [r.product.id, r.counted!]));
      setDemoProducts((prev) =>
        prev.map((p) =>
          updates.has(p.id) ? { ...p, stockQuantity: updates.get(p.id)! } : p
        )
      );
      setSuccess(
        `Simulation terminée : ${changedInventoryRows.length} produit(s) ajusté(s) en mode démonstration.`
      );
      setInventoryStep("idle");
      setInventoryCounts({});
      return;
    }

    setInventorySubmitting(true);
    try {
      const res = await fetch("/api/products/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionKey: inventorySessionKey,
          items: changedInventoryRows.map((r) => ({
            productId: r.product.id,
            expectedStockQuantity: r.product.stockQuantity,
            countedQuantity: r.counted!,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Impossible de confirmer l'inventaire physique.";
        if (data.stale) {
          setStaleRefreshPending(true);
          const refreshed = await loadData({ preserveMessages: true });
          if (refreshed) {
            setInventorySessionKey(makeSessionKey());
            setStaleRefreshPending(false);
            setInventoryStep("count");
          }
          setError(
            refreshed
              ? `${msg} Les quantités système ont été actualisées : vérifiez vos écarts avant de confirmer.`
              : `${msg} L'actualisation a échoué : veuillez actualiser avant de confirmer à nouveau.`
          );
        } else {
          setError(msg);
        }
        return;
      }

      setStaleRefreshPending(false);
      setSuccess(
        `Inventaire physique confirmé : ${data.adjustedCount} produit(s) ajusté(s).`
      );
      setInventoryStep("idle");
      setInventoryCounts({});
      setInventorySessionKey("");
      await loadData({ preserveMessages: true });
    } catch {
      setError("Erreur réseau lors de la confirmation de l'inventaire.");
    } finally {
      setInventorySubmitting(false);
    }
  }

  async function handleCreateSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    resetMessages();
    if (isDemo) {
      setError("Mode démonstration : les écritures sont désactivées.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/suppliers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newSupplier),
      });

      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setError(payload.error ?? "Création fournisseur échouée.");
        return;
      }

      setNewSupplier({ name: "", phone: "", email: "", address: "", notes: "" });
      setSuccess("Fournisseur ajouté.");
      await loadData({ preserveMessages: true });
    } catch {
      setError("Erreur réseau lors de la création du fournisseur.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    resetMessages();
    if (isDemo) {
      setModalError("Mode démonstration : les écritures sont désactivées.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newProduct),
      });

      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setModalError(payload.error ?? "Création produit échouée.");
        return;
      }

      setNewProduct({ name: "", sku: "", supplierId: "" });
      setShowNewProductModal(false);
      setSuccess("Produit ajouté.");
      await loadData({ preserveMessages: true });
    } catch {
      setModalError("Erreur réseau lors de la création du produit.");
    } finally {
      setSaving(false);
    }
  }

  async function submitStockDocument(payload: unknown, successMessage: string) {
    resetMessages();
    if (isDemo) {
      setModalError("Mode démonstration : les écritures sont désactivées.");
      return false;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/stock-movements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errorPayload = await res.json().catch(() => ({}));
        setModalError(errorPayload.error ?? "Opération stock échouée.");
        return false;
      }

      setSuccess(successMessage);
      await loadData({ preserveMessages: true });
      return true;
    } catch {
      setModalError("Erreur réseau lors de l'enregistrement du document.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handlePurchaseInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await submitStockDocument(
      {
        kind: "PURCHASE_INVOICE",
        ...purchaseForm,
        lines: purchaseForm.lines.filter((line) => line.productId && line.quantity > 0),
      },
      "Facture fournisseur enregistrée et stock augmenté."
    );
    if (ok) {
      setShowInvoiceModal(false);
      setPurchaseForm({
        invoiceNumber: "",
        invoiceDate: today(),
        supplierId: purchaseForm.supplierId,
        notes: "",
        lines: [emptyLine()],
      });
    }
  }

  async function handleDeliveryManifest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await submitStockDocument(
      {
        kind: "DELIVERY_MANIFEST",
        ...manifestForm,
        lines: manifestForm.lines
          .filter((line) => line.productId && line.quantity > 0)
          .map(({ productId, quantity }) => ({ productId, quantity })),
      },
      "Manifeste enregistré et stock diminué."
    );
    if (ok) {
      setShowManifestModal(false);
      setManifestForm({
        manifestNumber: "",
        manifestDate: today(),
        deliveryCompanyName: manifestForm.deliveryCompanyName,
        totalPackages: 1,
        notes: "",
        lines: [emptyLine()],
      });
    }
  }

  const updatePurchaseLine = (index: number, patch: Partial<StockLine>) => {
    setPurchaseForm((prev) => ({
      ...prev,
      lines: prev.lines.map((line, lineIndex) =>
        lineIndex === index ? { ...line, ...patch } : line
      ),
    }));
  };

  const updateManifestLine = (index: number, patch: Partial<StockLine>) => {
    setManifestForm((prev) => ({
      ...prev,
      lines: prev.lines.map((line, lineIndex) =>
        lineIndex === index ? { ...line, ...patch } : line
      ),
    }));
  };

  function renderDeliveryCell(product: Product) {
    if (typeof product.demoInDelivery === "number") {
      return (
        <span className="inline-flex items-center rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-sky-700">
          {product.demoInDelivery}
        </span>
      );
    }
    return <span className="text-xs text-slate-400">Non disponible</span>;
  }

  return (
    <div className="min-h-full rounded-2xl bg-[#F4F7FB] p-3 pb-24 text-slate-900 sm:p-6 lg:pb-6">
      <div className="mx-auto max-w-6xl space-y-5">
        {isDemo && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold tracking-wide text-amber-900">
            DONNÉES FICTIVES — Mode démonstration (aucune écriture réelle en base)
          </div>
        )}

        {/* Header */}
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Produits et stock
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Ce qui est à vendre et ce qui est chez le transporteur.
            </p>
          </div>

          {/* Desktop header actions */}
          <div className="hidden sm:flex sm:items-center sm:gap-2.5">
            <button
              type="button"
              onClick={startPhysicalInventory}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50"
            >
              <ClipboardCheck className="h-4 w-4 text-slate-600" />
              Inventaire physique
            </button>

            <div className="relative" ref={movementMenuRef}>
              <button
                type="button"
                onClick={() => setMovementMenuOpen((v) => !v)}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50"
              >
                <Truck className="h-4 w-4 text-sky-600" />
                Mouvement
                <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
              </button>
              {movementMenuOpen && (
                <div className="absolute right-0 z-30 mt-2 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setMovementMenuOpen(false);
                      resetMessages();
                      setShowInvoiceModal(true);
                    }}
                    className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50"
                  >
                    <ArrowDownToLine className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <div>
                      <div className="font-medium text-slate-900">Facture fournisseur</div>
                      <div className="text-xs text-slate-500">Entrée de stock</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMovementMenuOpen(false);
                      resetMessages();
                      setShowManifestModal(true);
                    }}
                    className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50"
                  >
                    <ArrowUpFromLine className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                    <div>
                      <div className="font-medium text-slate-900">Manifeste</div>
                      <div className="text-xs text-slate-500">Sortie de stock</div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                resetMessages();
                setShowNewProductModal(true);
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#0D5F58]"
            >
              <Plus className="h-4 w-4" />
              Nouveau produit
            </button>
          </div>

          {/* Mobile header actions: Nouveau produit + Mouvement above Inventaire physique */}
          <div className="flex flex-col gap-2 sm:hidden">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  resetMessages();
                  setShowNewProductModal(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-3 py-2 text-xs font-medium text-white shadow-xs"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Nouveau produit</span>
              </button>
              <button
                type="button"
                onClick={() => setMovementMenuOpen((v) => !v)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-xs"
              >
                <Truck className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                <span>Mouvement</span>
                <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
              </button>
            </div>
            {movementMenuOpen && (
              <div className="rounded-xl border border-slate-200 bg-white p-1.5 shadow-md">
                <button
                  type="button"
                  onClick={() => {
                    setMovementMenuOpen(false);
                    resetMessages();
                    setShowInvoiceModal(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs hover:bg-slate-50"
                >
                  <ArrowDownToLine className="h-4 w-4 text-emerald-600" />
                  <span className="font-medium text-slate-900">Facture fournisseur (Entrée de stock)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMovementMenuOpen(false);
                    resetMessages();
                    setShowManifestModal(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs hover:bg-slate-50"
                >
                  <ArrowUpFromLine className="h-4 w-4 text-sky-600" />
                  <span className="font-medium text-slate-900">Manifeste (Sortie de stock)</span>
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={startPhysicalInventory}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-xs"
            >
              <ClipboardCheck className="h-4 w-4 text-slate-600" />
              Inventaire physique
            </button>
          </div>
        </div>

        {/* Feedback alerts */}
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {success}
          </div>
        )}

        {/* Navigation tabs: Catalogue -> Fournisseurs -> Mouvements */}
        <div className="inline-flex w-full flex-wrap gap-1.5 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xs sm:w-auto">
          <button
            type="button"
            onClick={() => setActiveTab("catalogue")}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors sm:flex-initial sm:text-sm",
              activeTab === "catalogue"
                ? "bg-[#0F766E] text-white"
                : "text-slate-600 hover:bg-slate-100"
            )}
          >
            <Package className="h-4 w-4 shrink-0" />
            Catalogue
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("suppliers")}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors sm:flex-initial sm:text-sm",
              activeTab === "suppliers"
                ? "bg-[#0F766E] text-white"
                : "text-slate-600 hover:bg-slate-100"
            )}
          >
            <Building2 className="h-4 w-4 shrink-0" />
            Fournisseurs
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("movements")}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors sm:flex-initial sm:text-sm",
              activeTab === "movements"
                ? "bg-[#0F766E] text-white"
                : "text-slate-600 hover:bg-slate-100"
            )}
          >
            <History className="h-4 w-4 shrink-0" />
            Mouvements
          </button>
        </div>

        {/* Catalogue Tab */}
        {activeTab === "catalogue" && inventoryStep === "idle" && (
          <div className="space-y-4">
            {/* Search & Single-Choice Stock Filter */}
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs lg:flex-row lg:items-center lg:justify-between">
              <div className="relative w-full lg:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Rechercher par nom ou SKU"
                  aria-label="Rechercher par nom ou SKU"
                  className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Filtrer par état du stock">
                {(
                  [
                    { key: "ALL", label: "Tous", count: filterCounts.all },
                    { key: "LOW_STOCK", label: "Stock bas", count: filterCounts.lowStock },
                    { key: "OUT_OF_STOCK", label: "Rupture", count: filterCounts.outOfStock },
                  ] as const
                ).map((opt) => {
                  const active = stockFilter === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setStockFilter(opt.key)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                        active
                          ? "border-[#0F766E] bg-[#0F766E] text-white"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                      )}
                    >
                      <span>{opt.label}</span>
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.5 text-[11px] tabular-nums",
                          active ? "bg-white/20 text-white" : "bg-white text-slate-600"
                        )}
                      >
                        {opt.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs md:block">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-200 bg-slate-50/80 text-left text-xs uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3.5 font-semibold">Produit / SKU</th>
                    <th className="px-4 py-3.5 font-semibold">Fournisseur</th>
                    <th className="px-4 py-3.5 text-right font-semibold">
                      <div>Disponible</div>
                      <div className="text-[10px] font-normal normal-case text-slate-400">À vendre</div>
                    </th>
                    <th className="px-4 py-3.5 text-right font-semibold">
                      <div className="text-sky-700">En livraison</div>
                      <div className="text-[10px] font-normal normal-case text-slate-400">Chez le transporteur</div>
                    </th>
                    <th className="px-4 py-3.5 font-semibold">État du stock</th>
                    <th className="w-10 px-3 py-3.5" aria-label="Détails" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                        Chargement du catalogue...
                      </td>
                    </tr>
                  ) : filteredProducts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                        Aucun produit ne correspond à votre recherche.
                      </td>
                    </tr>
                  ) : (
                    filteredProducts.map((product) => {
                      const status = getStockStatus(product.stockQuantity, product.lowStockThreshold);
                      const supplierLabel = product.supplier?.name || product.supplierName || "Non renseigné";
                      const expanded = Boolean(expandedIds[product.id]);

                      return (
                        <Fragment key={product.id}>
                          <tr className="hover:bg-slate-50/70">
                            <td className="px-4 py-3.5">
                              <div className="font-semibold text-slate-900">{product.name}</div>
                              <div className="font-mono text-xs text-slate-500">{product.sku}</div>
                            </td>
                            <td className="px-4 py-3.5 text-slate-600">{supplierLabel}</td>
                            <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-slate-900">
                              {product.stockQuantity}
                            </td>
                            <td className="px-4 py-3.5 text-right">{renderDeliveryCell(product)}</td>
                            <td className="px-4 py-3.5">
                              <span
                                className={cn(
                                  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                                  BADGE_CLASS[status.key]
                                )}
                              >
                                {status.label}
                              </span>
                            </td>
                            <td className="px-3 py-3.5 text-right">
                              <button
                                type="button"
                                onClick={() => toggleExpanded(product.id)}
                                aria-expanded={expanded}
                                aria-label={`Détails de ${product.name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                              >
                                {expanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            </td>
                          </tr>
                          {expanded && (
                            <tr className="bg-slate-50/60">
                              <td colSpan={6} className="px-4 py-3 text-xs text-slate-600">
                                <div className="flex flex-wrap gap-6">
                                  <span>
                                    <strong className="text-slate-800">Fournisseur :</strong> {supplierLabel}
                                  </span>
                                  <span>
                                    <strong className="text-slate-800">Seuil stock bas :</strong>{" "}
                                    {product.lowStockThreshold}
                                  </span>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="space-y-3 md:hidden">
              {loading ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                  Chargement du catalogue...
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
                  Aucun produit ne correspond à votre recherche.
                </div>
              ) : (
                filteredProducts.map((product) => {
                  const status = getStockStatus(product.stockQuantity, product.lowStockThreshold);
                  const supplierLabel = product.supplier?.name || product.supplierName || "Non renseigné";
                  const expanded = Boolean(expandedIds[product.id]);

                  return (
                    <div
                      key={product.id}
                      className="rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="break-words text-sm font-semibold text-slate-900">
                            {product.name}
                          </div>
                          <div className="break-all font-mono text-[11px] text-slate-500">
                            {product.sku}
                          </div>
                        </div>
                        <span
                          className={cn(
                            "shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            BADGE_CLASS[status.key]
                          )}
                        >
                          {status.label}
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5">
                          <div className="text-[11px] font-medium text-slate-500">Disponible</div>
                          <div className="mt-0.5 text-base font-bold tabular-nums text-slate-900">
                            {product.stockQuantity}
                          </div>
                        </div>
                        <div className="rounded-xl border border-sky-100 bg-sky-50/50 p-2.5">
                          <div className="text-[11px] font-medium text-sky-700">En livraison</div>
                          <div className="mt-0.5">{renderDeliveryCell(product)}</div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleExpanded(product.id)}
                        aria-expanded={expanded}
                        className="mt-2.5 flex w-full items-center justify-between rounded-lg px-1 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        <span>Détails du produit</span>
                        {expanded ? (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        )}
                      </button>

                      {expanded && (
                        <div className="mt-1 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                          <div>
                            <span className="font-medium text-slate-800">Fournisseur :</span>{" "}
                            {supplierLabel}
                          </div>
                          <div>
                            <span className="font-medium text-slate-800">Seuil stock bas :</span>{" "}
                            {product.lowStockThreshold}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Inventaire physique: Step 1 (Comptage) */}
        {activeTab === "catalogue" && inventoryStep === "count" && (
          <div className="space-y-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs sm:p-6">
            <div className="flex flex-col gap-2 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
                  Étape 1 sur 2 · Comptage
                </p>
                <h2 className="mt-0.5 text-lg font-bold text-slate-900">
                  Saisir les quantités comptées
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Laissez vide si non compté. Seul le stock disponible est comparé (hors livraison).
                </p>
              </div>
              <div className="text-xs font-medium text-slate-600">
                {inventorySummary.countedCount} compté(s) · {inventorySummary.changedCount} écart(s)
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="hidden grid-cols-[minmax(0,1.5fr)_120px_130px_100px] gap-3 px-2 text-xs font-semibold uppercase tracking-wider text-slate-500 sm:grid">
                <span>Produit / SKU</span>
                <span className="text-right">Stock système</span>
                <span className="text-right">Compté</span>
                <span className="text-right">Écart</span>
              </div>

              {inventoryRows.map(({ product, raw, valid, error: rowErr, delta }) => (
                <div
                  key={product.id}
                  className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/40 p-3 sm:grid-cols-[minmax(0,1.5fr)_120px_130px_100px] sm:items-center sm:gap-3"
                >
                  <div className="min-w-0">
                    <div className="break-words text-sm font-semibold text-slate-900">
                      {product.name}
                    </div>
                    <div className="font-mono text-xs text-slate-500">{product.sku}</div>
                  </div>

                  <div className="flex items-center justify-between text-sm sm:block sm:text-right">
                    <span className="text-xs text-slate-500 sm:hidden">Stock système (Disponible)</span>
                    <span className="font-semibold tabular-nums text-slate-800">
                      {product.stockQuantity}
                    </span>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-500 sm:hidden">Compté</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`Quantité comptée pour ${product.name}`}
                      value={raw}
                      onChange={(e) =>
                        setInventoryCounts((prev) => ({ ...prev, [product.id]: e.target.value }))
                      }
                      placeholder="Non compté"
                      className={cn(
                        "h-9 w-full rounded-lg border bg-white px-2.5 text-right text-sm tabular-nums text-slate-900 focus:outline-none",
                        !valid
                          ? "border-rose-400 focus:border-rose-500"
                          : "border-slate-300 focus:border-[#0F766E]"
                      )}
                    />
                    {rowErr && <p className="mt-1 text-[11px] text-rose-600">{rowErr}</p>}
                  </div>

                  <div className="flex items-center justify-between text-sm sm:block sm:text-right">
                    <span className="text-xs text-slate-500 sm:hidden">Écart</span>
                    {delta === null ? (
                      <span className="text-slate-400">—</span>
                    ) : (
                      <span
                        className={cn(
                          "font-semibold tabular-nums",
                          delta > 0
                            ? "text-emerald-700"
                            : delta < 0
                            ? "text-rose-700"
                            : "text-slate-500"
                        )}
                      >
                        {formatSignedDelta(delta)}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {inventoryExceedsLimit && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
                Limite dépassée : {changedInventoryRows.length} produits modifiés (maximum {MAX_INVENTORY_ITEMS} par confirmation). Réduisez le nombre d&apos;écarts avant de continuer.
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={cancelPhysicalInventory}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={inventorySummary.invalidCount > 0 || inventoryExceedsLimit}
                onClick={() => setInventoryStep("confirm")}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-medium text-white hover:bg-[#0D5F58] disabled:opacity-50"
              >
                Vérifier les écarts
              </button>
            </div>
          </div>
        )}

        {/* Inventaire physique: Step 2 (Confirmation) */}
        {activeTab === "catalogue" && inventoryStep === "confirm" && (
          <div className="space-y-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs sm:p-6">
            <div className="border-b border-slate-100 pb-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
                Étape 2 sur 2 · Confirmation
              </p>
              <h2 className="mt-0.5 text-lg font-bold text-slate-900">
                Vérifier avant de confirmer
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Seuls les produits présentant un écart seront ajustés. Le stock en livraison reste inchangé.
              </p>
            </div>

            {changedInventoryRows.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600">
                Aucun écart à ajuster (toutes les quantités saisies correspondent au stock disponible ou sont vides).
              </div>
            ) : (
              <div className="space-y-2.5">
                {changedInventoryRows.map(({ product, counted, delta }) => (
                  <div
                    key={product.id}
                    className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">{product.name}</div>
                      <div className="font-mono text-xs text-slate-500">{product.sku}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-sm">
                      <div>
                        <span className="text-xs text-slate-500">Disponible avant : </span>
                        <strong className="tabular-nums text-slate-900">{product.stockQuantity}</strong>
                      </div>
                      <div>
                        <span className="text-xs text-slate-500">Disponible après : </span>
                        <strong className="tabular-nums text-[#0F766E]">{counted}</strong>
                      </div>
                      <div>
                        <span className="text-xs text-slate-500">Écart : </span>
                        <strong
                          className={cn(
                            "tabular-nums",
                            (delta ?? 0) > 0 ? "text-emerald-700" : "text-rose-700"
                          )}
                        >
                          {formatSignedDelta(delta ?? 0)}
                        </strong>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {inventoryExceedsLimit && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
                Limite dépassée : {changedInventoryRows.length} produits modifiés (maximum {MAX_INVENTORY_ITEMS} par confirmation). Revenez au comptage pour scinder votre session.
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                disabled={inventorySubmitting}
                onClick={() => setInventoryStep("count")}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Revenir au comptage
              </button>
              <button
                type="button"
                disabled={
                  inventorySubmitting ||
                  staleRefreshPending ||
                  changedInventoryRows.length === 0 ||
                  inventoryExceedsLimit
                }
                onClick={() => void handleConfirmInventory()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-medium text-white hover:bg-[#0D5F58] disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {inventorySubmitting ? "Confirmation..." : "Confirmer l'ajustement"}
              </button>
            </div>
          </div>
        )}

        {/* Fournisseurs Tab */}
        {activeTab === "suppliers" && (
          <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
            <form
              onSubmit={handleCreateSupplier}
              className="space-y-4 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs"
            >
              <h2 className="text-base font-semibold text-slate-900">Nouveau fournisseur</h2>
              <Field label="Nom fournisseur">
                <Input
                  required
                  value={newSupplier.name}
                  onChange={(e) => setNewSupplier((s) => ({ ...s, name: e.target.value }))}
                  placeholder="Ex: Atelier Tunis"
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Téléphone">
                  <Input
                    value={newSupplier.phone}
                    onChange={(e) => setNewSupplier((s) => ({ ...s, phone: e.target.value }))}
                  />
                </Field>
                <Field label="Email">
                  <Input
                    type="email"
                    value={newSupplier.email}
                    onChange={(e) => setNewSupplier((s) => ({ ...s, email: e.target.value }))}
                  />
                </Field>
              </div>
              <Field label="Adresse">
                <Input
                  value={newSupplier.address}
                  onChange={(e) => setNewSupplier((s) => ({ ...s, address: e.target.value }))}
                />
              </Field>
              <Field label="Notes">
                <Input
                  value={newSupplier.notes}
                  onChange={(e) => setNewSupplier((s) => ({ ...s, notes: e.target.value }))}
                  placeholder="Conditions, délais..."
                />
              </Field>
              <button
                type="submit"
                disabled={saving || isDemo}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0F766E] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#0D5F58] disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                Enregistrer le fournisseur
              </button>
            </form>

            <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
              <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">
                Fournisseurs enregistrés ({suppliers.length})
              </div>
              <div className="divide-y divide-slate-100">
                {suppliers.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-slate-500">
                    Aucun fournisseur enregistré.
                  </p>
                ) : (
                  suppliers.map((supplier) => (
                    <div key={supplier.id} className="px-4 py-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{supplier.name}</span>
                        <span className="text-xs text-slate-500">
                          {supplier._count?.products ?? 0} produit(s) ·{" "}
                          {supplier._count?.purchaseInvoices ?? 0} facture(s)
                        </span>
                      </div>
                      {(supplier.phone || supplier.email || supplier.address) && (
                        <p className="mt-1 text-xs text-slate-500">
                          {[supplier.phone, supplier.email, supplier.address].filter(Boolean).join(" · ")}
                        </p>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Mouvements Tab */}
        {activeTab === "movements" && (
          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xs">
            <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">
              Historique des mouvements de stock ({movements.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Document</th>
                    <th className="px-4 py-3">Partenaire / Société</th>
                    <th className="px-4 py-3">Produit</th>
                    <th className="px-4 py-3 text-right">Quantité</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {movements.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Aucun mouvement enregistré.
                      </td>
                    </tr>
                  ) : (
                    movements.map((movement) => {
                      const isEntry = movement.type === "IN";
                      const documentRef =
                        movement.purchaseInvoice?.invoiceNumber ??
                        movement.deliveryNote?.noteNumber ??
                        "—";
                      const partner =
                        movement.purchaseInvoice?.supplier?.name ??
                        movement.purchaseInvoice?.supplierName ??
                        movement.deliveryNote?.companyName ??
                        "—";
                      return (
                        <tr key={movement.id}>
                          <td className="px-4 py-3 text-xs text-slate-500">
                            {new Date(movement.createdAt).toLocaleDateString("fr-FR")}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
                                isEntry
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-sky-200 bg-sky-50 text-sky-700"
                              )}
                            >
                              {isEntry ? "Entrée" : "Sortie"}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">{documentRef}</td>
                          <td className="px-4 py-3 text-slate-700">{partner}</td>
                          <td className="px-4 py-3">
                            <span className="font-medium text-slate-900">{movement.product.name}</span>{" "}
                            <span className="font-mono text-xs text-slate-500">
                              ({movement.product.sku})
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">
                            {isEntry ? "+" : "−"}
                            {movement.quantity}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Modal: Nouveau produit */}
      {showNewProductModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => e.target === e.currentTarget && setShowNewProductModal(false)}
        >
          <form
            onSubmit={handleCreateProduct}
            className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Nouveau produit</h2>
              <button
                type="button"
                onClick={() => setShowNewProductModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {modalError}
              </div>
            )}
            <Field label="Nom du produit">
              <Input
                required
                value={newProduct.name}
                onChange={(e) => setNewProduct((p) => ({ ...p, name: e.target.value }))}
                placeholder="Ex: Veste Classique"
              />
            </Field>
            <Field label="SKU">
              <Input
                required
                value={newProduct.sku}
                onChange={(e) => setNewProduct((p) => ({ ...p, sku: e.target.value }))}
                placeholder="Ex: VST-001"
              />
            </Field>
            <Field label="Fournisseur">
              <Select
                value={newProduct.supplierId}
                onChange={(e) => setNewProduct((p) => ({ ...p, supplierId: e.target.value }))}
              >
                <option value="">Sélectionner un fournisseur</option>
                {suppliers.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewProductModal(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving || isDemo}
                className="rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-medium text-white hover:bg-[#0D5F58] disabled:opacity-50"
              >
                Ajouter le produit
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Facture fournisseur (Entrée de stock) */}
      {showInvoiceModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => e.target === e.currentTarget && setShowInvoiceModal(false)}
        >
          <form
            onSubmit={handlePurchaseInvoice}
            className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-emerald-600" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">Facture fournisseur</h2>
                  <p className="text-xs text-slate-500">Entrée de stock</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInvoiceModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {modalError}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Numéro facture">
                <Input
                  required
                  value={purchaseForm.invoiceNumber}
                  onChange={(e) => setPurchaseForm((p) => ({ ...p, invoiceNumber: e.target.value }))}
                  placeholder="FAC-2026-001"
                />
              </Field>
              <Field label="Date facture">
                <Input
                  required
                  type="date"
                  value={purchaseForm.invoiceDate}
                  onChange={(e) => setPurchaseForm((p) => ({ ...p, invoiceDate: e.target.value }))}
                />
              </Field>
              <Field label="Fournisseur">
                <Select
                  required
                  value={purchaseForm.supplierId}
                  onChange={(e) => setPurchaseForm((p) => ({ ...p, supplierId: e.target.value }))}
                >
                  <option value="">Choisir...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase text-slate-500">Produits reçus</span>
                <button
                  type="button"
                  onClick={() =>
                    setPurchaseForm((p) => ({ ...p, lines: [...p.lines, emptyLine()] }))
                  }
                  className="text-xs font-medium text-[#0F766E] hover:underline"
                >
                  + Ajouter ligne
                </button>
              </div>
              {purchaseForm.lines.map((line, index) => (
                <div key={index} className="grid gap-2 sm:grid-cols-[1fr_100px_110px_auto]">
                  <Select
                    required
                    value={line.productId}
                    onChange={(e) => updatePurchaseLine(index, { productId: e.target.value })}
                  >
                    <option value="">Produit...</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku})
                      </option>
                    ))}
                  </Select>
                  <Input
                    required
                    type="number"
                    min={1}
                    value={line.quantity}
                    onChange={(e) =>
                      updatePurchaseLine(index, { quantity: Number(e.target.value || 1) })
                    }
                  />
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={line.unitCost ?? 0}
                    onChange={(e) =>
                      updatePurchaseLine(index, { unitCost: Number(e.target.value || 0) })
                    }
                    placeholder="Coût"
                  />
                  {purchaseForm.lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPurchaseForm((p) => ({
                          ...p,
                          lines: p.lines.filter((_, i) => i !== index),
                        }))
                      }
                      className="rounded-lg border border-slate-200 px-2.5 text-slate-500 hover:bg-slate-50"
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <Field label="Notes">
              <Input
                value={purchaseForm.notes}
                onChange={(e) => setPurchaseForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="Notes facture..."
              />
            </Field>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowInvoiceModal(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving || isDemo}
                className="rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-medium text-white hover:bg-[#0D5F58] disabled:opacity-50"
              >
                Enregistrer la facture
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Manifeste (Sortie de stock) */}
      {showManifestModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => e.target === e.currentTarget && setShowManifestModal(false)}
        >
          <form
            onSubmit={handleDeliveryManifest}
            className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Truck className="h-5 w-5 text-sky-600" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">Manifeste</h2>
                  <p className="text-xs text-slate-500">Sortie de stock</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowManifestModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {modalError}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Numéro manifeste">
                <Input
                  required
                  value={manifestForm.manifestNumber}
                  onChange={(e) =>
                    setManifestForm((m) => ({ ...m, manifestNumber: e.target.value }))
                  }
                  placeholder="MAN-2026-001"
                />
              </Field>
              <Field label="Date manifeste">
                <Input
                  required
                  type="date"
                  value={manifestForm.manifestDate}
                  onChange={(e) =>
                    setManifestForm((m) => ({ ...m, manifestDate: e.target.value }))
                  }
                />
              </Field>
              <Field label="Société de livraison">
                <Input
                  required
                  value={manifestForm.deliveryCompanyName}
                  onChange={(e) =>
                    setManifestForm((m) => ({ ...m, deliveryCompanyName: e.target.value }))
                  }
                  placeholder="Colissimo / Intigo"
                />
              </Field>
              <Field label={`Nombre de colis (lignes: ${manifestLineTotal})`}>
                <Input
                  required
                  type="number"
                  min={1}
                  value={manifestForm.totalPackages}
                  onChange={(e) =>
                    setManifestForm((m) => ({
                      ...m,
                      totalPackages: Number(e.target.value || 1),
                    }))
                  }
                />
              </Field>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase text-slate-500">Produits expédiés</span>
                <button
                  type="button"
                  onClick={() =>
                    setManifestForm((m) => ({ ...m, lines: [...m.lines, emptyLine()] }))
                  }
                  className="text-xs font-medium text-[#0F766E] hover:underline"
                >
                  + Ajouter ligne
                </button>
              </div>
              {manifestForm.lines.map((line, index) => (
                <div key={index} className="grid gap-2 sm:grid-cols-[1fr_120px_auto]">
                  <Select
                    required
                    value={line.productId}
                    onChange={(e) => updateManifestLine(index, { productId: e.target.value })}
                  >
                    <option value="">Produit...</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku}) — Dispo: {p.stockQuantity}
                      </option>
                    ))}
                  </Select>
                  <Input
                    required
                    type="number"
                    min={1}
                    value={line.quantity}
                    onChange={(e) =>
                      updateManifestLine(index, { quantity: Number(e.target.value || 1) })
                    }
                  />
                  {manifestForm.lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setManifestForm((m) => ({
                          ...m,
                          lines: m.lines.filter((_, i) => i !== index),
                        }))
                      }
                      className="rounded-lg border border-slate-200 px-2.5 text-slate-500 hover:bg-slate-50"
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <Field label="Notes">
              <Input
                value={manifestForm.notes}
                onChange={(e) => setManifestForm((m) => ({ ...m, notes: e.target.value }))}
                placeholder="Notes manifeste..."
              />
            </Field>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowManifestModal(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving || isDemo}
                className="rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-medium text-white hover:bg-[#0D5F58] disabled:opacity-50"
              >
                Enregistrer le manifeste
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        "h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none",
        className
      )}
    />
  );
}

function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cn(
        "h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none",
        className
      )}
    />
  );
}
