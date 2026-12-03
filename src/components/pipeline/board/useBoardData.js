/**
 * Live data for the Opportunities board, all from the VPS API: pipelines (the server creates the three defaults on the
 * first read), the deals of the open pipeline (the server applies "only assigned data"), the sub-account (currency,
 * lost reasons), team members and opportunity custom fields.
 *
 * Failures are reported (status "error" + message), never turned into an empty list.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { vpsList } from "@/lib/vpsRecords";
import { subscribeDeals, normalizeStages, currencyFor, isRestrictedUser } from "@/lib/pipelineOps";
import { pgSubscribePipelines, pgSubscribeDeals } from "@/lib/opportunitiesApi";
import { getScopedUser } from "@/lib/permissions";
import { combineDeals } from "@/lib/crmModel";
import { vpsListAssignees } from "@/lib/crmVpsApi";
import { boardCustomFields, sortPipelines } from "./boardModel";
import { readSubAccount } from "@/lib/tenancyWrites";

/** Plain words for a load error. */
export function loadErrorMessage(err, what = "this pipeline") {
  if (err?.code === "permission-denied") return `You do not have access to ${what}. Ask an admin to check your permissions.`;
  if (err?.code === "unavailable") return "You seem to be offline. Check your connection and try again.";
  if (err?.code === "failed-precondition") return `${what[0].toUpperCase()}${what.slice(1)} could not be loaded right now (the database is still being prepared). Try again in a few minutes.`;
  return `Something went wrong while loading ${what}. Try again.`;
}

const byOrder = (stages) => [...(Array.isArray(stages) ? stages : [])].sort((a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0));

/** A pipeline with its stages sorted and completed (ids, probability, rot_days...). */
export function withNormalizedStages(p) {
  return { ...p, stages: normalizeStages(byOrder(p.stages)) };
}

