/**
 * Live data for the Opportunities board: pipelines (onSnapshot), the deals of the open pipeline (subscribeDeals,
 * limited to own / followed deals for "only assigned data" staff), the sub-account (currency, lost reasons),
 * team members, opportunity custom fields and the legacy `Opportunity` docs (shown until migrated).
 *
 * Failures are reported (status "error" + message), never turned into an empty list.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, doc, getDoc, getDocs, onSnapshot, query, where, writeBatch } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { scopedList } from "@/lib/accountDocs";
import { subscribeDeals, normalizeStages, currencyFor, isRestrictedUser } from "@/lib/pipelineOps";
import { usesPgOpportunities, pgSubscribePipelines, pgSubscribeDeals } from "@/lib/opportunitiesApi";
import { getScopedUser } from "@/lib/permissions";
import { combineDeals } from "@/lib/crmModel";
import { listAssignees, migrateOpportunities } from "@/lib/crmApi";
import { boardCustomFields, sortPipelines } from "./boardModel";
import { readSubAccount } from "@/lib/tenancyWrites";

/** Plain words for a Firestore error. */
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

/*
 * The three pipelines every new sub-account starts with. Same ids, names and stages as the server
 * (functions/src/lib/pipelines.js, which seeds new sub-accounts), so whichever side writes first, the documents agree
 * and two open tabs cannot create them twice.
 */
