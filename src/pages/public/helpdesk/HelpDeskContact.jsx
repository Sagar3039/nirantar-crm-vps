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
import { HELP_CENTER_URL } from "@/lib/helpCenter";
import { MODULES, MODULE_LABELS, SEVERITIES, SEVERITY_LABELS } from "@/lib/supportDeskModel";
import { sendWebForm } from "@/lib/supportPublicApi";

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
  const [form, setForm] = useState(EMPTY);
  const [state, setState] = useState({ sending: false, error: "", done: null });
  useEffect(() => { document.title = `Contact ${BRAND.name} Support`; }, []);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (state.sending) return;
    if (!form.email.trim() || form.subject.trim().length < 3 || form.message.trim().length < 2) {
      setState((s) => ({ ...s, error: "Fill in your e-mail, a subject and what happened." }));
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
              <h1 className="mt-3 text-[20px] font-semibold">We got your request</h1>
              <p className="mt-2 text-[13.5px] text-ink-3">Your case #{done.number} is with our team. We e-mailed you the details; reply to that e-mail to add anything.</p>
            </div>
          ) : done?.ok ? (
            <div className="text-center" role="status">
              <h1 className="text-[20px] font-semibold">Thank you</h1>
              <p className="mt-2 text-[13.5px] text-ink-3">We received your message.</p>
            </div>
          ) : done?.upgrade ? (
            <div className="text-center" role="status">
              <h1 className="text-[20px] font-semibold">Support cases come with Gold and Platinum</h1>
              <p className="mt-2 text-[13.5px] text-ink-3">
                We could not find a plan with support cases for this e-mail. Use the e-mail of your {BRAND.name} login, ask your agency about its plan, or find answers in our help articles.
              </p>
              <div className="mt-5 flex justify-center gap-2">
                <Button asChild variant="outline"><a href={HELP_CENTER_URL} target="_blank" rel="noopener noreferrer">Browse Help Articles</a></Button>
                <Button onClick={() => setState({ sending: false, error: "", done: null })}>Try Another E-mail</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} noValidate aria-label="Contact support">
              <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em]">Contact {BRAND.name} Support</h1>
              <p className="mt-1 text-[13.5px] text-ink-3">
                Can you sign in? Then use Customer Support inside the app: it is faster and shows us your account. This form is for when you cannot get in.
              </p>
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="hd-name">Your name</Label><Input id="hd-name" autoComplete="name" value={form.name} onChange={set("name")} maxLength={120} /></div>
                <div className="space-y-1.5"><Label htmlFor="hd-email">E-mail of your login</Label><Input id="hd-email" type="email" autoComplete="email" required value={form.email} onChange={set("email")} maxLength={200} /></div>
              </div>
              <div className="mt-4 space-y-1.5"><Label htmlFor="hd-subject">Subject</Label><Input id="hd-subject" required value={form.subject} onChange={set("subject")} maxLength={150} /></div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="hd-module" hint="(optional)">Which part of {BRAND.name}?</Label>
                  <select id="hd-module" className="h-9 w-full rounded-md border border-line bg-surface-1 px-2 text-[13px]" value={form.module} onChange={set("module")}>
                    <option value="">Not sure</option>
                    {MODULES.map((m) => <option key={m} value={m}>{MODULE_LABELS[m]}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="hd-severity" hint="(optional)">How much does it block you?</Label>
                  <select id="hd-severity" className="h-9 w-full rounded-md border border-line bg-surface-1 px-2 text-[13px]" value={form.severity} onChange={set("severity")}>
                    <option value="">Let the team decide</option>
                    {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABELS[s]}</option>)}
                  </select>
                </div>
              </div>
              <div className="mt-4 space-y-1.5"><Label htmlFor="hd-message">What happened?</Label><Textarea id="hd-message" rows={6} required value={form.message} onChange={set("message")} maxLength={5000} /></div>
              <div className="mt-4 space-y-1.5"><Label htmlFor="hd-env" hint="(optional)">Browser and device</Label><Input id="hd-env" value={form.environment} onChange={set("environment")} maxLength={300} placeholder="For example Chrome on Windows" /></div>
              <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                <label htmlFor="hd-website">Website</label>
                <input id="hd-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} />
              </div>
              {state.error && <p role="alert" className="mt-4 text-[13px] text-red-300">{state.error}</p>}
              <Button type="submit" className="mt-6 w-full" disabled={state.sending}>{state.sending && <Loader2 aria-hidden="true" className="animate-spin" />} Send to Support</Button>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