export function useBoardData({ accountId, user, activePipelineId }) {
  const uid = user?.uid || null;
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce((n) => n + 1), []);

  // Who must be limited to their own / followed deals ("only assigned data"; same test as firestore.rules).
  // Admins, agency owners and platform admins never are.
  const scoped = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const isAdminHere = Boolean(user?.isPlatformAdmin || user?.isAgencyOwner || scoped?.isSubAccountAdmin);
  // Set when the full query is refused anyway (e.g. a profile loaded before the flag was set): the rules are the truth.
  const [forcedRestricted, setForcedRestricted] = useState(false);
  const restricted = Boolean(uid) && (isRestrictedUser(user, accountId) || (forcedRestricted && !isAdminHere));

  /* ── sub-account (currency, lost reasons, agency) ── */
  const [subAccount, setSubAccount] = useState(null);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    readSubAccount(accountId) // the VPS copy for a VPS sub-account (src/lib/tenancyWrites.js)
      .then((sub) => { if (alive) setSubAccount(sub); })
      .catch((err) => console.warn("Could not load the sub-account (currency falls back to USD):", err?.code || err));
    return () => { alive = false; };
  }, [accountId, nonce]);

  /* ── pipelines (live) + default pipelines for a brand-new sub-account ── */
  const [pipeState, setPipeState] = useState({ status: accountId ? "loading" : "ready", list: [], error: null });

  useEffect(() => {
    if (!accountId) return undefined;
    setPipeState((s) => ({ ...s, status: "loading", error: null }));
    // The API lists them (and creates the three defaults on the first read).
    return pgSubscribePipelines(accountId, (list) => setPipeState({ status: "ready", list: sortPipelines(list), error: null }), (err) => {
      console.error("Pipelines failed to load:", err);
      setPipeState({ status: "error", list: [], error: err });
    });
  }, [accountId, nonce]);

  const pipelines = useMemo(() => pipeState.list.map(withNormalizedStages), [pipeState.list]);
  const defaultPipeline = useMemo(() => pipelines.find((p) => p.is_default) || pipelines[0] || null, [pipelines]);
  const activePipeline = useMemo(
    () => pipelines.find((p) => p.id === activePipelineId) || defaultPipeline,
    [pipelines, activePipelineId, defaultPipeline]
  );
  const activeId = activePipeline?.id || null;
  const activeIsDefault = Boolean(activePipeline && defaultPipeline && activePipeline.id === defaultPipeline.id);

  /* ── deals of the open pipeline (live) ── */
  const [dealState, setDealState] = useState({ status: "loading", list: [], error: null, key: null });
  useEffect(() => {
    if (!accountId || !activeId) return undefined;
    const key = `${accountId}:${activeId}:${restricted ? "r" : "a"}:${nonce}`;
    setDealState((s) => (s.key === key ? s : { status: "loading", list: [], error: null, key }));
    return subscribeDeals({
      accountId,
      pipelineId: activeId,
      uid,
      restricted,
      onChange: (list) => setDealState({ status: "ready", list, error: null, key }),
      onError: (err) => {
        if (err?.code === "permission-denied" && !restricted && !isAdminHere && uid) {
          setForcedRestricted(true); // the rules only let this person see their own / followed deals
          return;
        }
        console.error("Opportunities failed to load:", err);
        setDealState({ status: "error", list: [], error: err, key });
      },
    });
  }, [accountId, activeId, uid, restricted, isAdminHere, nonce]);

  // Very old deals were saved with an empty pipeline_id: they belong to the default pipeline only.
  const [orphans, setOrphans] = useState([]);
  useEffect(() => {
    setOrphans([]);
    if (!accountId || !activeIsDefault) return undefined;
    return pgSubscribeDeals({ accountId, orphans: true, onChange: setOrphans, onError: (err) => console.warn("Older opportunities without a pipeline could not be loaded:", err?.code || err) });
  }, [accountId, activeIsDefault, restricted, uid, nonce]);

  /** Nothing is kept outside PostgreSQL any more (legacy `Opportunity` docs were migrated by the importer). */
  const dropLegacy = useCallback(() => {}, []);

  /* ── team members + opportunity custom fields ── */
  const [assignees, setAssignees] = useState([]);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    vpsListAssignees(accountId)
      .then((list) => { if (alive) setAssignees(Array.isArray(list) ? list : []); })
      .catch((err) => console.warn("Team members could not be loaded:", err));
    return () => { alive = false; };
  }, [accountId, nonce]);

  const [customFields, setCustomFields] = useState([]);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    // Same source as Settings > Custom Fields (the sub-account's custom fields on the VPS), opportunity fields only.
    vpsList(accountId, "CustomField", { sub_account_id: accountId })
      .then((list) => {
        if (!alive) return;
        // Not the ones named like a built-in field: nothing writes those (see boardCustomFields).
        setCustomFields(boardCustomFields(list));
      })
      .catch((err) => console.warn("Opportunity custom fields could not be loaded:", err?.code || err));
    return () => { alive = false; };
  }, [accountId, nonce]);

  /* ── the deals of the open pipeline: Deal docs (+ orphans on the default pipeline) + legacy docs not migrated yet ── */
  const deals = useMemo(() => {
    if (!activePipeline) return [];
    const own = new Map();
    for (const d of dealState.list) own.set(d.id, d);
    if (activeIsDefault) for (const d of orphans) if (!d.pipeline_id) own.set(d.id, d);
    const combined = combineDeals([...own.values()], [], pipelines);
    return combined.filter((d) => (d.pipeline_id ? d.pipeline_id === activePipeline.id : activeIsDefault));
  }, [dealState.list, orphans, pipelines, activePipeline, activeIsDefault]);

  const dealsReady = dealState.status === "ready" && dealState.key?.startsWith(`${accountId}:${activeId}:`);

  return {
    subAccount,
    currency: currencyFor(subAccount),
    agencyId: subAccount?.agency_id || null,
    pipelines,
    pipelinesStatus: pipeState.status,
    pipelinesError: pipeState.error,
    seeding: false,
    seedError: null,
    defaultPipeline,
    activePipeline,
    deals,
    dealsStatus: dealState.status === "error" ? "error" : dealsReady ? "ready" : "loading",
    dealsError: dealState.error,
    restricted,
    isAdminHere,
    assignees,
    customFields,
    dropLegacy,
    retry,
  };
}
