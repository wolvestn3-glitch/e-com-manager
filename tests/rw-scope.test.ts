import assert from "node:assert/strict";
import test from "node:test";
import { rwScopeAllowed } from "../src/lib/rw-scope";

test("rwScopeAllowed permits approved 4 modules without DELETE and blocks everything else", () => {
  // Approved UI & auth
  assert.equal(rwScopeAllowed("/login", "GET"), true);
  assert.equal(rwScopeAllowed("/dashboard", "GET"), true);
  assert.equal(rwScopeAllowed("/orders", "GET"), true);
  assert.equal(rwScopeAllowed("/products", "GET"), true);
  assert.equal(rwScopeAllowed("/import", "GET"), true);
  assert.equal(rwScopeAllowed("/shipping-providers/intigo", "GET"), true);
  assert.equal(rwScopeAllowed("/shipping-providers/intigo", "POST"), false);
  assert.equal(rwScopeAllowed("/api/login", "POST"), true);
  assert.equal(rwScopeAllowed("/api/logout", "POST"), true);
  assert.equal(rwScopeAllowed("/api/auth/signout", "POST"), true);
  assert.equal(rwScopeAllowed("/api/delivery/sync", "GET"), true);
  assert.equal(rwScopeAllowed("/api/delivery/sync", "POST"), true);
  assert.equal(rwScopeAllowed("/api/delivery/sync", "DELETE"), false);
  assert.equal(rwScopeAllowed("/api/delivery/sync", "PATCH"), false);
  assert.equal(rwScopeAllowed("/api/auth/session", "GET"), true);

  // Approved 4 modules (GET, POST, PATCH, PUT allowed; DELETE blocked)
  for (const path of [
    "/api/orders",
    "/api/orders/import-tracking",
    "/api/products",
    "/api/import/execute",
    "/api/stock-movements",
    "/api/intigo",
    "/api/intigo/import",
    "/api/delivery-settings",
  ]) {
    assert.equal(rwScopeAllowed(path, "GET"), true, `GET ${path}`);
    assert.equal(rwScopeAllowed(path, "POST"), true, `POST ${path}`);
    assert.equal(rwScopeAllowed(path, "PUT"), true, `PUT ${path}`);
    assert.equal(rwScopeAllowed(path, "PATCH"), true, `PATCH ${path}`);
    assert.equal(rwScopeAllowed(path, "DELETE"), false, `DELETE ${path}`);
  }

  // Read-only routes
  for (const path of ["/api/finance", "/api/colissimo", "/api/colissimo/bulk-import", "/api/expenses", "/api/tasks", "/api/goals"]) {
    assert.equal(rwScopeAllowed(path, "GET"), true, `GET ${path}`);
    assert.equal(rwScopeAllowed(path, "POST"), false, `POST ${path}`);
    assert.equal(rwScopeAllowed(path, "PUT"), false, `PUT ${path}`);
    assert.equal(rwScopeAllowed(path, "PATCH"), false, `PATCH ${path}`);
    assert.equal(rwScopeAllowed(path, "DELETE"), false, `DELETE ${path}`);
  }

  // Blocked crons, registration, setup, admin, external shipping writes
  for (const path of [
    "/api/cron/sync",
    "/api/cron/import-orders",
    "/api/auth/register",
    "/api/setup",
    "/api/admin/users",
    "/api/colissimo/import",
    "/register",
    "/setup",
    "/admin",
  ]) {
    assert.equal(rwScopeAllowed(path, "GET"), false, `GET ${path}`);
    assert.equal(rwScopeAllowed(path, "POST"), false, `POST ${path}`);
  }
});
