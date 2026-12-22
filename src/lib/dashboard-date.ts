export type DashboardPreset = "today" | "7d" | "month" | "year" | "all" | "custom";

export type DashboardDateRange = {
  preset: DashboardPreset;
  startYmd: string;
  endYmd: string;
  startUtc: Date;
  endExclusiveUtc: Date;
  label: string;
};

export const DASHBOARD_TIMEZONE = "Africa/Tunis";
export const MAX_CUSTOM_RANGE_DAYS = 366;
export const ALL_TIME_START_YMD = "2000-01-01";

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a Date as YYYY-MM-DD in the Africa/Tunis calendar (UTC+01:00).
 */
export function getTunisYmd(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: DASHBOARD_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/**
 * Validates a strict YYYY-MM-DD calendar date (rejects invalid dates like 2026-02-30 or 5-digit years).
 */
export function isValidYmd(value: string | null | undefined): value is string {
  if (!value || !DATE_ONLY_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

/**
 * Adds a signed number of calendar days to a validated YYYY-MM-DD string.
 */
export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = String(utc.getUTCFullYear()).padStart(4, "0");
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns inclusive calendar day count between two validated YYYY-MM-DD strings.
 */
export function inclusiveDaysBetween(startYmd: string, endYmd: string): number {
  const [sy, sm, sd] = startYmd.split("-").map(Number);
  const [ey, em, ed] = endYmd.split("-").map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  return Math.floor((endMs - startMs) / 86_400_000) + 1;
}

/**
 * Converts a validated YYYY-MM-DD date in Africa/Tunis (fixed UTC+01:00) to a UTC Date at 00:00:00.000+01:00.
 */
export function tunisMidnightToUtc(ymd: string): Date {
  if (!isValidYmd(ymd)) {
    return new Date(Number.NaN);
  }
  return new Date(`${ymd}T00:00:00.000+01:00`);
}

function buildVerifiedBounds(
  preset: DashboardPreset,
  startYmd: string,
  endYmd: string,
  endExclusiveYmd: string,
  label: string
): { ok: true; range: DashboardDateRange } | { ok: false; error: string } {
  if (!isValidYmd(startYmd) || !isValidYmd(endYmd) || !isValidYmd(endExclusiveYmd)) {
    return {
      ok: false,
      error: "La date sélectionnée dépasse la plage supportée.",
    };
  }

  const startUtc = tunisMidnightToUtc(startYmd);
  const endExclusiveUtc = tunisMidnightToUtc(endExclusiveYmd);

  if (
    Number.isNaN(startUtc.getTime()) ||
    Number.isNaN(endExclusiveUtc.getTime()) ||
    startUtc.getTime() >= endExclusiveUtc.getTime()
  ) {
    return {
      ok: false,
      error: "Les bornes temporelles calculées sont invalides.",
    };
  }

  return {
    ok: true,
    range: {
      preset,
      startYmd,
      endYmd,
      startUtc,
      endExclusiveUtc,
      label,
    },
  };
}

/**
 * Resolves and validates Dashboard date-range query parameters into [startUtc, endExclusiveUtc).
 */
export function resolveDashboardDateRange(
  params: {
    preset?: string | null;
    startDate?: string | null;
    endDate?: string | null;
  },
  now: Date = new Date()
): { ok: true; range: DashboardDateRange } | { ok: false; error: string } {
  const rawPreset = params.preset?.trim() || "month";
  if (
    rawPreset !== "today" &&
    rawPreset !== "7d" &&
    rawPreset !== "month" &&
    rawPreset !== "year" &&
    rawPreset !== "all" &&
    rawPreset !== "custom"
  ) {
    return {
      ok: false,
      error: "Période invalide. Valeurs acceptées : today, 7d, month, year, all, custom.",
    };
  }

  const todayYmd = getTunisYmd(now);
  if (!isValidYmd(todayYmd)) {
    return {
      ok: false,
      error: "Date courante invalide.",
    };
  }

  if (rawPreset === "today") {
    return buildVerifiedBounds(
      "today",
      todayYmd,
      todayYmd,
      addDaysYmd(todayYmd, 1),
      "Aujourd’hui"
    );
  }

  if (rawPreset === "7d") {
    const startYmd = addDaysYmd(todayYmd, -6);
    return buildVerifiedBounds(
      "7d",
      startYmd,
      todayYmd,
      addDaysYmd(todayYmd, 1),
      "7 derniers jours"
    );
  }

  if (rawPreset === "month") {
    const startYmd = `${todayYmd.slice(0, 7)}-01`;
    const [y, m] = startYmd.split("-").map(Number);
    const nextMonthUtc = new Date(Date.UTC(y, m, 1));
    const nextMonthYmd = `${String(nextMonthUtc.getUTCFullYear()).padStart(4, "0")}-${String(
      nextMonthUtc.getUTCMonth() + 1
    ).padStart(2, "0")}-01`;
    const endYmd = addDaysYmd(nextMonthYmd, -1);

    return buildVerifiedBounds("month", startYmd, endYmd, nextMonthYmd, "Ce mois");
  }

  if (rawPreset === "year") {
    const startYmd = `${todayYmd.slice(0, 4)}-01-01`;
    return buildVerifiedBounds(
      "year",
      startYmd,
      todayYmd,
      addDaysYmd(todayYmd, 1),
      "Cette année"
    );
  }

  if (rawPreset === "all") {
    return buildVerifiedBounds(
      "all",
      ALL_TIME_START_YMD,
      todayYmd,
      addDaysYmd(todayYmd, 1),
      "Toutes les périodes"
    );
  }

  // custom
  const startYmd = params.startDate?.trim() ?? "";
  const endYmd = params.endDate?.trim() ?? "";

  if (!isValidYmd(startYmd) || !isValidYmd(endYmd)) {
    return {
      ok: false,
      error: "Dates personnalisées invalides (format attendu : AAAA-MM-JJ).",
    };
  }

  if (startYmd > endYmd) {
    return {
      ok: false,
      error: "La date de début doit être antérieure ou égale à la date de fin.",
    };
  }

  const days = inclusiveDaysBetween(startYmd, endYmd);
  if (days > MAX_CUSTOM_RANGE_DAYS) {
    return {
      ok: false,
      error: `La plage personnalisée ne peut pas dépasser ${MAX_CUSTOM_RANGE_DAYS} jours.`,
    };
  }

  return buildVerifiedBounds(
    "custom",
    startYmd,
    endYmd,
    addDaysYmd(endYmd, 1),
    startYmd === endYmd ? `Le ${startYmd}` : `Du ${startYmd} au ${endYmd}`
  );
}
