/**
 * SystemSettings/platform_config for Platform Settings: loaded once for the page, saved in parts (each section writes
 * only its own fields, merged), so two sections never overwrite each other. Only platform admins may read or write the
 * document (firestore.rules); the server normalises every value again when it reads it (functions/src/agency/platform.js,
 * functions/src/support/model.js), and the agencyAuditPlatform trigger logs who changed what (updated_by).
 */
import { useCallback, useEffect, useState } from "react";
import { doc, getDoc, setDoc, deleteField } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { tenancyBackendIsPostgres, getPlatformSettings, savePlatformSettings } from "@/lib/tenancyApi";

const REF = () => doc(db, "SystemSettings", "platform_config");

/** Older versions stored these in the document (Twilio secrets in plain text among them); nothing reads them. */
export const LEGACY_KEYS = ["twilioAccountSid", "twilioAuthToken", "defaultSmsSender", "platformName", "supportEmail"];

export function usePlatformConfig() {
  const [state, setState] = useState({ loading: true, error: "", data: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: "" }));
    const load = tenancyBackendIsPostgres() ? getPlatformSettings() : getDoc(REF()).then((snap) => (snap.exists() ? snap.data() : {}));
    load
      .then((data) => { if (alive) setState({ loading: false, error: "", data: data || {} }); })
      .catch((err) => { if (alive) setState({ loading: false, error: err?.message || "Could not load the platform settings.", data: null }); });
    return () => { alive = false; };
  }, [attempt]);

  /** Writes `patch` (merged), removes the legacy fields, and keeps the page's copy in step. */
  const save = useCallback(async (patch) => {
    const removeLegacy = Object.fromEntries(LEGACY_KEYS.map((k) => [k, deleteField()]));
    const updated_at = new Date().toISOString();
    // updated_by: who saved it, for the Change History (the agencyAuditPlatform trigger).
    // On the VPS the server drops the legacy keys and stamps updated_by itself (src/admin/accounts.js).
    if (tenancyBackendIsPostgres()) await savePlatformSettings(patch);
    else await setDoc(REF(), { ...patch, ...removeLegacy, updated_at, updated_by: auth.currentUser?.uid || null }, { merge: true });
    setState((s) => {
      const next = { ...(s.data || {}), ...patch, updated_at };
      for (const k of LEGACY_KEYS) delete next[k];
      return { ...s, data: next };
    });
  }, []);

  return { ...state, save, reload: () => setAttempt((n) => n + 1) };
}
