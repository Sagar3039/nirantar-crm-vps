import { useEffect, useRef, useState } from "react";
import { loadDashboardData } from "@/lib/dashboardsApi";
import { dataKey, dataSpec } from "./widgetCatalog";

const NONE = { scope: "", currency: null, results: {} };

/**
 * The numbers of a dashboard's widgets for one date range. Only widgets that have no answer yet are asked for, so
 * adding or changing one while editing does not load the others again; a new range or `refreshKey` loads them all.
 * -> { resultOf(widget) -> { data } | { error: { code } } | undefined (loading), currency }
 */
export default function useWidgetData(accountId, widgets, range, refreshKey) {
  const [state, setState] = useState(NONE);
  const asked = useRef({ scope: "", keys: new Set() });
  const mounted = useRef(true);
  const scope = range ? `${accountId}|${range.from}|${range.to}|${range.tz}|${refreshKey}` : "";
  const wanted = new Map(widgets.filter((w) => w.metric !== "text").map((w) => [dataKey(w), dataSpec(w)]));

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!scope) return;
    if (asked.current.scope !== scope) asked.current = { scope, keys: new Set() };
    const mine = asked.current;
    const missing = [...wanted].filter(([key]) => !mine.keys.has(key));
    if (!missing.length) return;
    for (const [key] of missing) mine.keys.add(key);
    const put = (results, currency) => {
      if (!mounted.current || asked.current !== mine) return; // the dates changed meanwhile
      setState((s) => ({ scope, currency: currency ?? s.currency, results: { ...(s.scope === scope ? s.results : {}), ...results } }));
    };
    loadDashboardData(accountId, { ...range, widgets: missing.map(([, spec], i) => ({ ...spec, id: `n${i}` })) }).then(
      (r) => put(Object.fromEntries(missing.map(([key], i) => [key, r.results?.find((x) => x.id === `n${i}`) || { error: { code: "internal" } }])), r.currency),
      (err) => {
        console.warn("Dashboard numbers:", err?.message || err);
        put(Object.fromEntries(missing.map(([key]) => [key, { error: { code: err?.code || "internal" } }])));
      },
    );
  }, [scope, [...wanted.keys()].join("\n")]);

  return { currency: state.currency, resultOf: (w) => (w.metric === "text" ? { data: { kind: "text" } } : state.scope === scope ? state.results[dataKey(w)] : undefined) };
}
