/**
 * The right rail's open view, kept in the URL like GHL (?view=contact|associations|opportunities|tasks|notes|...), so a
 * link or a reload opens the same panel. Changing it replaces the history entry (Back leaves Conversations, it does
 * not walk through the panels).
 */
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { viewFromParam } from "./panelModel";

export default function useRailView() {
  const [params, setParams] = useSearchParams();
  const view = viewFromParam(params.get("view"));
  const setView = useCallback((next) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      if (!next || next === "contact") p.delete("view");
      else p.set("view", next);
      return p;
    }, { replace: true });
  }, [setParams]);
  return [view, setView];
}

/** True below the width where the panel no longer fits beside the thread (it opens as a drawer there). */
export const NARROW_QUERY = "(max-width: 1100px)";
export function useNarrowLayout(query = NARROW_QUERY) {
  const get = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query).matches : false);
  const [narrow, setNarrow] = useState(get);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, [query]);
  return narrow;
}
