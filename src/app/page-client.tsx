"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  Calendar,
  DollarSign,
  Package,
  RefreshCw,
  Truck,
  Plus,
  FilePlus,
  Repeat,
  Wallet,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { DashboardPreset } from "@/lib/dashboard-date";
import {
  createDashboardFetchController,
  type DashboardFetchState,
} from "@/lib/dashboard-fetch";

type PeriodMeta = {
  preset: DashboardPreset;
  startDate: string;
  endDate: string;
  timezone: string;
  label: string;
};

type DashboardFinance = {
  chiffreAffaires: number;
  netProfit: number;
  totalDeliveryFees: number;
  totalReturnFees: number;
  totalWithholdingTax: number;
  totalLogisticsAndTax: number;
  deliveredOrdersCount: number;
  returnedOrdersCount: number;
  totalOrdersCount: number;
  stockValue: number;
  totalStockQuantity: number;
  totalProductsCount: number;
  lowStockCount: number;
};

type DashboardData = {
  period: PeriodMeta;
  kpis: {
    revenue: { value: number };
    orders: { value: number };
    totalOrders: {
      value: number;
      delivered: number;
      returned: number;
      pending: number;
      shipped: number;
    };
    products: { value: number; lowStock: number };
    logistics: {
      deliveryFees: number;
      returnFees: number;
      withholdingTax: number;
      total: number;
    };
    stockValue: {
      value: number;
      totalQuantity: number;
      lowStock: number;
      productsCount: number;
    };
  };
  finance: DashboardFinance;
};

const PRESET_OPTIONS: Array<{ id: DashboardPreset; label: string }> = [
  { id: "today", label: "Aujourd’hui" },
  { id: "7d", label: "7 derniers jours" },
  { id: "month", label: "Ce mois" },
  { id: "year", label: "Cette année" },
  { id: "all", label: "Toutes les périodes" },
  { id: "custom", label: "Personnalisé" },
];

function fmt(value: number, isCount = false) {
  if (isCount) return value.toLocaleString("fr-FR");
  return `${value.toLocaleString("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} DT`;
}

