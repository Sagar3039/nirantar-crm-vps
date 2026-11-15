import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Section, Field } from "@/components/app/kit";
import { toast } from "sonner";
import { loadSubAccount, saveSubAccountFields, errorText } from "./api";

const MAX = 20000;
const EMPTY = { head_html: "", body_html: "" };

/**
 * Tracking code (Google Analytics, Meta Pixel, etc.) stored as SubAccount.external_tracking
 * { head_html, body_html, updated_at }. sitesPublic /page returns it for custom-domain requests and
 * PublicSitePage adds head_html to <head> and body_html at the start of <body>. It is deliberately NOT added on
 * pages served from the app's own origin (/s/, /f/, /book/): agency-supplied script must not run next to the CRM.
 */
export default function ExternalTracking({ accountId, canEdit }) {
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
        const t = { head_html: acc?.external_tracking?.head_html || "", body_html: acc?.external_tracking?.body_html || "" };
        setForm(t);
        setSaved(t);
        setUpdatedAt(acc?.external_tracking?.updated_at || null);
      })
      .catch((err) => toast.error(errorText(err, "Could not load tracking code.")))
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
      toast.success("Tracking code saved");
    } catch (err) {
      toast.error(errorText(err, "Could not save tracking code."));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  return (
    <Section
      title="Tracking Code"
      description="Added to every page of the sites and funnels published on this sub-account's connected custom domains (not on the app's own preview links, forms or booking pages). Only paste code from providers you trust: it runs in your visitors' browsers."
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Head code" hint={`Placed inside <head>. ${form.head_html.length.toLocaleString()} / ${MAX.toLocaleString()} characters.`} error={form.head_html.length > MAX ? "Shorten this code." : null}>
          <Textarea
            rows={8}
            value={form.head_html}
            onChange={(e) => setForm((f) => ({ ...f, head_html: e.target.value }))}
            placeholder={"<!-- Google tag (gtag.js) -->\n<script async src=\"https://www.googletagmanager.com/gtag/js?id=G-XXXX\"></script>"}
            className="font-mono text-[12.5px]"
            spellCheck={false}
            disabled={!canEdit}
          />
        </Field>
        <Field label="Body code" hint={`Placed right after <body>, e.g. a <noscript> pixel. ${form.body_html.length.toLocaleString()} / ${MAX.toLocaleString()} characters.`} error={form.body_html.length > MAX ? "Shorten this code." : null}>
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
          <p className="text-[12px] text-ink-3">{updatedAt ? `Last saved ${new Date(updatedAt).toLocaleString()}` : "Not saved yet"}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={!dirty || saving} onClick={() => setForm(saved)}>Discard</Button>
            <Button type="submit" size="sm" disabled={!canEdit || !dirty || saving || tooLong}>
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {saving ? "Saving…" : "Save Code"}
            </Button>
          </div>
        </div>
      </form>
    </Section>
  );
}
