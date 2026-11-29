/**
 * AI assist status for a sub-account (docs/vps/AI_ASSIST.md). Off unless VITE_AI_ASSIST=on (+ VITE_CRM_API_URL).
 *   flag       the build flag is on (otherwise every AI button stays hidden)
 *   status     GET /v1/accounts/:a/ai-assist (configured, enabled, plan, settings, can_manage)
 *   reason     why the buttons are greyed out (null when they work)
 */
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { aiAssistEnabled, unavailableReason } from "@/lib/aiAssistModel";
import { cachedAiStatus, getAiStatus, onAiStatus } from "@/lib/aiAssistApi";

export const aiAssistFlag = () => aiAssistEnabled(import.meta.env || {});

export function useAiAccountId(accountId) {
  const params = useParams();
  return accountId || params?.accountId || null;
}

export function useAiAssistStatus(accountIdProp) {
  const accountId = useAiAccountId(accountIdProp);
  const flag = aiAssistFlag();
  const [status, setStatus] = useState(() => (flag && accountId ? cachedAiStatus(accountId) : null));
  useEffect(() => {
    if (!flag || !accountId) return undefined;
    let alive = true;
    setStatus(cachedAiStatus(accountId));
    getAiStatus(accountId)
      .then((s) => { if (alive) setStatus(s); })
      .catch((err) => { if (alive) setStatus({ configured: true, enabled: true, plan: { included: true }, available: false, error: err?.message || "AI is unavailable right now." }); });
    const off = onAiStatus((a, v) => { if (alive && a === accountId) setStatus(v); });
    return () => { alive = false; off(); };
  }, [flag, accountId]);
  const reason = status?.error || unavailableReason(status);
  return { flag, accountId, status, reason, available: Boolean(status?.available) && !reason };
}
