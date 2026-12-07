import { useEffect, useMemo, useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/app/kit";
import { getNotificationPrefs, platformMessagesOn, saveNotificationPrefs } from "@/lib/platformEventsApi";
import { useTranslation } from "@/i18n/react";

/**
 * "Messages from Inasuitcase": which platform messages (System workflows, broadcasts) a person gets by email and in
 * the app. Account, billing and maintenance messages can't be turned off. Newsletter emails also carry an unsubscribe
 * link that turns the newsletter email switch off.
 */
export default function PlatformMessagePreferences({ className, api = null }) {
  const { t } = useTranslation("notifications");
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
      toast.error(err?.message || t("platform.save_failed"));
    }
  };

  return (
    <Section title={t("platform.title")} description={t("platform.description")} className={className}>
      <table className="w-full text-[13px]" aria-label={t("platform.table_label")}>
        <thead><tr className="text-left text-[12px] text-ink-3"><th className="py-1.5 font-medium">{t("platform.topic")}</th><th className="py-1.5 text-center font-medium">{t("platform.email")}</th><th className="py-1.5 text-center font-medium">{t("platform.in_app")}</th></tr></thead>
        <tbody>
          {cats.map((c) => (
            <tr key={c.id} className="border-t border-line text-ink-2">
              <td className="py-2">
                <span className="flex items-center gap-1.5">{c.label}{c.locked && <><Lock aria-hidden="true" className="h-3 w-3 text-ink-4" /><span className="sr-only">{t("platform.always_on_sr")}</span></>}</span>
              </td>
              <td className="py-2 text-center"><Switch checked={c.email} disabled={c.locked} onCheckedChange={(v) => flip(c.id, "email", v)} aria-label={t("platform.by_email", { topic: c.label })} /></td>
              <td className="py-2 text-center"><Switch checked={c.in_app} disabled={c.locked} onCheckedChange={(v) => flip(c.id, "in_app", v)} aria-label={t("platform.in_app_for", { topic: c.label })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}
