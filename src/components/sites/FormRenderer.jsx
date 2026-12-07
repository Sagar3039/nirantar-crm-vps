/**
 * Renders a form or multi-step survey for visitors (public /f page, site pages, builder preview).
 * Styled with the form's own theme colours, not the app's dark UI: it lives on the customer's pages.
 * Its fixed texts (buttons, signature and captcha labels, errors) are shown to the customer's visitors, so they stay
 * English (i18n-ignore) until forms get a language of their own; only the builder-preview notice is translated.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ruleMatches, validateFields, visibleSteps } from "./formModel";
import { useTranslation } from "@/i18n/react";
import { captureUtm, sessionId, submitPublicForm, urlParam, warmUpFormSubmit } from "./publicApi";

const inputBase =
  "block w-full rounded-lg border px-3 py-2 text-[15px] leading-6 outline-none transition-[border-color,box-shadow] focus-visible:ring-2";

function FieldControl({ field, value, onChange, error, theme, idPrefix }) {
  const id = `${idPrefix}-${field.id}`;
  const errId = error ? `${id}-err` : undefined;
  const style = { borderColor: error ? "#dc2626" : "rgba(15,23,42,0.18)", color: theme.text, background: "rgba(255,255,255,0.92)", "--tw-ring-color": `${theme.primary}55` };
  const common = { id, "aria-invalid": error ? true : undefined, "aria-describedby": errId, className: inputBase, style };
  const label = (
    <label htmlFor={id} className="mb-1.5 block text-[14px] font-medium" style={{ color: theme.text }}>
      {field.label}
      {field.required ? <span aria-hidden="true" style={{ color: "#dc2626" }}> *</span> : null}
    </label>
  );
  const err = error ? <p id={errId} role="alert" className="mt-1 text-[13px]" style={{ color: "#dc2626" }}>{error}</p> : null;
  const help = field.help ? <p className="mt-1 text-[13px] opacity-70" style={{ color: theme.text }}>{field.help}</p> : null;

  if (field.type === "textarea") {
    return <div>{label}<textarea {...common} rows={4} placeholder={field.placeholder || ""} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />{help}{err}</div>;
  }
  if (field.type === "dropdown") {
    return (
      <div>
        {label}
        <select {...common} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{field.placeholder || "Select…" /* i18n-ignore: visitors */}</option>
          {(field.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {help}{err}
      </div>
    );
  }
  if (field.type === "radio" || field.type === "checkboxes") {
    const multi = field.type === "checkboxes";
    const arr = Array.isArray(value) ? value : [];
    return (
      <fieldset aria-describedby={errId}>
        <legend className="mb-1.5 block text-[14px] font-medium" style={{ color: theme.text }}>
          {field.label}
          {field.required ? <span aria-hidden="true" style={{ color: "#dc2626" }}> *</span> : null}
        </legend>
        <div className="space-y-1.5">
          {(field.options || []).map((o, i) => (
            <label key={o} htmlFor={`${id}-${i}`} className="flex cursor-pointer items-center gap-2.5 text-[15px]" style={{ color: theme.text }}>
              <input
                id={`${id}-${i}`}
                type={multi ? "checkbox" : "radio"}
                name={id}
                value={o}
                checked={multi ? arr.includes(o) : value === o}
                onChange={(e) => onChange(multi ? (e.target.checked ? [...arr, o] : arr.filter((x) => x !== o)) : o)}
                className="h-4 w-4"
                style={{ accentColor: theme.primary }}
              />
              {o}
            </label>
          ))}
        </div>
        {help}{err}
      </fieldset>
    );
  }
  if (field.type === "consent") {
    return (
      <div>
        <label htmlFor={id} className="flex cursor-pointer items-start gap-2.5 text-[14px] leading-5" style={{ color: theme.text }}>
          <input id={id} type="checkbox" aria-invalid={error ? true : undefined} aria-describedby={errId} checked={value === true} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" style={{ accentColor: theme.primary }} />
          <span>{field.label}{field.required ? <span aria-hidden="true" style={{ color: "#dc2626" }}> *</span> : null}</span>
        </label>
        {err}
      </div>
    );
  }
  if (field.type === "file") {
    return (
      <div>
        {label}
        <input
          {...common}
          type="file"
          className="block w-full text-[13px] file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-[13px] file:font-semibold file:bg-slate-100 hover:file:bg-slate-200"
          onChange={(e) => {
            const f = e.target.files?.[0];
            onChange(f ? f.name : "");
          }}
        />
        {help}{err}
      </div>
    );
  }
  if (field.type === "signature") {
    return (
      <div>
        {label}
        <div className="rounded-lg border p-2.5 bg-white/90" style={{ borderColor: error ? "#dc2626" : "rgba(15,23,42,0.18)" }}>
          <input
            {...common}
            type="text"
            // i18n-ignore: visitors
            placeholder="Type your full name as digital signature…"
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value)}
            className="w-full border-b border-dashed border-slate-300 pb-1.5 font-serif text-[16px] italic bg-transparent focus:outline-none"
          />
          <div className="flex items-center justify-between pt-1.5 text-[11px] text-slate-400">
            {/* i18n-ignore: visitors */}
            <span>Legally binding electronic signature</span>
            {/* i18n-ignore: visitors */}
            {value && <button type="button" onClick={() => onChange("")} className="hover:text-red-500">Clear</button>}
          </div>
        </div>
        {help}{err}
      </div>
    );
  }
  if (field.type === "captcha") {
    return (
      <div>
        <div className="rounded-lg border p-3 flex items-center justify-between bg-slate-50" style={{ borderColor: error ? "#dc2626" : "rgba(15,23,42,0.2)" }}>
          <label htmlFor={id} className="flex cursor-pointer items-center gap-3 text-[14px] font-medium" style={{ color: theme.text }}>
            <input
              id={id}
              type="checkbox"
              checked={value === true}
              onChange={(e) => onChange(e.target.checked)}
              className="h-5 w-5 rounded"
              style={{ accentColor: theme.primary }}
            />
            {/* i18n-ignore: visitors */}
            <span>I am not a robot</span>
          </label>
          <div className="flex flex-col items-center opacity-60 text-[10px]">
            {/* i18n-ignore: visitors */}
            <span className="font-semibold text-slate-500">CAPTCHA</span>
            {/* i18n-ignore: visitors */}
            <span className="text-slate-400">Privacy · Terms</span>
          </div>
        </div>
        {err}
      </div>
    );
  }
  const type = { email: "email", phone: "tel", number: "number", date: "date" }[field.type] || "text";
  const auto = { email: "email", phone: "tel" }[field.type] || (/name/i.test(field.label) ? "name" : "off");
  return (
    <div>
      {label}
      <input
        {...common}
        type={type}
        inputMode={field.type === "phone" ? "tel" : field.type === "number" ? "decimal" : undefined}
        autoComplete={auto}
        spellCheck={field.type === "email" ? false : undefined}
        placeholder={field.placeholder || ""}
        min={field.type === "number" && field.min !== "" ? field.min : undefined}
        max={field.type === "number" && field.max !== "" ? field.max : undefined}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
      />
      {help}{err}
    </div>
  );
}

