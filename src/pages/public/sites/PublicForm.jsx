/**
 * Public form page: /f/:accountId/:formId  (no sign-in, no app shell).
 * With ?embed=1 it renders bare for the iframe embed and reports its height to the parent page
 * (see embedSnippet in src/components/sites/formModel.js).
 */
import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import FormRenderer from "@/components/sites/FormRenderer";
import { fetchPublicForm } from "@/components/sites/publicApi";
import { applySeo, paintPageGround } from "./publicDocument";
import { useNoIndex } from "@/hooks/usePageHead";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";

export default function PublicForm() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { t } = usePublicTranslation();
  const { accountId, formId } = useParams();
  const [params] = useSearchParams();
  const embed = params.get("embed") === "1";
  const [form, setForm] = useState(null);
  const [error, setError] = useState("");
  const boxRef = useRef(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setForm(null);
    setError("");
    fetchPublicForm(accountId, formId, { signal: ctrl.signal })
      .then(setForm)
      .catch((err) => { if (err.name !== "AbortError") setError(err.message); });
    return () => ctrl.abort();
  }, [accountId, formId]);

  const ground = embed ? "transparent" : form?.settings?.theme?.background === "#ffffff" ? "#f8fafc" : form?.settings?.theme?.background || "#f8fafc";
  useEffect(() => paintPageGround(ground), [ground]);
  useEffect(() => (form ? applySeo({ title: form.name }) : undefined), [form]);

  // Embed: keep the parent iframe as tall as the form.
  useEffect(() => {
    if (!embed || !boxRef.current || window.parent === window) return undefined;
    const post = () => window.parent.postMessage({ type: "nirantar-form-height", formId, height: Math.ceil(boxRef.current.getBoundingClientRect().height) + 4 }, "*");
    const ro = new ResizeObserver(post);
    ro.observe(boxRef.current);
    post();
    return () => ro.disconnect();
  }, [embed, formId, form]);

  const onSubmitted = (action) => {
    // Inside an iframe a redirect must move the visitor's page, not the frame.
    if (embed && action.type === "redirect" && action.url && window.parent !== window) {
      window.parent.postMessage({ type: "nirantar-form-height", formId, height: boxRef.current?.offsetHeight || 0, redirect: action.url }, "*");
      return true;
    }
    return false;
  };

  return (
    <main className={embed ? "" : "min-h-screen px-4 py-10 sm:py-16"} style={{ fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" }}>
      <div ref={boxRef} className={embed ? "p-1" : "mx-auto w-full max-w-xl"}>
        {error ? (
          <div className="rounded-xl bg-white p-8 text-center text-[15px] text-slate-700 shadow-sm">
            <p className="font-semibold text-slate-900">{t("sites.form_unavailable")}</p>
            <p className="mt-1">{error}</p>
          </div>
        ) : !form ? (
          <div className="h-80 animate-pulse rounded-xl bg-slate-200/60" aria-label={t("sites.form_loading")} />
        ) : (
          <>
            {!embed && form.name ? <h1 className="mb-4 text-[22px] font-semibold text-slate-900">{form.name}</h1> : null}
            <FormRenderer form={form} formId={formId} accountId={accountId} onSubmitted={onSubmitted} className={embed ? "" : "shadow-sm ring-1 ring-slate-900/5"} />
          </>
        )}
      </div>
    </main>
  );
}
