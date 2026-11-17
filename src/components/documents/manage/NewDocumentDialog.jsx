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
import ContactPicker from "@/components/pipeline/modal/ContactPicker";
import { fetchContactDeals, useDealAccess } from "@/components/pipeline/modal/records";
import { DOCUMENT_KINDS } from "../documentModel";
import { buildDocumentDraft, contactLabel, templateStats } from "./manageModel";
import { createDocument, errorMessage, rememberContactName } from "./documentsData";
import { KIND_LABEL, TemplateThumb, PreviewDialog } from "./ui";

export default function NewDocumentDialog({
  open, onOpenChange, accountId, templates = [], templatesLoading = false, info, uid, initialTemplateId = null,
  initialContact = null, onCreated,
}) {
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

  const live = useMemo(() => templates.filter((t) => !t.deleted_at), [templates]);
  const template = choice === "blank" ? null : live.find((t) => t.id === choice) || null;

  // Fresh form each time it opens.
  useEffect(() => {
    if (!open) return;
    const first = initialTemplateId && live.some((t) => t.id === initialTemplateId) ? initialTemplateId : "blank";
    setChoice(first);
    const t = live.find((x) => x.id === first);
    setName(t?.name || "");
    setNameTouched(false);
    setKind(t?.kind || "contract");
    setContact(initialContact || null);
    setTerm("");
    setOpportunityId("");
    setErrors({});
    setBusy(false);
  }, [open]);

  const pick = (id) => {
    setChoice(id);
    const t = live.find((x) => x.id === id);
    if (!nameTouched) setName(t?.name || "");
    setKind(t?.kind || "contract");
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
    if (!contact?.id) errs.contact = "Choose who this document is for.";
    if (!String(name).trim() && !template) errs.name = "Give the document a name.";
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
      toast.success("Draft created");
      onCreated?.(id);
    } catch (err) {
      console.error("Could not create the document:", err);
      toast.error(errorMessage(err, "Could not create the document. Please try again."));
      setBusy(false);
    }
  };

  const options = [{ id: "blank", name: "Blank document", kind: null, blocks: [] }, ...live];

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(v) => { if (!busy) onOpenChange?.(v); }}
        size="xl"
        title="New document"
        description="Start from a template or a blank page, then choose who it is for."
        onSubmit={submit}
        submitting={busy}
        submitText="Create document"
      >
        <div className="space-y-5">
          <fieldset>
            <legend className="mb-2 text-[12.5px] font-medium text-ink-2">Start from</legend>
            {templatesLoading && !live.length ? (
              <p className="text-[12.5px] text-ink-3" role="status">Loading templates…</p>
            ) : null}
            <div role="radiogroup" aria-label="Start from" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {options.map((t) => {
                const active = choice === t.id;
                const stats = t.id === "blank" ? null : templateStats(t);
                return (
                  <div key={t.id} className={cn("group relative flex flex-col overflow-hidden rounded-xl border bg-surface-1 transition-colors", active ? "border-primary ring-2 ring-primary/30" : "border-line hover:border-line-2")}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => pick(t.id)}
                      className="flex flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50"
                    >
                      <div className="h-32 bg-surface-2 p-2.5">
                        {t.id === "blank" ? (
                          <div className="grid h-full place-items-center rounded-md border border-dashed border-line-2 text-ink-3">
                            <FilePlus2 aria-hidden="true" className="h-6 w-6" />
                          </div>
                        ) : (
                          <TemplateThumb blocks={t.blocks} lines={7} />
                        )}
                      </div>
                      <div className="min-w-0 px-3 py-2">
                        <p className="truncate text-[13px] font-medium text-ink">{t.name || "Untitled template"}</p>
                        <p className="truncate text-[11.5px] text-ink-3">
                          {t.id === "blank" ? "Start from scratch" : `${KIND_LABEL[t.kind] || "Other"} · ${stats.fields} field${stats.fields === 1 ? "" : "s"}`}
                        </p>
                      </div>
                    </button>
                    {active && <span aria-hidden="true" className="absolute left-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-primary text-white"><Check className="h-3 w-3" /></span>}
                    {t.id !== "blank" && (
                      <button
                        type="button"
                        onClick={() => setPreview(t)}
                        aria-label={`Preview ${t.name || "template"}`}
                        className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-md border border-line bg-surface-1/90 text-ink-3 opacity-90 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                      >
                        <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
            <Field label="Document name" required={!template} error={errors.name}>
              <Input
                value={name}
                maxLength={160}
                autoComplete="off"
                placeholder={template?.name || "e.g. Website design agreement"}
                onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
              />
            </Field>
            <Field label="Type">
              <NativeSelect value={kind} onChange={(e) => setKind(e.target.value)}>
                {DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </NativeSelect>
            </Field>
          </div>

          <Field label="Contact" required error={errors.contact} hint="They are added as the Client recipient. You can change recipients before sending." id="new-doc-contact">
            {contact ? (
              <div className="flex h-9 items-center justify-between gap-2 rounded-lg border border-line-2 bg-surface-2 pl-3 pr-1">
                <span className="min-w-0 truncate text-[13px] text-ink">
                  {contactLabel(contact)}
                  {contact.email ? <span className="ml-2 text-ink-3">{contact.email}</span> : null}
                </span>
                {!initialContact && (
                  <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => { setContact(null); setOpportunityId(""); }} aria-label="Change contact">
                    <X aria-hidden="true" className="h-3.5 w-3.5" /> Change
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
            <Field label="Opportunity" hint={deals.loading ? "Loading this contact's opportunities…" : deals.list.length ? "Optional. Link the deal this document is for." : "This contact has no opportunities."}>
              <NativeSelect value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)} disabled={deals.loading || !deals.list.length}>
                <option value="">None</option>
                {deals.list.map((d) => <option key={d.id} value={d.id}>{d.title || d.name || "Untitled opportunity"}{d.status && d.status !== "open" ? ` (${d.status})` : ""}</option>)}
              </NativeSelect>
            </Field>
          )}
        </div>
      </FormDialog>
      <PreviewDialog
        open={Boolean(preview)}
        onOpenChange={(v) => { if (!v) setPreview(null); }}
        title={preview?.name || "Template preview"}
        description="Merge tags like {{contact.name}} are filled in when the document is sent."
        doc={preview ? { ...preview, status: "draft", recipients: [] } : null}
      />
    </>
  );
}
