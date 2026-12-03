/**
 * One page of the Contacts list: only the rows on screen are downloaded, from the VPS API (server/src/app.js
 * POST /contacts/list: search, quick filters, smart lists, condition groups and sorts worked out in SQL, keyset cursors).
 *
 * useLargeContacts({ accountId, enabled, spec, page, pageSize, version }) ->
 *   { rows, total (null = not known yet), loading, error, quick, slow, plan }
 * `version`: change it to read again (after a bulk action, an import, ...). While the server looks for a search,
 * quick prefix matches show at once (`quick: true`).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { pgContactsPage, pgSearchContacts } from "@/lib/contactsApi";

const SEARCH_DELAY_MS = 350;
const SLOW_MS = 1500;
const EMPTY = { rows: [], total: null, loading: false, error: "", quick: false };

export function useLargeContacts({ accountId, enabled, spec, page, pageSize, version = 0 }) {
  const plan = useMemo(() => (!enabled ? null : { kind: "pg", spec }), [enabled, spec]);
  const key = useMemo(() => (plan ? JSON.stringify([accountId, pageSize, plan.kind, plan.filters || null, plan.direction || null, plan.spec || null, plan.ids ? plan.ids.length : 0]) : ""), [accountId, pageSize, plan]);
  const [state, setState] = useState(EMPTY);
  const [slow, setSlow] = useState(false);
  const cursors = useRef({ key: "", list: [null] }); // cursor that starts page N+1 is list[N]
  const totals = useRef({ key: "", total: null });
  const lastVersion = useRef(version);
  const runId = useRef(0);

  useEffect(() => {
    if (!enabled || !accountId || !plan) {
      setState(EMPTY);
      return undefined;
    }
    const run = ++runId.current;
    const current = () => run === runId.current;
    const changed = lastVersion.current !== version;
    lastVersion.current = version;
    if (cursors.current.key !== key || changed) cursors.current = { key, list: [null] };
    if (totals.current.key !== key || changed) totals.current = { key, total: null };
    const knownTotal = totals.current.total;

    setState((prev) => ({ ...prev, loading: true, error: "", total: knownTotal, quick: false }));
    setSlow(false);
    const slowTimer = setTimeout(() => { if (current()) setSlow(true); }, SLOW_MS);
    const done = (patch) => {
      if (!current()) return;
      clearTimeout(slowTimer);
      setSlow(false);
      setState({ ...EMPTY, ...patch });
    };
    const viaApi = async () => {
      // Quick prefix matches (the top-bar search) while the full search runs.
      if (plan.spec?.search && page === 1) {
        pgSearchContacts(accountId, plan.spec.search, { max: pageSize })
          .then((rows) => { if (current() && rows.length) setState((prev) => (prev.loading ? { ...prev, rows, quick: true } : prev)); })
          .catch(() => {});
      }
      const list = cursors.current.list;
      let at = Math.min(page - 1, list.length - 1);
      let result = null;
      for (; at < page; at++) {
        result = await pgContactsPage(accountId, plan.spec, { cursor: list[at], pageSize, withTotal: totals.current.total === null });
        if (!current()) return;
        if (typeof result.total === "number") totals.current = { key, total: result.total };
        if (result.nextCursor) list[at + 1] = result.nextCursor;
        if (!result.nextCursor) break;
      }
      done({ rows: result?.contacts || [], total: totals.current.total, unsupported: result?.unsupported || [] });
    };

    const start = () => viaApi()
      .catch((err) => {
        console.error("Contacts could not be loaded:", err?.code || err);
        if (!current()) return;
        clearTimeout(slowTimer);
        setSlow(false);
        // Quick matches already on screen stay; the message says the rest could not be looked up.
        setState((prev) => ({ ...prev, loading: false, error: err?.message || "The contacts could not be loaded." }));
      });

    const delay = plan.spec?.search ? SEARCH_DELAY_MS : 0;
    const timer = setTimeout(start, delay);
    return () => { clearTimeout(timer); clearTimeout(slowTimer); };
  }, [enabled, accountId, key, plan, page, pageSize, version]);

  useEffect(() => () => { runId.current += 1; }, []);

  return { ...state, slow: slow && state.loading, plan };
}
