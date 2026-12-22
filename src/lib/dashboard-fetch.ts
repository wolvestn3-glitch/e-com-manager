import type { DashboardPreset } from "@/lib/dashboard-date";

export type DashboardQuerySpec = {
  preset: DashboardPreset;
  startDate?: string;
  endDate?: string;
};

export type DashboardFetchState<T> = {
  selectedPreset: DashboardPreset;
  draftStart: string;
  draftEnd: string;
  data: T | null;
  loading: boolean;
  error: string;
};

export type DashboardFetcher = (
  url: string,
  init: { cache: "no-store"; signal: AbortSignal }
) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export function buildDashboardQueryUrl(query: DashboardQuerySpec): string {
  const params = new URLSearchParams();
  params.set("preset", query.preset);
  if (query.preset === "custom") {
    params.set("startDate", query.startDate ?? "");
    params.set("endDate", query.endDate ?? "");
  }
  return `/api/dashboard?${params.toString()}`;
}

export function createDashboardFetchController<T>({
  initialStart,
  initialEnd,
  fetcher,
  onStateChange,
}: {
  initialStart: string;
  initialEnd: string;
  fetcher: DashboardFetcher;
  onStateChange: (state: DashboardFetchState<T>) => void;
}) {
  let state: DashboardFetchState<T> = {
    selectedPreset: "month",
    draftStart: initialStart,
    draftEnd: initialEnd,
    data: null,
    loading: true,
    error: "",
  };

  let activeQuery: DashboardQuerySpec = { preset: "month" };
  let latestRequestId = 0;
  let activeAbort: AbortController | null = null;
  let disposed = false;

  function emit(patch: Partial<DashboardFetchState<T>>) {
    if (disposed) return;
    state = { ...state, ...patch };
    onStateChange(state);
  }

  async function runQuery(query: DashboardQuerySpec): Promise<void> {
    activeQuery = query;
    const requestId = ++latestRequestId;

    if (activeAbort) {
      activeAbort.abort();
    }
    const controller = new AbortController();
    activeAbort = controller;

    emit({ loading: true, error: "" });

    try {
      const res = await fetcher(buildDashboardQueryUrl(query), {
        cache: "no-store",
        signal: controller.signal,
      });

      if (disposed || requestId !== latestRequestId || controller.signal.aborted) {
        return;
      }

      const json = (await res.json()) as Record<string, unknown>;
      if (disposed || requestId !== latestRequestId || controller.signal.aborted) {
        return;
      }

      if (!res.ok) {
        const msg =
          typeof json?.error === "string" && json.error.length > 0
            ? json.error
            : "Erreur chargement Vue d’ensemble";
        emit({ error: msg, loading: false });
        return;
      }

      emit({ data: json as T, error: "", loading: false });
    } catch (err) {
      if (disposed || requestId !== latestRequestId || controller.signal.aborted) {
        return;
      }
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      emit({
        error: err instanceof Error ? err.message : "Erreur chargement Vue d’ensemble",
        loading: false,
      });
    }
  }

  return {
    getState: () => state,
    selectPreset(next: DashboardPreset) {
      emit({ selectedPreset: next });
      if (next === "custom") {
        return runQuery({
          preset: "custom",
          startDate: state.draftStart,
          endDate: state.draftEnd,
        });
      }
      return runQuery({ preset: next });
    },
    setDraftStart(value: string) {
      emit({ draftStart: value });
    },
    setDraftEnd(value: string) {
      emit({ draftEnd: value });
    },
    applyCustom() {
      emit({ selectedPreset: "custom" });
      return runQuery({
        preset: "custom",
        startDate: state.draftStart,
        endDate: state.draftEnd,
      });
    },
    refresh() {
      return runQuery(activeQuery);
    },
    dispose() {
      disposed = true;
      latestRequestId++;
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
    },
  };
}
