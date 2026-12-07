/**
 * /help-desk/contact - the support web form for people who cannot get into the app (no sign-in). The e-mail must be the
 * one of an Inasuitcase login whose plan includes support cases; the answer goes to that address and to the app.
 * server/src/support/deskApi.js POST /v1/public/support/web-form (honeypot, per-IP and per-e-mail daily limits).
 */
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BRAND } from "@/lib/brand";
import { HELP_CENTER_PATH } from "@/lib/helpCenterModel";
import { MODULES, MODULE_LABELS, SEVERITIES, SEVERITY_LABELS } from "@/lib/supportDeskModel";
import { sendWebForm } from "@/lib/supportPublicApi";
import { useTranslation } from "@/i18n/react";

const EMPTY = { name: "", email: "", subject: "", module: "", severity: "", message: "", environment: "", website: "" };

function Label({ htmlFor, children, hint }) {
  return (
    <label htmlFor={htmlFor} className="block text-[13px] font-medium text-ink-2">
      {children}
      {hint && <span className="ml-1 font-normal text-ink-4">{hint}</span>}
    </label>
  );
}

export default function HelpDeskContact() {
  // The CRM's own support desk (its readers are Inasuitcase users): the CRM's language rule (docs/vps/I18N.md).
  const { t } = useTranslation("public");
  const [form, setForm] = useState(EMPTY);
  const [state, setState] = useState({ sending: false, error: "", done: null });
  useEffect(() => { document.title = t("desk.contact.title", { brand: BRAND.name }); }, [t]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (state.sending) return;
    if (!form.email.trim() || form.subject.trim().length < 3 || form.message.trim().length < 2) {
      setState((s) => ({ ...s, error: t("desk.contact.missing") }));
      return;
    }
    setState({ sending: true, error: "", done: null });
    try {
      const payload = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ""));
      const r = await sendWebForm(payload);
      setState({ sending: false, error: "", done: r });
    } catch (err) {
      setState({ sending: false, error: err.message, done: null });
    }
  };

  const done = state.done;
  return (
    <div className="min-h-screen bg-canvas px-4 py-10 text-ink">
      <main className="mx-auto max-w-[640px]">
        <section className="panel px-5 py-8 sm:px-8">
          {done?.ok && done.number ? (
            <div className="text-center" role="status">
              <CheckCircle2 aria-hidden="true" className="mx-auto h-7 w-7 text-emerald-300" />
              <h1 className="mt-3 text-[20px] font-semibold">{t("desk.contact.sent_title")}</h1>
              <p className="mt-2 text-[13.5px] text-ink-3">{t("desk.contact.sent_body", { number: done.number })}</p>
            </div>
          ) : done?.ok ? (
            <div className="text-center" role="status">
              <h1 className="text-[20px] font-semibold">{t("desk.contact.thanks_title")}</h1>
              <p className="mt-2 text-[13.5px] text-ink-3">{t("desk.contact.thanks_body")}</p>
            </div>
          ) : done?.upgrade ? (
            <div className="text-center" role="status">
              <h1 className="text-[20px] font-semibold">{t("desk.contact.upgrade_title")}</h1>
              <p className="mt-2 text-[13.5px] text-ink-3">
                {t("desk.contact.upgrade_body", { brand: BRAND.name })}
              </p>
              <div className="mt-5 flex justify-center gap-2">
                <Button asChild variant="outline"><a href={HELP_CENTER_PATH}>{t("desk.contact.browse")}</a></Button>
                <Button onClick={() => setState({ sending: false, error: "", done: null })}>{t("desk.contact.try_another")}</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} noValidate aria-label={t("desk.contact.form_label")}>
              <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em]">{t("desk.contact.title", { brand: BRAND.name })}</h1>
              <p className="mt-1 text-[13.5px] text-ink-3">
                {t("desk.contact.intro")}
              </p>
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="hd-name">{t("desk.contact.name")}</Label><Input id="hd-name" autoComplete="name" value={form.name} onChange={set("name")} maxLength={120} /></div>
                <div className="space-y-1.5"><Label htmlFor="hd-email">{t("desk.contact.email")}</Label><Input id="hd-email" type="email" autoComplete="email" required value={form.email} onChange={set("email")} maxLength={200} /></div>
              </div>
              <div className="mt-4 space-y-1.5"><Label htmlFor="hd-subject">{t("desk.contact.subject")}</Label><Input id="hd-subject" required value={form.subject} onChange={set("subject")} maxLength={150} /></div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="hd-module" hint={t("desk.contact.optional")}>{t("desk.contact.module", { brand: BRAND.name })}</Label>
                  <select id="hd-module" className="h-9 w-full rounded-md border border-line bg-surface-1 px-2 text-[13px]" value={form.module} onChange={set("module")}>
                    <option value="">{t("desk.contact.module_unsure")}</option>
                    {MODULES.map((m) => <option key={m} value={m}>{MODULE_LABELS[m]}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="hd-severity" hint={t("desk.contact.optional")}>{t("desk.contact.severity")}</Label>
                  <select id="hd-severity" className="h-9 w-full rounded-md border border-line bg-surface-1 px-2 text-[13px]" value={form.severity} onChange={set("severity")}>
                    <option value="">{t("desk.contact.severity_unsure")}</option>
                    {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABELS[s]}</option>)}
                  </select>
                </div>
              </div>
              <div className="mt-4 space-y-1.5"><Label htmlFor="hd-message">{t("desk.contact.message")}</Label><Textarea id="hd-message" rows={6} required value={form.message} onChange={set("message")} maxLength={5000} /></div>
              <div className="mt-4 space-y-1.5"><Label htmlFor="hd-env" hint={t("desk.contact.optional")}>{t("desk.contact.environment")}</Label><Input id="hd-env" value={form.environment} onChange={set("environment")} maxLength={300} placeholder={t("desk.contact.environment_placeholder")} /></div>
              <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                <label htmlFor="hd-website">{t("desk.contact.website")}</label>
                <input id="hd-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} />
              </div>
              {state.error && <p role="alert" className="mt-4 text-[13px] text-red-300">{state.error}</p>}
              <Button type="submit" className="mt-6 w-full" disabled={state.sending}>{state.sending && <Loader2 aria-hidden="true" className="animate-spin" />} {t("desk.contact.submit")}</Button>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
