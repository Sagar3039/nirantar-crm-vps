import { lastActivityDisplay } from "@/lib/lastActivity";
import { formatDateTimeInZone, resolveTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";

/**
 * A contact's last activity for the Contacts tables: relative ("3 hours ago"), with the full date and time in the
 * viewer's time zone - and what it was ("SMS received") - on hover. Only Contact.last_activity_at (texts, e-mail,
 * WhatsApp, calls and other conversation messages); "—" when there has been none (a new or imported contact).
 * `timeZone`: the zone the rest of the table uses (defaults to the viewer's own).
 */
export default function LastActivityCell({ contact, timeZone, emptyClassName = "text-ink-4" }) {
  const tz = resolveTimeZone(timeZone);
  const zone = timeZoneAbbr(tz);
  const d = lastActivityDisplay(contact, {
    timeZone: tz,
    formatFull: (v) => [formatDateTimeInZone(v, tz), zone].filter(Boolean).join(" "),
  });
  if (d.value === null) return <span className={emptyClassName} aria-label="No activity yet">—</span>;
  return (
    <time dateTime={new Date(d.ms).toISOString()} title={d.title} aria-label={`Last activity ${d.relative}: ${d.title}`}>
      {d.relative}
    </time>
  );
}
