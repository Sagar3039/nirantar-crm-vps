/**
 * The records some contact filters choose from (src/lib/smartListFilter.js `lookup` fields): pipelines and their
 * stages, workflows, membership offers and courses. Loaded once per sub-account, only when `enabled` (the filter
 * drawer or the smart list editor is open). A part that fails to load just offers no choices.
 */
import { useEffect, useState } from "react";
import { vpsList } from "@/lib/vpsRecords";
import { pgListJobs } from "@/lib/contactsApi";

const cache = new Map();
/** The choices are loaded again next time (a new import was just opened from Bulk Actions). */
export const forgetFilterLookups = (accountId) => cache.delete(accountId);
const safe = (p) => p.then((r) => r || [], () => []);

export function useFilterLookups(accountId, enabled = true) {
  const [lookups, setLookups] = useState(() => cache.get(accountId) || {});
  useEffect(() => {
    if (!accountId || !enabled) return undefined;
    if (cache.has(accountId)) { setLookups(cache.get(accountId)); return undefined; }
    let live = true;
    Promise.all([
      safe(vpsList(accountId, "Pipeline")),
      safe(vpsList(accountId, "Automation")),
      safe(vpsList(accountId, "Offer")),
      safe(vpsList(accountId, "Course")),
      safe(pgListJobs(accountId, { limit: 100, types: ["contacts_import", "hubspot_import"] })),
    ]).then(([pipelines, workflows, offers, courses, imports]) => {
      const byName = (a, b) => String(a.name || a.title || "").localeCompare(String(b.name || b.title || ""));
      const out = {
        pipelines: pipelines.map((p) => ({ ...p, stages: [...(p.stages || [])].sort((a, b) => (a.order || 0) - (b.order || 0)) })).sort(byName),
        workflows: workflows.filter((w) => !w.deleted_at).sort(byName),
        offers: offers.filter((o) => o.status !== "archived").sort(byName),
        courses: courses.sort(byName),
        imports,
      };
      cache.set(accountId, out);
      if (live) setLookups(out);
    });
    return () => { live = false; };
  }, [accountId, enabled]);
  return lookups;
}
