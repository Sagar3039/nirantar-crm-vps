import { useCallback, useEffect, useState } from "react";
import { loadAgencyDoc, saveAgencyFields } from "@/lib/agencyApi";

/**
 * Loads one top-level field of Agency/{agencyId}, keeps a local draft, and saves it back.
 * `saved` is the last value read from / written to Firestore, so Discard can restore it.
 */
export default function useAgencyField(agencyId, field, fallback) {
  const [saved, setSaved] = useState(fallback);
  const [draft, setDraft] = useState(fallback);
  const [agency, setAgency] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    if (!agencyId) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const a = await loadAgencyDoc(agencyId);
      setAgency(a);
      const v = a?.[field] ?? fallback;
      setSaved(v);
      setDraft(v);
    } catch (err) {
      setError(err.message || "Could not load agency settings.");
    } finally {
      setLoading(false);
    }
  }, [agencyId, field]);

  useEffect(() => { reload(); }, [reload]);

  /** Saves `value` (or the current draft). Throws on failure so the caller can toast the real error. */
  const save = useCallback(async (value) => {
    const next = value === undefined ? draft : value;
    setSaving(true);
    try {
      await saveAgencyFields(agencyId, { [field]: next });
      setSaved(next);
      setDraft(next);
      return next;
    } finally {
      setSaving(false);
    }
  }, [agencyId, field, draft]);

  const reset = useCallback(() => setDraft(saved), [saved]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  return { agency, saved, draft, setDraft, save, reset, dirty, loading, saving, error, reload };
}
