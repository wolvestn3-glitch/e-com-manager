import { Suspense } from "react";
import PageClient from "./page-client";

export default function Page() {
  const allowDemo =
    process.env.NODE_ENV !== "production" ||
    process.env.ENABLE_PRODUCTS_DEMO === "true";

  return (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500">Chargement...</div>}>
      <PageClient allowDemo={allowDemo} />
    </Suspense>
  );
}
