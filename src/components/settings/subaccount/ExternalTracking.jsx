import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Section, Field } from "@/components/app/kit";
import { toast } from "sonner";
import { loadSubAccount, saveSubAccountFields, errorText } from "./api";
import { useTranslation } from "@/i18n/react";
import { formatNumber, formatDateTime } from "@/i18n/format";

const MAX = 20000;
const EMPTY = { head_html: "", body_html: "" };

/**
 * Tracking code (Google Analytics, Meta Pixel, etc.) stored as SubAccount.external_tracking
 * { head_html, body_html, updated_at }. sitesPublic /page returns it for custom-domain requests and
 * PublicSitePage adds head_html to <head> and body_html at the start of <body>. It is deliberately NOT added on
 * pages served from the app's own origin (/s/, /f/, /book/): agency-supplied script must not run next to the CRM.
 */
export default function ExternalTracking({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const [form, setForm] = useState(EMPTY);
  const [saved, setSaved] = useState(EMPTY);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadSubAccount(accountId)
      .then((acc) => {
        if (cancelled) return;
        const code = { head_html: acc?.external_tracking?.head_html || "", body_html: acc?.external_tracking?.body_html || "" };
        setForm(code);
        setSaved(code);
        setUpdatedAt(acc?.external_tracking?.updated_at || null);
      })
      .catch((err) => toast.error(errorText(err, t("tracking.load_failed"))))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [accountId]);

  const dirty = form.head_html !== saved.head_html || form.body_html !== saved.body_html;
  const tooLong = form.head_html.length > MAX || form.body_html.length > MAX;

  const save = async (e) => {
    e.preventDefault();
    if (tooLong) return;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      await saveSubAccountFields(accountId, { external_tracking: { ...form, updated_at: now } });
      setSaved(form);
      setUpdatedAt(now);
      toast.success(t("tracking.saved"));
    } catch (err) {
      toast.error(errorText(err, t("tracking.save_failed")));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Section title={t("tracking.title")} description={t("tracking.description")}>
        <SkeletonGroup label={t("common:status.loading")} className="space-y-4">
          <div className="space-y-2"><Skeleton className="h-2.5 w-32" /><Skeleton className="h-44 w-full rounded-lg" /></div>
          <div className="space-y-2"><Skeleton className="h-2.5 w-32" /><Skeleton className="h-36 w-full rounded-lg" /></div>
        </SkeletonGroup>
      </Section>
    );
  }

  return (
    <Section
      title={t("tracking.title")}
      description={t("tracking.description")}
    >
      <form onSubmit={save} className="space-y-4">
        <Field label={t("tracking.head_label")} hint={t("tracking.head_hint", { used: formatNumber(form.head_html.length), max: formatNumber(MAX) })} error={form.head_html.length > MAX ? t("tracking.too_long") : null}>
          <Textarea
            rows={8}
            value={form.head_html}
            onChange={(e) => setForm((f) => ({ ...f, head_html: e.target.value }))}
            placeholder={/* i18n-ignore */ "<!-- Google tag (gtag.js) -->\n<script async src=\"https://www.googletagmanager.com/gtag/js?id=G-XXXX\"></script>"}
            className="font-mono text-[12.5px]"
            spellCheck={false}
            disabled={!canEdit}
          />
        </Field>
        <Field label={t("tracking.body_label")} hint={t("tracking.body_hint", { used: formatNumber(form.body_html.length), max: formatNumber(MAX) })} error={form.body_html.length > MAX ? t("tracking.too_long") : null}>
          <Textarea
            rows={6}
            value={form.body_html}
            onChange={(e) => setForm((f) => ({ ...f, body_html: e.target.value }))}
            className="font-mono text-[12.5px]"
            spellCheck={false}
            disabled={!canEdit}
          />
        </Field>
        <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-[12px] text-ink-3">{updatedAt ? t("tracking.last_saved", { when: formatDateTime(updatedAt) }) : t("tracking.not_saved")}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={!dirty || saving} onClick={() => setForm(saved)}>{t("tracking.discard")}</Button>
            <Button type="submit" size="sm" disabled={!canEdit || !dirty || saving || tooLong}>
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {saving ? t("common:status.saving") : t("tracking.save")}
            </Button>
          </div>
        </div>
      </form>
    </Section>
  );
}
