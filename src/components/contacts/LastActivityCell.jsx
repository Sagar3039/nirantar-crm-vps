import { lastActivityDisplay, formatRelativeTime, toMillis } from "@/lib/lastActivity";
import { formatDateTimeInZone, resolveTimeZone, timeZoneAbbr } from "@/lib/localeDefaults";

/**
 * A contact's last activity for the Contacts tables: relative ("3 hours ago"), with the full date and time in the
 * viewer's time zone - and what it was ("SMS received") - on hover. Falls back to contact updated/created time
 * if no separate interaction activity has been logged yet, and "—" if completely absent.
 * `timeZone`: the zone the rest of the table uses (defaults to the viewer's own).
 */
export default function LastActivityCell({ contact, timeZone, emptyClassName = "text-ink-4" }) {
  const tz = resolveTimeZone(timeZone);
  const zone = timeZoneAbbr(tz);
  const d = lastActivityDisplay(contact, {
    timeZone: tz,
    formatFull: (v) => [formatDateTimeInZone(v, tz), zone].filter(Boolean).join(" "),
  });
  if (d.value === null) {
    const fallback = contact?.updated_at || contact?.updated_date || contact?.created_date || contact?.created_at || contact?.createdAt;
    if (fallback) {
      const fbMs = toMillis(fallback);
      if (fbMs !== null) {
        const fbRel = formatRelativeTime(fallback, { timeZone: tz });
        if (fbRel) {
          const fbFull = [formatDateTimeInZone(fallback, tz), zone].filter(Boolean).join(" ");
          const fbType = (contact?.updated_at || contact?.updated_date) ? "Contact updated" : "Contact created";
          return (
            <time dateTime={new Date(fbMs).toISOString()} title={`${fbFull} · ${fbType}`} aria-label={`Last activity ${fbRel}: ${fbType}`}>
              {fbRel}
            </time>
          );
        }
      }
    }
    return <span className={emptyClassName} aria-label="No activity yet">—</span>;
  }
  return (
    <time dateTime={new Date(d.ms).toISOString()} title={d.title} aria-label={`Last activity ${d.relative}: ${d.title}`}>
      {d.relative}
    </time>
  );
}
