/**
 * "Consent history" in the contact's details panel (plan task 1.9, SMS compliance): the current SMS / WhatsApp opt-out
 * state and every STOP / START event of the contact, newest first (max 100), from
 * GET /accounts/:a/contacts/:id/consent-history on the VPS (server/src/records/contactConsent.js). Read only: the DND
 * toggles above it do not change this history (Twilio keeps a number blocked until the person replies START).
 */
import { useEffect, useState } from "react";
import { pgContactConsentHistory } from "@/lib/contactsApi";
import { consentEventLabel, consentSourceLabel, consentStatusLine } from "@/lib/consentHistory";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { cn } from "@/lib/utils";

const when = (iso) => (iso ? formatDateTime(iso) : "");

export default function ContactConsentHistory({ accountId, contactId, refreshKey = "" }) {
  const { t } = useTranslation("contacts");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!accountId || !contactId) return undefined;
    let live = true;
    pgContactConsentHistory(accountId, contactId)
      .then((r) => { if (live) { setData(r); setError(null); } })
      .catch((err) => { if (live) setError(err?.message || t("detail.consent.load_failed")); });
    return () => { live = false; };
  }, [accountId, contactId, refreshKey, t]);

  if (error) return <p className="text-[12px] text-ink-3">{error}</p>;
  if (!data) return <p className="text-[12px] text-ink-3">{t("detail.consent.loading")}</p>;

  const sourceText = (row) => {
    const s = consentSourceLabel(row);
    return t(s.key, s.values);
  };
  const statusText = (channel) => {
    const line = consentStatusLine(channel, data.current?.[channel]);
    return t(line.key, { ...line.values, date: when(line.values.date), source: line.source ? t(line.source.key, line.source.values) : "" });
  };
  const items = Array.isArray(data.items) ? data.items : [];

  return (
    <div className="space-y-3" data-testid="consent-history">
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
