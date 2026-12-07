import { useEffect, useState } from "react";
import { payHub } from "@/lib/billingApi";
import { tr } from "./docText";

/**
 * The sub-account's Payments products for "Add from products" in a pricing table. Same source as the workflow builder
 * (src/components/automation/catalog/useScopedLookups.js `products`): products are server-only, listed through the
 * paymentsHub callable. Loaded on first use (enabled), cached per sub-account for the session. A `products` array
 * passed in by the parent wins and nothing is loaded.
 *   -> { items: [{ id, name, description, price_cents, interval, ... }], loading, error }
 */
const cache = new Map();

function load(accountId) {
  if (!cache.has(accountId)) {
    cache.set(accountId, payHub(accountId, "list", { type: "product" })
      .then((r) => (r?.items || []).filter((p) => p && p.is_active !== false))
      .catch((err) => { cache.delete(accountId); throw err; }));
  }
  return cache.get(accountId);
}

export function useDocumentProducts({ accountId, products, enabled = true }) {
  const provided = Array.isArray(products);
  const [state, setState] = useState({ items: [], loading: false, error: "" });

  useEffect(() => {
    if (provided || !enabled || !accountId) return undefined;
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: "" }));
    load(accountId)
      .then((items) => { if (alive) setState({ items, loading: false, error: "" }); })
      .catch((err) => { if (alive) setState({ items: [], loading: false, error: err?.message || tr("documents:editor.pricing.loadFailed", {}, "Could not load products.") }); });
    return () => { alive = false; };
  }, [provided, enabled, accountId]);

  if (provided) return { items: products, loading: false, error: "" };
  if (!accountId) return { items: [], loading: false, error: "" };
  return state;
}
