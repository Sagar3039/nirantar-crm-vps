import { lastActivityDisplay } from "@/lib/lastActivity";
import { formatDateTimeInZone, resolveTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatRelative } from "@/i18n/format";

const DAY = 24 * 3600 * 1000;

/**
 * A contact's last activity for the Contacts tables: relative ("3 hours ago"), with the full date and time in the
 * viewer's time zone - and what it was ("SMS received") - on hover. Only Contact.last_activity_at (texts, e-mail,
 * WhatsApp, calls and other conversation messages); "—" when there has been none (a new or imported contact).
 * `timeZone`: the zone the rest of the table uses (defaults to the viewer's own).
 * In another interface language the relative time, the date and the kind of activity follow it (src/i18n/format.js);
 * the time zone stays the table's.
 */
export default function LastActivityCell({ contact, timeZone, emptyClassName = "text-ink-4" }) {
  const { t, i18n } = useTranslation("contacts");
  const lng = i18n.resolvedLanguage || i18n.language || "en";
  const tz = resolveTimeZone(timeZone);
  const zone = timeZoneAbbr(tz);
  const english = lng === "en";
  const shown = lastActivityDisplay(contact, {
    timeZone: tz,
    formatFull: (v) => [formatDateTimeInZone(v, tz), zone].filter(Boolean).join(" "),
  });
  const d = english || shown.value === null ? shown : {
    ...shown,
    relative: Date.now() - shown.ms < 30 * DAY
      ? formatRelative(shown.ms, { locale: lng })
      : formatDate(shown.ms, { locale: lng, timeZone: tz, month: "short", day: "numeric", year: "numeric" }),
    title: [
      [formatDateTimeInZone(shown.value, tz, { locale: lng }), zone].filter(Boolean).join(" "),
      shown.type ? t(`list.activity_types.${shown.type}`, { defaultValue: shown.typeLabel }) : shown.typeLabel,
    ].filter(Boolean).join(" · "),
  };
  if (d.value === null) return <span className={emptyClassName} aria-label={t("list.activity.none")}>—</span>;
  return (
    <time dateTime={new Date(d.ms).toISOString()} title={d.title} aria-label={t("list.activity.label", { relative: d.relative, title: d.title })}>
      {d.relative}
    </time>
  );
}
