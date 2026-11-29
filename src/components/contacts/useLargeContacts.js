/**
 * One page of the Contacts list of a LARGE sub-account (more than SMALL_ACCOUNT_MAX contacts): only the rows on screen
 * are downloaded. planContactList picks a plain Firestore page (newest / oldest, one status / source / tag) or the
 * contactsQuery callable (search, conditions, other sorts). While the server looks for a search, quick prefix matches
 * show at once (`quick: true`).
 *
 * useLargeContacts({ accountId, enabled, spec, page, pageSize, version }) ->
 *   { rows, total (null = not known yet), loading, error, quick, slow, plan }
 * `version`: change it to read again (after a bulk action, an import, ...).
 * A sub-account moved to PostgreSQL (contactsApiModel.contactsBackendFor) reads every page from the VPS API instead
 * (plan.kind "pg": cursor pages, search and sorts on the server); `unsupported` then lists what it cannot do yet.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { contactsPage, countContacts, countMatching, getContactsByIds, searchContacts } from "@/lib/contactsData";
import { planContactList } from "@/lib/contactListQuery";
import { queryContactsPage } from "@/lib/contactsServer";
import { usesPostgres, pgContactsPage } from "@/lib/contactsApi";

const SEARCH_DELAY_MS = 350;
const SLOW_MS = 1500;
const EMPTY = { rows: [], total: null, loading: false, error: "", quick: false };

export function useLargeContacts({ accountId, enabled, spec, page, pageSize, version = 0 }) {
  const pg = usesPostgres(accountId);
  const plan = useMemo(() => (!enabled ? null : pg ? { kind: "pg", spec } : planContactList(spec)), [enabled, pg, spec]);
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
    const setTotal = (n) => {
      if (!current() || n === null) return;
      totals.current = { key, total: n };
      setState((prev) => ({ ...prev, total: n }));
    };

    const indexed = async () => {
      if (knownTotal === null) {
        const counting = Object.keys(plan.filters).length ? countMatching(accountId, plan.filters) : countContacts(accountId, { fresh: changed });
        counting.then(setTotal).catch(() => {});
      }
      const list = cursors.current.list;
      // The pager moves one page at a time, so the cursor is known - unless the list was reset: walk there.
      let at = Math.min(page - 1, list.length - 1);
      let result = null;
      for (; at < page; at++) {
        result = await contactsPage(accountId, { ...plan.filters, direction: plan.direction, pageSize, after: list[at] });
        if (!current()) return;
        if (result.cursor) list[at + 1] = result.cursor;
        if (!result.hasMore) break;
      }
      done({ rows: result?.contacts || [], total: totals.current.total });
      if (!result?.hasMore && totals.current.total === null) setTotal((page - 1) * pageSize + (result?.contacts.length || 0));
    };

    const byIds = async () => {
      const ids = plan.ids.slice((page - 1) * pageSize, page * pageSize);
      const found = await getContactsByIds(accountId, ids);
      done({ rows: ids.map((id) => found.get(id)).filter(Boolean), total: plan.ids.length });
      totals.current = { key, total: plan.ids.length };
    };

    const server = async () => {
      const searching = Boolean(plan.spec.search);
      if (searching && page === 1) {
        searchContacts(accountId, plan.spec.search, { max: pageSize })
          .then((rows) => { if (current() && rows.length) setState((prev) => (prev.loading ? { ...prev, rows, quick: true } : prev)); })
          .catch(() => {});
      }
      const r = await queryContactsPage(accountId, plan.spec, page, pageSize, { fresh: changed });
      if (!current()) return;
      totals.current = { key, total: r.total ?? 0 };
      done({ rows: r.contacts || [], total: r.total ?? 0 });
    };

    const viaApi = async () => {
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

    const start = () => (plan.kind === "pg" ? viaApi() : plan.kind === "none" ? Promise.resolve(done({ rows: [], total: 0 })) : plan.kind === "ids" ? byIds() : plan.kind === "indexed" ? indexed() : server())
      .catch((err) => {
        console.error("Contacts could not be loaded:", err?.code || err);
        if (!current()) return;
        clearTimeout(slowTimer);
        setSlow(false);
        // Quick matches already on screen stay; the message says the rest could not be looked up.
        setState((prev) => ({ ...prev, loading: false, error: err?.message || "The contacts could not be loaded." }));
      });

    const delay = (plan.kind === "server" || plan.kind === "pg") && plan.spec?.search ? SEARCH_DELAY_MS : 0;
    const timer = setTimeout(start, delay);
    return () => { clearTimeout(timer); clearTimeout(slowTimer); };
  }, [enabled, accountId, key, plan, page, pageSize, version]);

  useEffect(() => () => { runId.current += 1; }, []);

  return { ...state, slow: slow && state.loading, plan };
}
