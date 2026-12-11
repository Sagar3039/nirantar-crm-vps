/**
 * "New document": start from a template (thumbnails + full preview) or a blank page, pick the contact (and optionally
 * one of their opportunities), and create the Document draft. The contact becomes the "client" recipient.
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { FilePlus2, Eye, X, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";
import { SkeletonCards } from "@/components/ui/skeleton";
import ContactPicker from "@/components/pipeline/modal/ContactPicker";
import { fetchContactDeals, useDealAccess } from "@/components/pipeline/modal/records";
import { DOCUMENT_KINDS } from "../documentModel";
import { buildDocumentDraft, contactLabel, templateStats } from "./manageModel";
import { createDocument, errorMessage, rememberContactName } from "./documentsData";
import { KIND_LABEL, TemplateThumb, PreviewDialog } from "./ui";
import { useTranslation } from "@/i18n/react";

export default function NewDocumentDialog({
  open, onOpenChange, accountId, templates = [], templatesLoading = false, info, uid, initialTemplateId = null,
  initialContact = null, onCreated,
}) {
  const { t } = useTranslation("documents");
  const [choice, setChoice] = useState("blank");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [kind, setKind] = useState("contract");
  const [contact, setContact] = useState(null);
  const [term, setTerm] = useState("");
  const [opportunityId, setOpportunityId] = useState("");
  const [deals, setDeals] = useState({ list: [], loading: false });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const [preview, setPreview] = useState(null);
  const access = useDealAccess(accountId);

  const live = useMemo(() => templates.filter((tpl) => !tpl.deleted_at), [templates]);
  const template = choice === "blank" ? null : live.find((tpl) => tpl.id === choice) || null;

  // Fresh form each time it opens.
  useEffect(() => {
    if (!open) return;
    const first = initialTemplateId && live.some((tpl) => tpl.id === initialTemplateId) ? initialTemplateId : "blank";
    setChoice(first);
    const tpl = live.find((x) => x.id === first);
    setName(tpl?.name || "");
    setNameTouched(false);
    setKind(tpl?.kind || "contract");
    setContact(initialContact || null);
    setTerm("");
    setOpportunityId("");
    setErrors({});
    setBusy(false);
  }, [open]);

  const pick = (id) => {
    setChoice(id);
    const tpl = live.find((x) => x.id === id);
    if (!nameTouched) setName(tpl?.name || "");
    setKind(tpl?.kind || "contract");
  };

  // The picked contact's opportunities (optional link).
  useEffect(() => {
    if (!open || !contact?.id || !access.ready) { setDeals({ list: [], loading: false }); return undefined; }
    let cancelled = false;
    setDeals({ list: [], loading: true });
    fetchContactDeals({ accountId, contactId: contact.id, uid: access.uid, restricted: access.restricted })
      .then((list) => { if (!cancelled) setDeals({ list: list || [], loading: false }); })
      .catch(() => { if (!cancelled) setDeals({ list: [], loading: false }); });
    return () => { cancelled = true; };
  }, [open, accountId, contact?.id, access.ready, access.uid, access.restricted]);

  const submit = async () => {
    const errs = {};
    if (!contact?.id) errs.contact = t("manage.new.needContact");
    if (!String(name).trim() && !template) errs.name = t("manage.new.needName");
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const data = buildDocumentDraft({
        template, name, kind, contact, opportunityId: opportunityId || null, accountId,
        agencyId: info?.agencyId || null, uid, currency: info?.currency || "USD",
      });
      const id = await createDocument(data);
      rememberContactName(accountId, contact);
      toast.success(t("manage.new.created"));
      onCreated?.(id);
    } catch (err) {
      console.error("Could not create the document:", err);
      toast.error(errorMessage(err, t("manage.new.failed")));
      setBusy(false);
    }
  };

  const options = [{ id: "blank", name: t("manage.new.blank"), kind: null, blocks: [] }, ...live];

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(v) => { if (!busy) onOpenChange?.(v); }}
        size="xl"
        title={t("manage.new.title")}
        description={t("manage.new.body")}
        onSubmit={submit}
        submitting={busy}
        submitText={t("manage.new.submit")}
      >
        <div className="space-y-5">
          <fieldset>
            <legend className="mb-2 text-[12.5px] font-medium text-ink-2">{t("manage.new.startFrom")}</legend>
            <div role="radiogroup" aria-label={t("manage.new.startFrom")} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {options.map((tpl) => {
                const active = choice === tpl.id;
                const stats = tpl.id === "blank" ? null : templateStats(tpl);
                return (
                  <div key={tpl.id} className={cn("group relative flex flex-col overflow-hidden rounded-xl border bg-surface-1 transition-colors", active ? "border-primary ring-2 ring-primary/30" : "border-line hover:border-line-2")}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => pick(tpl.id)}
                      className="flex flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50"
                    >
                      <div className="h-32 bg-surface-2 p-2.5">
                        {tpl.id === "blank" ? (
                          <div className="grid h-full place-items-center rounded-md border border-dashed border-line-2 text-ink-3">
                            <FilePlus2 aria-hidden="true" className="h-6 w-6" />
                          </div>
                        ) : (
                          <TemplateThumb blocks={tpl.blocks} lines={7} />
                        )}
                      </div>
                      <div className="min-w-0 px-3 py-2">
                        <p className="truncate text-[13px] font-medium text-ink">{tpl.name || t("manage.templates.untitled")}</p>
                        <p className="truncate text-[11.5px] text-ink-3">
                          {tpl.id === "blank" ? t("manage.new.scratch") : `${KIND_LABEL[tpl.kind] || KIND_LABEL.other} · ${t("manage.templates.fields", { count: stats.fields })}`}
                        </p>
                      </div>
                    </button>
                    {active && <span aria-hidden="true" className="absolute left-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-primary text-white"><Check className="h-3 w-3" /></span>}
                    {tpl.id !== "blank" && (
                      <button
                        type="button"
                        onClick={() => setPreview(tpl)}
                        aria-label={t("manage.templates.previewOf", { name: tpl.name || t("manage.templates.template") })}
                        className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-md border border-line bg-surface-1/90 text-ink-3 opacity-90 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                      >
                        <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
              {templatesLoading && !live.length ? (
                <SkeletonCards count={3} media lines={1} grid="grid gap-3 sm:col-span-2 sm:grid-cols-2 lg:col-span-3 lg:grid-cols-3" label={t("manage.templates.loading")} />
              ) : null}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
            <Field label={t("manage.new.name")} required={!template} error={errors.name}>
              <Input
                value={name}
                maxLength={160}
                autoComplete="off"
                placeholder={template?.name || t("manage.new.namePlaceholder")}
                onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
              />
            </Field>
            <Field label={t("manage.new.type")}>
              <NativeSelect value={kind} onChange={(e) => setKind(e.target.value)}>
                {DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{KIND_LABEL[k.value]}</option>)}
              </NativeSelect>
            </Field>
          </div>

          <Field label={t("manage.new.contact")} required error={errors.contact} hint={t("manage.new.contactHint")} id="new-doc-contact">
            {contact ? (
              <div className="flex h-9 items-center justify-between gap-2 rounded-lg border border-line-2 bg-surface-2 pl-3 pr-1">
                <span className="min-w-0 truncate text-[13px] text-ink">
                  {contactLabel(contact)}
                  {contact.email ? <span className="ml-2 text-ink-3">{contact.email}</span> : null}
                </span>
                {!initialContact && (
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => { setContact(null); setOpportunityId(""); }} aria-label={t("manage.new.changeContact")}>
                    <X aria-hidden="true" className="h-3.5 w-3.5" /> {t("manage.new.change")}
                  </Button>
                )}
              </div>
            ) : (
              <ContactPicker
                id="new-doc-contact"
                accountId={accountId}
                term={term}
                onTermChange={setTerm}
                onPick={(c) => { setContact(c); setTerm(""); setErrors((e) => ({ ...e, contact: undefined })); }}
                invalid={Boolean(errors.contact)}
              />
            )}
          </Field>

          {contact && (
            <Field label={t("manage.new.opportunity")} hint={deals.loading ? t("manage.new.oppLoading") : deals.list.length ? t("manage.new.oppHint") : t("manage.new.oppNone")}>
              <NativeSelect value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)} disabled={deals.loading || !deals.list.length}>
                <option value="">{t("manage.new.none")}</option>
                {deals.list.map((d) => <option key={d.id} value={d.id}>{d.title || d.name || t("manage.new.untitledOpp")}{d.status && d.status !== "open" ? ` (${d.status})` : ""}</option>)}
              </NativeSelect>
            </Field>
          )}
        </div>
      </FormDialog>
      <PreviewDialog
        open={Boolean(preview)}
        onOpenChange={(v) => { if (!v) setPreview(null); }}
        title={preview?.name || t("manage.templates.previewTitle")}
        description={t("manage.templates.previewBody", { tag: "{{contact.name}}" })}
        doc={preview ? { ...preview, status: "draft", recipients: [] } : null}
      />
    </>
  );
}