const DEFAULT_PIPELINES = [
  {
    key: "cold",
    name: "Cold Opportunities",
    is_default: true,
    stages: [
      { id: "cold_new_lead", name: "New Lead", color: "#3b82f6", probability: 10, rot_days: 7 },
      { id: "cold_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 14 },
      { id: "cold_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 14 },
      { id: "cold_closed", name: "Closed", color: "#10b981", probability: 90, rot_days: null },
    ],
  },
  {
    key: "warm",
    name: "Warm Opportunities",
    is_default: false,
    stages: [
      { id: "warm_lead_in", name: "Lead In", color: "#3b82f6", probability: 10, rot_days: 7 },
      { id: "warm_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 14 },
      { id: "warm_followup", name: "Follow Up", color: "#8b5cf6", probability: 40, rot_days: 14 },
      { id: "warm_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 21 },
      { id: "warm_closed", name: "Closed", color: "#10b981", probability: 90, rot_days: null },
    ],
  },
  {
    key: "hot",
    name: "Hot Opportunities",
    is_default: false,
    stages: [
      { id: "hot_lead_in", name: "Lead In", color: "#3b82f6", probability: 10, rot_days: 3 },
      { id: "hot_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 5 },
      { id: "hot_meeting", name: "Meeting Scheduled", color: "#8b5cf6", probability: 40, rot_days: 7 },
      { id: "hot_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 10 },
      { id: "hot_negotiation", name: "Negotiation", color: "#ec4899", probability: 80, rot_days: 10 },
      { id: "hot_closed_won", name: "Closed Won", color: "#10b981", probability: 95, rot_days: null },
    ],
  },
];

/** Default Pipeline docs for one sub-account: [{ id: `${accountId}_cold` ..., data }]. */
export function defaultPipelineDocs(accountId, agencyId) {
  const now = new Date().toISOString();
  return DEFAULT_PIPELINES.map((p) => ({
    id: `${accountId}_${p.key}`,
    data: {
      name: p.name,
      is_default: p.is_default,
      stages: normalizeStages(p.stages),
      lost_reasons: [],
      sub_account_id: accountId,
      agency_id: agencyId || null,
      created_via: "default",
      created_at: now,
      updated_at: now,
    },
  }));
}

/** Live query union (deduplicated by id). Returns unsubscribe. */
function subscribeUnion(queries, onChange, onError) {
  const parts = queries.map(() => new Map());
  const unsubs = queries.map((q, i) =>
    onSnapshot(
      q,
      (snap) => {
        parts[i] = new Map(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
        const merged = new Map();
        for (const part of parts) for (const [id, v] of part) merged.set(id, v);
        onChange([...merged.values()]);
      },
      (err) => onError?.(err)
    )
  );
  return () => unsubs.forEach((u) => u());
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
  const [seedState, setSeedState] = useState({ busy: false, error: null });
  const seedTried = useRef(false);

  useEffect(() => {
    if (!accountId) return undefined;
    setPipeState((s) => ({ ...s, status: "loading", error: null }));
    // PostgreSQL: the API lists them (and creates the three defaults on the first read).
    if (usesPgOpportunities(accountId)) {
      return pgSubscribePipelines(accountId, (list) => setPipeState({ status: "ready", list: sortPipelines(list), error: null }), (err) => {
        console.error("Pipelines failed to load:", err);
        setPipeState({ status: "error", list: [], error: err });
      });
    }
    const unsub = onSnapshot(
      query(collection(db, "Pipeline"), where("sub_account_id", "==", accountId)),
      (snap) => {
        const list = sortPipelines(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setPipeState({ status: "ready", list, error: null });

        // Only a successful server read that really returned nothing creates the defaults (never a cache miss or an error).
        if (snap.empty && !snap.metadata?.fromCache && !seedTried.current) {
          seedTried.current = true;
          setSeedState({ busy: true, error: null });
          (async () => {
            const sub = await getDoc(doc(db, "SubAccount", accountId)).then((s) => (s.exists() ? s.data() : null)).catch(() => null);
            // One batch, fixed ids: all three or none, and a second tab (or the server) writes the same documents.
            const batch = writeBatch(db);
            for (const p of defaultPipelineDocs(accountId, sub?.agency_id)) batch.set(doc(db, "Pipeline", p.id), p.data, { merge: true });
            await batch.commit();
          })()
            .then(() => setSeedState({ busy: false, error: null }))
            .catch((err) => {
              console.warn("Could not create the default pipelines:", err);
              setSeedState({ busy: false, error: err });
            });
        }
      },
      (err) => {
        console.error("Pipelines failed to load:", err);
        setPipeState({ status: "error", list: [], error: err });
      }
    );
    return unsub;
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
    if (usesPgOpportunities(accountId)) return pgSubscribeDeals({ accountId, orphans: true, onChange: setOrphans, onError: (err) => console.warn("Older opportunities without a pipeline could not be loaded:", err?.code || err) });
    const coll = collection(db, "Deal");
    const queries = [];
    for (const empty of ["", null]) {
      const base = [where("sub_account_id", "==", accountId), where("pipeline_id", "==", empty)];
      if (restricted) {
        queries.push(query(coll, ...base, where("owner_id", "==", uid)));
        queries.push(query(coll, ...base, where("follower_ids", "array-contains", uid)));
      } else {
        queries.push(query(coll, ...base));
      }
    }
    return subscribeUnion(queries, setOrphans, (err) => console.warn("Older opportunities without a pipeline could not be loaded:", err?.code || err));
  }, [accountId, activeIsDefault, restricted, uid, nonce]);

  /* ── legacy `Opportunity` docs: shown until the one-time migration moves them into Deal ── */
  const [legacy, setLegacy] = useState([]);
  const migrationTried = useRef(false);
  const loadLegacy = useCallback(async () => {
    const snap = await getDocs(query(collection(db, "Opportunity"), where("sub_account_id", "==", accountId)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }, [accountId]);
  useEffect(() => {
    // Staff limited to their own deals cannot list the old collection; the server migration covers them.
    // PostgreSQL holds no legacy Opportunity docs: the loader migrates them into deals.
    if (!accountId || restricted || usesPgOpportunities(accountId)) return undefined;
    let alive = true;
    loadLegacy()
      .then((list) => {
        if (!alive) return;
        setLegacy(list);
        if (!list.length || migrationTried.current) return;
        migrationTried.current = true;
        migrateOpportunities(accountId)
          .then(async (res) => {
            if (!res?.total || !alive) return;
            setLegacy(await loadLegacy().catch(() => []));
            if (res.migrated) toast.success(`Moved ${res.migrated} older ${res.migrated === 1 ? "opportunity" : "opportunities"} into this pipeline.`);
          })
          .catch((err) => console.warn("Opportunity migration skipped:", err?.message || err));
      })
      .catch((err) => console.warn("Older opportunities could not be loaded:", err?.code || err));
    return () => { alive = false; };
  }, [accountId, restricted, loadLegacy, nonce]);
  /** Drop legacy docs that were just migrated / deleted from the board. */
  const dropLegacy = useCallback((ids) => {
    const gone = new Set(Array.isArray(ids) ? ids : [ids]);
    setLegacy((prev) => prev.filter((o) => !gone.has(o.id)));
  }, []);

  /* ── team members + opportunity custom fields ── */
  const [assignees, setAssignees] = useState([]);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    listAssignees(accountId)
      .then((list) => { if (alive) setAssignees(Array.isArray(list) ? list : []); })
      .catch((err) => console.warn("Team members could not be loaded:", err));
    return () => { alive = false; };
  }, [accountId, nonce]);

  const [customFields, setCustomFields] = useState([]);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    // Same source as Settings > Custom Fields (CustomField docs of this sub-account), opportunity fields only.
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    scopedList("CustomField", accountId)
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
    const combined = combineDeals([...own.values()], legacy, pipelines);
    return combined.filter((d) => (d.pipeline_id ? d.pipeline_id === activePipeline.id : activeIsDefault));
  }, [dealState.list, orphans, legacy, pipelines, activePipeline, activeIsDefault]);

  const dealsReady = dealState.status === "ready" && dealState.key?.startsWith(`${accountId}:${activeId}:`);

  return {
    subAccount,
    currency: currencyFor(subAccount),
    agencyId: subAccount?.agency_id || null,
    pipelines,
    pipelinesStatus: pipeState.status,
    pipelinesError: pipeState.error,
    seeding: seedState.busy,
    seedError: seedState.error,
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
