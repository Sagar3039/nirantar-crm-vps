/**
 * "Consent history" in the contact's details panel (plan task 1.9, SMS compliance): the current SMS / WhatsApp opt-out
 * state and every STOP / START event of the contact, newest first (max 100), from
 * GET /accounts/:a/contacts/:id/consent-history on the VPS (server/src/records/contactConsent.js). Read only: the DND
 * toggles above it do not change this history (Twilio keeps a number blocked until the person replies START).
 * When auto-DND turned SMS off (texts to the number failed as unreachable / unknown several times in a row,
 * server/src/conversations/smsHygiene.js), a banner says so with "Turn SMS back on" (POST .../sms-auto-dnd/undo).
 */
import { useEffect, useState } from "react";
import { pgContactConsentHistory, pgUndoSmsAutoDnd } from "@/lib/contactsApi";
import { Button } from "@/components/ui/button";
import { SkeletonLines } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { consentEventLabel, consentSourceLabel, consentStatusLine } from "@/lib/consentHistory";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { cn } from "@/lib/utils";

const when = (iso) => (iso ? formatDateTime(iso) : "");

export default function ContactConsentHistory({ accountId, contactId, refreshKey = "", onSmsBackOn }) {
  const { t } = useTranslation("contacts");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [undoing, setUndoing] = useState(false);

  useEffect(() => {
    if (!accountId || !contactId) return undefined;
    let live = true;
    pgContactConsentHistory(accountId, contactId)
      .then((r) => { if (live) { setData(r); setError(null); } })
      .catch((err) => { if (live) setError(err?.message || t("detail.consent.load_failed")); });
    return () => { live = false; };
  }, [accountId, contactId, refreshKey, reload, t]);

  if (error) return <p className="text-[12px] text-ink-3">{error}</p>;
  if (!data) return <SkeletonLines lines={3} label={t("detail.consent.loading")} />;

  const sourceText = (row) => {
    const s = consentSourceLabel(row);
    return t(s.key, s.values);
  };
  const statusText = (channel) => {
    const line = consentStatusLine(channel, data.current?.[channel]);
    return t(line.key, { ...line.values, date: when(line.values.date), source: line.source ? t(line.source.key, line.source.values) : "" });
  };
  const items = Array.isArray(data.items) ? data.items : [];
  const auto = data.auto_dnd;
  const undoAuto = async () => {
    setUndoing(true);
    try {
      await pgUndoSmsAutoDnd(accountId, contactId);
      toast.success(t("detail.consent.auto_dnd.undone"));
      onSmsBackOn?.();
      setReload((n) => n + 1);
    } catch (err) {
      toast.error(err?.message || t("detail.consent.auto_dnd.undo_failed"));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="consent-history">
      {auto && (
        <div role="status" data-testid="sms-auto-dnd" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
          <p className="text-[12.5px] font-medium text-ink">{t("detail.consent.auto_dnd.title")}</p>
          <p className="text-[12px] text-ink-2">{t("detail.consent.auto_dnd.body", { count: Number(auto.count) || 0, code: auto.code || "", date: when(auto.at) })}</p>
          <Button type="button" size="sm" variant="outline" onClick={undoAuto} disabled={undoing}>{t("detail.consent.auto_dnd.undo")}</Button>
        </div>
      )}
      <ul className="space-y-1">
        {["sms", "whatsapp"].map((channel) => (
          <li key={channel} className={cn("text-[12.5px]", data.current?.[channel]?.opted_out ? "font-medium text-red-400" : "text-ink-2")}>
            {statusText(channel)}
          </li>
        ))}
      </ul>
      {items.length === 0 ? (
        <p className="text-[12px] text-ink-3">{t("detail.consent.empty")}</p>
      ) : (
        <ol className="space-y-2 border-t border-line pt-3" aria-label={t("detail.consent.events")}>
          {items.map((e) => (
            <li key={e.id} className="rounded-lg border border-line bg-surface-2 px-2.5 py-2" data-testid="consent-event">
              <div className="flex items-baseline justify-between gap-2">
                <span className={cn("text-[12.5px] font-medium", e.keyword === "stop" ? "text-red-400" : "text-ink")}>
                  {t(consentEventLabel(e.keyword))} · {e.channel === "whatsapp" ? t("detail.consent.channel_whatsapp") : t("detail.consent.channel_sms")}
                </span>
                <time dateTime={e.created_at} className="shrink-0 text-[11.5px] text-ink-4">{when(e.created_at)}</time>
              </div>
              <p className="mt-0.5 text-[12px] text-ink-3">{sourceText(e)}</p>
              {e.sender && <p className="text-[11.5px] text-ink-4">{t("detail.consent.via_number", { number: e.sender })}</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
