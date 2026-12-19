const READ_ONLY_UI_PATHS = new Set([
  "/",
  "/login",
  "/forbidden",
  "/dashboard",
  "/orders",
  "/products",
  "/import",
  "/finance",
  "/expenses",
  "/tasks",
  "/goals",
  "/shipping-providers",
  "/shipping-providers/intigo",
  "/settings",
]);

const READ_ONLY_EXACT_API_PATHS = new Set([
  "/api/colissimo",
  "/api/colissimo/bulk-import",
  "/api/delivery/sync",
]);

const READ_ONLY_API_PREFIXES = [
  "/api/auth/session",
  "/api/auth/csrf",
  "/api/auth/providers",
  "/api/me",
  "/api/dashboard",
  "/api/finance",
  "/api/shipping-providers",
  "/api/suppliers",
  "/api/expenses",
  "/api/tasks",
  "/api/goals",
  "/api/notifications",
  "/api/settings",
  "/api/workspaces",
];

const RW_MODULE_PREFIXES = [
  "/api/orders",
  "/api/products",
  "/api/import",
  "/api/stock-movements",
  "/api/intigo",
  "/api/delivery-settings",
];

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) =>
      pathname === prefix ||
      pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)
  );
}

/**
 * Enforces the approved 4-module read-write perimeter (orders, products, import, stock-movements).
 * All DELETE methods, cron endpoints, registration/setup/admin, and unapproved writes stay blocked.
 */
export function rwScopeAllowed(pathname: string, method: string): boolean {
  const upper = method.toUpperCase();

  if (upper === "DELETE") {
    return false;
  }

  if (upper === "GET" || upper === "HEAD") {
    if (READ_ONLY_UI_PATHS.has(pathname) || READ_ONLY_EXACT_API_PATHS.has(pathname)) {
      return true;
    }
    if (
      matchesPrefix(pathname, READ_ONLY_API_PREFIXES) ||
      matchesPrefix(pathname, RW_MODULE_PREFIXES)
    ) {
      return true;
    }
    return false;
  }

  if (
    upper === "POST" &&
    (pathname === "/api/login" ||
      pathname === "/api/logout" ||
      pathname === "/api/auth/signout" ||
      pathname === "/api/delivery/sync")
  ) {
    return true;
  }

  if (upper === "POST" || upper === "PATCH" || upper === "PUT") {
    return matchesPrefix(pathname, RW_MODULE_PREFIXES);
  }

  return false;
}
