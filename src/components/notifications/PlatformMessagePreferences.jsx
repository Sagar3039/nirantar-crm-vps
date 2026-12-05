import { useEffect, useMemo, useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/app/kit";
import { getNotificationPrefs, platformMessagesOn, saveNotificationPrefs } from "@/lib/platformEventsApi";

/**
 * "Messages from Inasuitcase": which platform messages (System workflows, broadcasts) a person gets by email and in
 * the app. Account, billing and maintenance messages can't be turned off. Newsletter emails also carry an unsubscribe
 * link that turns the newsletter email switch off.
 */
export default function PlatformMessagePreferences({ className, api = null }) {
  const io = useMemo(() => api || { get: getNotificationPrefs, save: saveNotificationPrefs, enabled: platformMessagesOn() }, [api]);
  const [cats, setCats] = useState(null);
  useEffect(() => {
    if (!io.enabled) return undefined;
    let alive = true;
    io.get().then((r) => { if (alive) setCats(r.categories || []); }).catch(() => { if (alive) setCats([]); });
    return () => { alive = false; };
  }, [io]);
  if (!io.enabled || !cats?.length) return null;

  const flip = async (id, key, value) => {
    const next = cats.map((c) => (c.id === id ? { ...c, [key]: value } : c));
    setCats(next);
    const prefs = Object.fromEntries(next.filter((c) => !c.locked).map((c) => [c.id, { email: c.email, in_app: c.in_app }]));
    try {
      await io.save(prefs);
    } catch (err) {
      setCats(cats);
      toast.error(err?.message || "Could not save. Try again.");
    }
  };

  return (
    <Section title="Platform messages" description="Announcements and updates from the platform. Account, billing and maintenance messages are always sent." className={className}>
      <table className="w-full text-[13px]" aria-label="Platform message preferences">
        <thead><tr className="text-left text-[12px] text-ink-3"><th className="py-1.5 font-medium">Topic</th><th className="py-1.5 text-center font-medium">Email</th><th className="py-1.5 text-center font-medium">In the app</th></tr></thead>
        <tbody>
          {cats.map((c) => (
            <tr key={c.id} className="border-t border-line text-ink-2">
              <td className="py-2">
                <span className="flex items-center gap-1.5">{c.label}{c.locked && <><Lock aria-hidden="true" className="h-3 w-3 text-ink-4" /><span className="sr-only">(always on)</span></>}</span>
              </td>
              <td className="py-2 text-center"><Switch checked={c.email} disabled={c.locked} onCheckedChange={(v) => flip(c.id, "email", v)} aria-label={`${c.label} by email`} /></td>
              <td className="py-2 text-center"><Switch checked={c.in_app} disabled={c.locked} onCheckedChange={(v) => flip(c.id, "in_app", v)} aria-label={`${c.label} in the app`} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}
