/**
 * Full-screen notice while a sub-account is in a cutover write freeze (runtime backend config `frozenAccounts`,
 * src/lib/backendEnv.js, docs/vps/CUTOVER.md). Covers /account/<id>/... only; nothing can be changed underneath it,
 * so nobody writes to the old backend during the move. Lifted automatically by the next config refresh.
 */
import React, { useEffect, useState } from "react";
import { frozenAccount, onBackendConfig } from "@/lib/backendEnv";

const accountInPath = () => (/^\/account\/([^/?#]+)/.exec(window.location.pathname) || [])[1] || null;

export default function CutoverFreezeNotice() {
  const [frozen, setFrozen] = useState(() => frozenAccount(accountInPath()));
  useEffect(() => {
    const check = () => setFrozen(frozenAccount(accountInPath()));
    const t = setInterval(check, 1000); // follows in-app navigation without hooking into the router
    const off = onBackendConfig(check);
    return () => { clearInterval(t); off(); };
  }, []);
  if (!frozen) return null;
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="cutover-title"
      style={{ position: "fixed", inset: 0, zIndex: 2147483000, background: "rgba(15,23,42,0.72)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ maxWidth: 420, width: "100%", background: "#fff", color: "#0f172a", borderRadius: 12, padding: 24, boxShadow: "0 20px 50px rgba(0,0,0,0.3)", fontFamily: "inherit" }}>
        <h2 id="cutover-title" style={{ margin: "0 0 8px", fontSize: 18, fontWeight: 600 }}>This sub-account is moving to new servers</h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: "#334155" }}>
          Changes are paused for a few minutes so nothing is lost. This page opens again on its own when the move is finished.
        </p>
      </div>
    </div>
  );
}