/**
 * props: form (public view or full Form doc), accountId, formId, preview (no submit), pageContext
 * ({ site_id, page_id }), onSubmitted(result) - return true to take over the after-submit step.
 */
export default function FormRenderer({ form, accountId, formId, preview = false, pageContext, onSubmitted, className = "" }) {
  const { t } = useTranslation("sites");
  const theme = { primary: "#2563eb", background: "#ffffff", text: "#0f172a", button_text_color: "#ffffff", ...(form?.settings?.theme || {}) };
  const idPrefix = useMemo(() => `nf-${formId || "preview"}`, [formId]);
  const startedAt = useRef(Date.now());
  const [answers, setAnswers] = useState({});
  const [errors, setErrors] = useState({});
  const [stepIdx, setStepIdx] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [done, setDone] = useState(null);
  const [honeypot, setHoneypot] = useState("");
  const rootRef = useRef(null);

  // Start the submit function while the visitor types, so Submit doesn't wait for it to boot (not in the builder preview).
  useEffect(() => {
    if (!preview && formId) warmUpFormSubmit();
  }, [preview, formId]);

  // Hidden fields take their value from the URL (or the embedding page's URL), else their default.
  useEffect(() => {
    const hidden = {};
    for (const s of form?.steps || []) for (const f of s.fields || []) if (f.type === "hidden") hidden[f.id] = urlParam(f.param) || f.default_value || "";
    setAnswers((a) => ({ ...hidden, ...a }));
  }, [form]);

  const steps = visibleSteps(form, answers);
  const idx = Math.min(stepIdx, Math.max(0, steps.length - 1));
  const step = steps[idx];
  const isLast = idx >= steps.length - 1;
  const fields = (step?.fields || []).filter((f) => f.type !== "hidden" && ruleMatches(f.show_if, answers));

  const setValue = (id, v) => {
    setAnswers((a) => ({ ...a, [id]: v }));
    if (errors[id]) setErrors((e) => { const n = { ...e }; delete n[id]; return n; });
  };

  const focusFirstError = (errs) => {
    const first = Object.keys(errs)[0];
    if (!first) return;
    requestAnimationFrame(() => {
      const el = rootRef.current?.querySelector(`#${CSS.escape(`${idPrefix}-${first}`)}, #${CSS.escape(`${idPrefix}-${first}-0`)}`);
      el?.focus();
    });
  };

  const next = () => {
    const errs = validateFields(step?.fields || [], answers);
    setErrors(errs);
    if (Object.keys(errs).length) return focusFirstError(errs);
    setStepIdx(idx + 1);
    rootRef.current?.scrollIntoView?.({ block: "nearest" });
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!isLast) return next();
    const errs = validateFields(step?.fields || [], answers);
    setErrors(errs);
    if (Object.keys(errs).length) return focusFirstError(errs);
    if (preview) {
      setDone({ type: "message", message: t("renderer.preview_submitted") });
      return;
    }
    setSubmitting(true);
    setFormError("");
    try {
      const res = await submitPublicForm({
        accountId,
        formId,
        answers,
        utm: captureUtm(),
        page: { url: window.location.href, referrer: document.referrer || "", title: document.title, ...(pageContext || {}) },
        sessionId: sessionId(),
        userAgent: navigator.userAgent,
        _hp: honeypot,
        _t: Date.now() - startedAt.current,
      });
      const action = res.on_submit || { type: "message", message: "Thanks! We received your submission." };
      if (onSubmitted && onSubmitted(action) === true) return;
      if (action.type === "redirect" && action.url) {
        window.location.assign(action.url);
        return;
      }
      setDone(action);
    } catch (err) {
      if (err.errors) {
        setErrors(err.errors);
        // Jump back to the first step that holds an error.
        const firstStep = steps.findIndex((s) => (s.fields || []).some((f) => err.errors[f.id]));
        if (firstStep >= 0) setStepIdx(firstStep);
        focusFirstError(err.errors);
      }
      setFormError(err.message || "We could not send your answers. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const shell = { background: theme.background, color: theme.text };

  if (done) {
    return (
      <div ref={rootRef} className={`rounded-xl p-6 text-center ${className}`} style={shell} role="status">
        <p className="whitespace-pre-line text-[16px] leading-7">{done.message}</p>
      </div>
    );
  }
  if (!steps.length) {
    return <div className={`rounded-xl p-6 text-[14px] ${className}`} style={shell}>{"This form has no questions yet." /* i18n-ignore: visitors */}</div>;
  }

  return (
    <form ref={rootRef} noValidate onSubmit={submit} className={`relative rounded-xl p-5 sm:p-6 ${className}`} style={shell}>
      {steps.length > 1 && (
        <div className="mb-5">
          <div className="mb-1.5 flex items-center justify-between text-[13px] opacity-75">
            <span>{step?.title || `Step ${idx + 1}` /* i18n-ignore: visitors */}</span>
            <span className="tabular-nums">{idx + 1} / {steps.length}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "rgba(15,23,42,0.1)" }} aria-hidden="true">
            <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${((idx + 1) / steps.length) * 100}%`, background: theme.primary }} />
          </div>
        </div>
      )}
      {steps.length === 1 && step?.title ? <h2 className="mb-4 text-[18px] font-semibold">{step.title}</h2> : null}

      <div className="space-y-4">
        {fields.map((f) => (
          <FieldControl key={f.id} field={f} value={answers[f.id]} onChange={(v) => setValue(f.id, v)} error={errors[f.id]} theme={theme} idPrefix={idPrefix} />
        ))}
      </div>

      {/* Honeypot: invisible to people, irresistible to bots. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
        {/* i18n-ignore: honeypot, never shown */}
        <label htmlFor={`${idPrefix}-website`}>Website</label>
        <input id={`${idPrefix}-website`} type="text" tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
      </div>

      {formError ? <p role="alert" className="mt-4 text-[14px]" style={{ color: "#dc2626" }}>{formError}</p> : null}

      <div className="mt-6 flex items-center gap-3">
        {idx > 0 && (
          // i18n-ignore: visitors (Back)
          <button type="button" onClick={() => setStepIdx(idx - 1)} className="rounded-lg border px-4 py-2.5 text-[15px] font-medium transition-opacity hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" style={{ borderColor: "rgba(15,23,42,0.2)", color: theme.text }}>
            Back
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="flex-1 rounded-lg px-4 py-2.5 text-[15px] font-semibold transition-[opacity,transform] hover:opacity-90 active:scale-[0.99] disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ background: theme.primary, color: theme.button_text_color || "#fff", outlineColor: theme.primary }}
        >
          {/* i18n-ignore: visitors */}
          {submitting ? "Sending…" : isLast ? form?.settings?.submit_text || "Submit" : form?.settings?.next_text || "Next"}
        </button>
      </div>
    </form>
  );
}
