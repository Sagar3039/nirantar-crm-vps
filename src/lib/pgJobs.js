/**
 * Server jobs of sub-accounts on PostgreSQL (server/src/jobs) in the Bulk Actions tray and tab: the API answers
 * BulkAction-shaped records, so the pages show them with the same normalizeAction. Live through the sub-account's
 * SSE stream (job events), with a slow poll as a fallback.
 */
import { useEffect, useState } from "react";
import { pgGetJob, pgListJobs, subscribeAccount, usesPostgres } from "@/lib/contactsApi";
import { followJob } from "@/lib/contactsWriteModel";

export { isPgJobId } from "@/lib/contactsWriteModel";

/** Like bulkActions.followBulkAction for an API job. */
export const followPgJob = (actionId, onUpdate = null) => followJob(actionId, onUpdate, { getJob: pgGetJob, subscribe: subscribeAccount });

/** Like bulkActions.watchBulkAction for an API job: onChange(record) on every change. -> stop */
export function watchPgJob(actionId, onChange) {
  const w = followJob(actionId, onChange, { getJob: pgGetJob, subscribe: subscribeAccount });
  return () => w.stop();
}

/** The sub-account's API jobs (raw records), live. Nothing (and no calls) for a Firestore sub-account. */
export function usePgJobs(accountId, { running = false, limit = 30, mine = false } = {}) {
  const enabled = Boolean(accountId) && usesPostgres(accountId);
  const [state, setState] = useState({ items: [], loading: enabled });
  useEffect(() => {
    if (!enabled) {
      setState({ items: [], loading: false });
      return undefined;
    }
    let alive = true;
    let timer = null;
    const load = () => {
      clearTimeout(timer);
      pgListJobs(accountId, { running, limit, mine })
        .then((items) => { if (alive) setState({ items, loading: false }); })
        .catch(() => { if (alive) setState((s) => ({ ...s, loading: false })); })
        .finally(() => { if (alive) timer = setTimeout(load, 15000); });
    };
    load();
    let debounce = null;
    const off = subscribeAccount(accountId, (ev) => {
      if (ev.type !== "resync" && ev.entity_type !== "job") return;
      clearTimeout(debounce);
      debounce = setTimeout(load, 300);
    });
    return () => { alive = false; clearTimeout(timer); clearTimeout(debounce); off(); };
  }, [enabled, accountId, running, limit, mine]);
  return state;
}
