import { useEffect, useState } from "react";
import { bulkOnVps, previewBulkMessage } from "@/lib/bulkMessagingApi";

/**
 * The server's view of a bulk selection on the VPS (POST .../bulk/preview): how many of the selected contacts can get
 * it, the skip reasons, and what the sub-account is missing (no SMS number, no WhatsApp sender, email not set up).
 * Used when the dialog does not hold every selected contact ("Select all N" of a large or filtered list) and to show a
 * brand-new sub-account's setup problem before anything is typed.
 *   selection: { contactIds, filters, total } | null (Firebase sub-accounts: null, nothing is asked)
 * -> { preview: { total, eligible, skipped, skippedBy, problem, max, too_many } | null, loading, error }
 */
export function useBulkPreview({ open = true, accountId, channel, selection }) {
  const [state, setState] = useState({ preview: null, loading: false, error: "" });
  const onVps = Boolean(accountId && selection && bulkOnVps(accountId, channel));
  const key = onVps ? JSON.stringify([accountId, channel, selection.filters || null, selection.filters ? null : selection.contactIds?.length, selection.filters ? null : selection.contactIds?.[0]]) : "";
  useEffect(() => {
    if (!open || !key) {
      setState({ preview: null, loading: false, error: "" });
      return undefined;
    }
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: "" }));
    previewBulkMessage({ accountId, channel, contactIds: selection.contactIds, filters: selection.filters })
      .then((preview) => { if (alive) setState({ preview, loading: false, error: "" }); })
      .catch((err) => { if (alive) setState({ preview: null, loading: false, error: err?.message || "Could not check the recipients." }); });
    return () => { alive = false; };
  }, [open, key]); // `key` stands for accountId / channel / selection
  return state;
}