function getTodayTunisInput(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Tunis",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

function KpiSkeleton() {
  return (
    <div className="p-6 rounded-2xl bg-card border border-border animate-pulse">
      <div className="h-4 w-24 bg-muted rounded mb-4" />
      <div className="h-8 w-32 bg-muted rounded mb-3" />
      <div className="h-3 w-20 bg-muted rounded" />
    </div>
  );
}

export default function Dashboard() {
  const [view, setView] = useState<DashboardFetchState<DashboardData>>(() => {
    const today = getTodayTunisInput();
    return {
      selectedPreset: "month",
      draftStart: today,
      draftEnd: today,
      data: null,
      loading: true,
      error: "",
    };
  });

  const controllerRef = useRef<ReturnType<typeof createDashboardFetchController<DashboardData>> | null>(
    null
  );

  useEffect(() => {
    const today = getTodayTunisInput();
    const controller = createDashboardFetchController<DashboardData>({
      initialStart: today,
      initialEnd: today,
      fetcher: (url, init) => fetch(url, init),
      onStateChange: setView,
    });
    controllerRef.current = controller;
    void controller.selectPreset("month");
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  const {
    selectedPreset: preset,
    draftStart: customStart,
    draftEnd: customEnd,
    data,
    loading,
    error,
  } = view;

  function handlePresetClick(next: DashboardPreset) {
    void controllerRef.current?.selectPreset(next);
  }

  function handleApplyCustom(e: React.FormEvent) {
    e.preventDefault();
    void controllerRef.current?.applyCustom();
  }

  function handleRefresh() {
    void controllerRef.current?.refresh();
  }

  const finance = data?.finance;
  const isPeriodEmpty =
    Boolean(finance) &&
    finance!.totalOrdersCount === 0 &&
    finance!.deliveredOrdersCount === 0 &&
    finance!.returnedOrdersCount === 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl lg:text-3xl font-bold tracking-tight">
            Vue d&apos;ensemble
          </h1>
          <p className="text-muted-foreground mt-1 text-sm lg:text-base">
            {data?.period
              ? `${data.period.label} (${data.period.startDate} → ${data.period.endDate}, ${data.period.timezone})`
              : "Indicateurs d’activité sur la période sélectionnée."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Filtre de période"
            className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-border bg-card p-1"
          >
            {PRESET_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handlePresetClick(opt.id)}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors",
                  preset === opt.id
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex items-center gap-2 text-sm px-4 py-2 rounded-lg border border-input bg-background hover:bg-accent hover:text-accent-foreground transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            Actualiser
          </button>
        </div>
      </div>

      {preset === "custom" && (
        <form
          onSubmit={handleApplyCustom}
          className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground mr-2">
            <Calendar className="h-4 w-4 text-primary" />
            Plage personnalisée (Africa/Tunis)
          </div>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">Du</span>
            <input
              type="date"
              aria-label="Date de début"
              value={customStart}
              onChange={(e) => controllerRef.current?.setDraftStart(e.target.value)}
              className="rounded-lg border border-input bg-background px-3 py-1.5 text-sm"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">Au</span>
            <input
              type="date"
              aria-label="Date de fin"
              value={customEnd}
              onChange={(e) => controllerRef.current?.setDraftEnd(e.target.value)}
              className="rounded-lg border border-input bg-background px-3 py-1.5 text-sm"
            />
          </label>
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            Appliquer
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
        <Link
          href="/orders"
          className="flex items-center gap-3 rounded-3xl border border-border bg-card p-4 text-sm text-foreground transition hover:border-primary/50 hover:bg-primary/5"
        >
          <Plus className="h-5 w-5 text-emerald-400" />
          <div>
            <p className="font-semibold">Ajouter une commande</p>
            <p className="text-xs text-muted-foreground">Créez une commande rapidement</p>
          </div>
        </Link>
        <Link
          href="/products"
          className="flex items-center gap-3 rounded-3xl border border-border bg-card p-4 text-sm text-foreground transition hover:border-primary/50 hover:bg-primary/5"
        >
          <Package className="h-5 w-5 text-sky-400" />
          <div>
            <p className="font-semibold">Ajouter un produit</p>
            <p className="text-xs text-muted-foreground">Gérez votre catalogue</p>
          </div>
        </Link>
        <Link
          href="/payments"
          className="flex items-center gap-3 rounded-3xl border border-border bg-card p-4 text-sm text-foreground transition hover:border-primary/50 hover:bg-primary/5"
        >
          <Wallet className="h-5 w-5 text-orange-400" />
          <div>
            <p className="font-semibold">Importer paiements</p>
            <p className="text-xs text-muted-foreground">Validez les paiements reçus</p>
          </div>
        </Link>
        <Link
          href="/shipping-providers/insta-delivery"
          className="flex items-center gap-3 rounded-3xl border border-border bg-card p-4 text-sm text-foreground transition hover:border-primary/50 hover:bg-primary/5"
        >
          <Repeat className="h-5 w-5 text-violet-400" />
          <div>
            <p className="font-semibold">Synchroniser API</p>
            <p className="text-xs text-muted-foreground">Mettez à jour les commandes et paiements</p>
          </div>
        </Link>
        <Link
          href="/expenses"
          className="flex items-center gap-3 rounded-3xl border border-border bg-card p-4 text-sm text-foreground transition hover:border-primary/50 hover:bg-primary/5"
        >
          <FilePlus className="h-5 w-5 text-rose-400" />
          <div>
            <p className="font-semibold">Ajouter une dépense</p>
            <p className="text-xs text-muted-foreground">Suivez vos coûts</p>
          </div>
        </Link>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {!loading && !error && isPeriodEmpty && (
        <div className="rounded-2xl border border-dashed border-border bg-card/60 px-6 py-8 text-center">
          <Package className="mx-auto h-8 w-8 text-muted-foreground/60 mb-2" />
          <p className="text-sm font-medium text-foreground">
            Aucune opération enregistrée sur la période sélectionnée.
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            Les chiffres de la période sont à 0 DT. Le stock actuel reste affiché ci-dessous.
          </p>
        </div>
      )}

      {/* ── Dated Financial Indicators ── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 lg:gap-6">
        {loading ? (
          <>
            <div className="md:col-span-2">
              <KpiSkeleton />
            </div>
            {Array.from({ length: 2 }).map((_, i) => (
              <KpiSkeleton key={i} />
            ))}
          </>
        ) : (
          <>
            {/* BÉNÉFICE NET (PÉRIODE) */}
            <div className="card-hover kpi-glow p-5 lg:p-6 rounded-2xl bg-gradient-to-br from-card via-card to-primary/5 border border-primary/30 md:col-span-2 flex flex-col justify-between">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-black tracking-wider text-primary">
                  Bénéfice net (période)
                </span>
                <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
                  <TrendingUp className="h-5 w-5" />
                </div>
              </div>
              <h2
                className={cn(
                  "text-3xl lg:text-4xl font-extrabold font-mono tracking-tight tabular-nums",
                  (finance?.netProfit ?? 0) >= 0 ? "text-emerald-500" : "text-rose-500"
                )}
              >
                {fmt(finance?.netProfit || 0)}
              </h2>
              <p className="text-xs text-muted-foreground mt-1">
                Résultat net issu du moteur Finance sur la période sélectionnée
              </p>
            </div>

            {/* CHIFFRE D'AFFAIRES (PÉRIODE) */}
            <div className="card-hover kpi-glow p-5 lg:p-6 rounded-2xl bg-card border border-border/60 relative overflow-hidden flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black uppercase tracking-wider text-muted-foreground/70">
                      CHIFFRE D&apos;AFFAIRES (PÉRIODE)
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                      COD inclus
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-500">
                    <DollarSign className="h-5 w-5" />
                  </div>
                </div>
                <h2 className="text-3xl lg:text-4xl font-extrabold font-mono tracking-tight tabular-nums text-foreground">
                  {fmt(finance?.chiffreAffaires || 0)}
                </h2>
                <p className="text-xs text-muted-foreground mt-1">
                  Ventes réalisées sur les commandes livrées durant la période sélectionnée
                </p>
              </div>

              <div className="mt-5 pt-4 border-t border-border/50 grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-muted-foreground block text-[11px]">Livrées</span>
                  <span className="font-semibold font-mono text-sm text-foreground">
                    {fmt(finance?.deliveredOrdersCount || 0, true)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block text-[11px]">Retournées</span>
                  <span className="font-semibold font-mono text-sm text-foreground">
                    {fmt(finance?.returnedOrdersCount || 0, true)}
                  </span>
                </div>
              </div>
            </div>

            {/* FRAIS LOGISTIQUES & RETENUE À LA SOURCE (PÉRIODE) */}
            <div className="card-hover p-5 lg:p-6 rounded-2xl bg-card border border-border/60 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-black uppercase tracking-wider text-muted-foreground/70">
                    FRAIS LOGISTIQUES &amp; RETENUE À LA SOURCE
                  </span>
                  <div className="p-2.5 rounded-xl bg-orange-500/10 text-orange-500">
                    <Truck className="h-5 w-5" />
                  </div>
                </div>
                <div className="flex items-baseline gap-2">
                  <h2 className="text-3xl font-extrabold font-mono tracking-tight tabular-nums text-foreground">
                    {fmt(finance?.totalLogisticsAndTax || 0)}
                  </h2>
                  <span className="text-xs text-muted-foreground font-medium">total déductions</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Frais de livraison, frais de retour et retenue à la source sur la période
                </p>
              </div>

              <div className="mt-5 pt-4 border-t border-border/50 grid grid-cols-3 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-muted/40 border border-border/40">
                  <span className="text-muted-foreground text-[10px] block font-medium">Livraison</span>
                  <span className="font-bold font-mono text-foreground text-sm">
                    {fmt(finance?.totalDeliveryFees || 0)}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-muted/40 border border-border/40">
                  <span className="text-muted-foreground text-[10px] block font-medium">
                    Retour ({finance?.returnedOrdersCount || 0})
                  </span>
                  <span className="font-bold font-mono text-foreground text-sm">
                    {fmt(finance?.totalReturnFees || 0)}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-muted/40 border border-border/40">
                  <span className="text-muted-foreground text-[10px] block font-medium">Retenue (RS)</span>
                  <span className="font-bold font-mono text-foreground text-sm">
                    {fmt(finance?.totalWithholdingTax || 0)}
                  </span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Non-Filtered Current State (Stock actuel + Global Summary) ── */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Indicateurs hors filtre de date (état actuel)
          </h2>
          <span className="text-[11px] text-muted-foreground">
            Non affectés par la période sélectionnée
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* STOCK ACTUEL */}
          <div className="lg:col-span-2 card-hover p-5 lg:p-6 rounded-2xl bg-card border border-border/60 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-amber-500">
                    STOCK ACTUEL
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-500 border border-amber-500/20">
                    Instantané · Hors filtre
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-amber-500/10 text-amber-500">
                  <Package className="h-5 w-5" />
                </div>
              </div>
              <div className="flex items-baseline gap-3">
                <h2 className="text-3xl font-extrabold font-mono tracking-tight tabular-nums text-foreground">
                  {fmt(finance?.stockValue || 0)}
                </h2>
                <span className="text-xs text-muted-foreground font-medium">
                  valorisation au prix d&apos;achat
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                SUM(Prix d&apos;achat × Quantité disponible) — État actuel du stock
              </p>
            </div>

            <div className="mt-5 pt-4 border-t border-border/50 grid grid-cols-3 gap-3 text-xs">
              <div>
                <span className="text-muted-foreground block text-[11px]">Unités disponibles</span>
                <span className="font-semibold font-mono text-sm text-foreground">
                  {fmt(finance?.totalStockQuantity || 0, true)} pcs
                </span>
              </div>
              <div>
                <span className="text-muted-foreground block text-[11px]">Références catalogue</span>
                <span className="font-semibold font-mono text-sm text-foreground">
                  {fmt(finance?.totalProductsCount || 0, true)}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground block text-[11px]">Alerte stock faible</span>
                <span
                  className={cn(
                    "font-semibold font-mono text-sm",
                    (finance?.lowStockCount || 0) > 0 ? "text-amber-500" : "text-emerald-500"
                  )}
                >
                  {finance?.lowStockCount || 0} produit(s)
                </span>
              </div>
            </div>
          </div>

          {/* GLOBAL SUMMARY (HORS FILTRE) */}
          <div className="p-5 lg:p-6 rounded-2xl bg-card border border-border/60 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold">État global</h3>
                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                  Hors filtre
                </span>
              </div>

              {loading ? (
                <div className="space-y-3">
                  {Array.from({ length: 2 }).map((_, i) => (
                    <div key={i} className="h-14 rounded-lg bg-muted animate-pulse" />
                  ))}
                </div>
              ) : data ? (
                <div className="space-y-3">
                  <div className="p-3 rounded-lg bg-muted/50 border border-border">
                    <p className="text-xs text-muted-foreground">Produits en catalogue</p>
                    <p className="text-lg font-bold font-mono">
                      {fmt(data.kpis.products.value, true)}
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-muted/50 border border-border">
                    <p className="text-xs text-muted-foreground">Commandes totales en base</p>
                    <p className="text-lg font-bold font-mono">
                      {fmt(data.kpis.totalOrders.value, true)}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {data.kpis.totalOrders.pending} en attente · {data.kpis.totalOrders.shipped} expédiées
                    </p>
                  </div>
                </div>
              ) : null}
            </div>

            <Link
              href="/finance"
              className="w-full mt-5 py-2.5 rounded-lg bg-primary/10 text-primary font-medium hover:bg-primary/20 transition-colors text-center text-sm block"
            >
              Voir le détail Finance →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
