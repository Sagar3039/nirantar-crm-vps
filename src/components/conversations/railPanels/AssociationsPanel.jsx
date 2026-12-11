/**
 * Conversations right rail: the open contact's associations (GHL "Manage associations"): Companies (n) and Add, which
 * links the contact to an existing company (searched on the server) or a new one; unlink with a confirm.
 * Same records as the Companies tab and the contact page: contacts.company_id, written through the companies API
 * (POST /companies/:id/contacts, /contacts/unlink), so the company's contact list stays right.
 */
import { useEffect, useState } from "react";
import { Building2, Unlink } from "lucide-react";
import { toast } from "sonner";
import { FormDialog, SearchInput, Segmented, Field, fieldClass } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { pgCreateCompany, pgLinkContacts, pgUnlinkContacts } from "@/lib/contactsApi";
import { vpsRequest } from "@/lib/vpsRecords";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { PanelEmpty, PanelRow, PanelShell, usePanelList } from "./PanelShell";

const enc = encodeURIComponent;

/** The companies the contact is linked to (today one: contacts.company_id). */
export async function contactCompanies(accountId, contactId) {
  const { contact } = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/${enc(contactId)}`);
  if (!contact?.company_id) return [];
  try {
    const { company } = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/companies/${enc(contact.company_id)}`);
    return company ? [company] : [];
  } catch (err) {
    if (err?.status === 404 || err?.code === "not-found") return [];
    throw err;
  }
}

export default function AssociationsPanel({ accountId, contactId }) {
  const { t } = useTranslation("conversations");
  const list = usePanelList(() => contactCompanies(accountId, contactId), [accountId, contactId], { entities: ["contact", "company"], errorText: t("rail.associations.load_failed") });
  const [adding, setAdding] = useState(false);

  const unlink = async (co) => {
    if (!(await confirmAction({ title: t("rail.associations.unlink_title", { name: co.name }), description: t("rail.associations.unlink_body"), confirmText: t("rail.associations.unlink"), danger: true }))) return;
    try {
      await pgUnlinkContacts(accountId, co.id, [contactId]);
      list.setRows((r) => r.filter((x) => x.id !== co.id));
      toast.success(t("rail.associations.unlinked"));
    } catch (err) {
      toast.error(err?.message || t("rail.associations.unlink_failed"));
    }
  };

  const companies = list.rows;
  return (
    <>
      <PanelShell
        title={t("rail.associations.title")}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold text-ink-2">{t("rail.associations.companies", { count: companies.length })}</h3>
          <button type="button" className="rounded px-1.5 py-0.5 text-[12px] font-medium text-blue-400 hover:underline" onClick={() => setAdding(true)}>
            {companies.length ? t("rail.associations.change") : t("rail.associations.add_company")}
          </button>
        </div>
        {companies.length === 0 ? (
          <PanelEmpty icon={Building2} title={t("rail.associations.empty")} body={t("rail.associations.empty_body")} />
        ) : (
          <ul className="space-y-2" aria-label={t("rail.associations.companies", { count: companies.length })}>
            {companies.map((co) => (
              <PanelRow key={co.id} className="flex items-start gap-2">
                <Building2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{co.name}</p>
                  <p className="mt-0.5 truncate text-[11.5px] text-ink-3">{[co.website, co.phone, co.email].filter(Boolean).join(" · ")}</p>
                </div>
                <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-red-400" aria-label={t("rail.associations.unlink_named", { name: co.name })} title={t("rail.associations.unlink")} onClick={() => unlink(co)}>
                  <Unlink aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </PanelRow>
            ))}
          </ul>
        )}
      </PanelShell>
      {adding && <LinkCompanyDialog accountId={accountId} contactId={contactId} onClose={() => setAdding(false)} onLinked={() => { setAdding(false); list.reload(); }} />}
    </>
  );
}

/** Pick a company (searched on the server, 20 at a time) or create one, then link the contact to it. */
function LinkCompanyDialog({ accountId, contactId, onClose, onLinked }) {
  const { t } = useTranslation("conversations");
  const [mode, setMode] = useState("existing");
  const [q, setQ] = useState("");
  const [found, setFound] = useState({ loading: true, list: [] });
  const [picked, setPicked] = useState(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (mode !== "existing") return undefined;
    let live = true;
    setFound((f) => ({ ...f, loading: true }));
    const id = setTimeout(() => {
      vpsRequest("GET", `/v1/accounts/${enc(accountId)}/companies`, { query: { ...(q.trim() ? { q: q.trim() } : {}), limit: 20, sort: "name", direction: "asc" } })
        .then((r) => { if (live) setFound({ loading: false, list: r.companies || [] }); })
        .catch(() => { if (live) setFound({ loading: false, list: [] }); });
    }, 250);
    return () => { live = false; clearTimeout(id); };
  }, [accountId, q, mode]);

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      let co = picked;
      if (mode === "new") {
        if (!name.trim()) { setSaving(false); return setError(t("rail.associations.name_required")); }
        co = await pgCreateCompany(accountId, { name: name.trim() });
      }
      if (!co) { setSaving(false); return setError(t("rail.associations.pick")); }
      await pgLinkContacts(accountId, co.id, [contactId]);
      toast.success(t("rail.associations.linked", { name: co.name }));
      onLinked();
    } catch (err) {
      setError(err?.message || t("rail.associations.link_failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(v) => { if (!v) onClose(); }} title={t("rail.associations.link_title")} onSubmit={save}
      submitText={t("rail.associations.link")} submitting={saving} submitDisabled={mode === "existing" && !picked} size="sm">
      <Segmented aria-label={t("rail.associations.mode")} className="mb-3" value={mode} onChange={(m) => { setMode(m); setError(""); }}
        items={[{ key: "existing", label: t("rail.associations.existing") }, { key: "new", label: t("rail.associations.new") }]} />
      {mode === "existing" ? (
        <div className="space-y-2">
          <SearchInput value={q} onChange={setQ} placeholder={t("rail.associations.search")} />
          {found.loading ? (
            <SkeletonGroup label={t("rail.common.loading")} className="flex flex-col gap-1">
              {["w-2/5", "w-3/5", "w-1/2", "w-1/3"].map((w) => <div key={w} className="flex h-9 items-center px-2.5"><Skeleton className={cn("h-3", w)} /></div>)}
            </SkeletonGroup>
          ) : found.list.length === 0 ? (
            <p className="py-6 text-center text-[12.5px] text-ink-3">{q ? t("rail.common.no_match") : t("rail.associations.none")}</p>
          ) : (
            <ul className="max-h-64 space-y-1 overflow-y-auto" role="listbox" aria-label={t("rail.associations.results")}>
              {found.list.map((co) => (
                <li key={co.id} role="option" aria-selected={picked?.id === co.id}>
                  <button type="button" onClick={() => setPicked(co)}
                    className={cn("w-full rounded-md px-2.5 py-2 text-left text-[13px] text-ink hover:bg-surface-3", picked?.id === co.id && "bg-primary/15 ring-1 ring-primary/40")}>
                    {co.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <Field label={t("rail.associations.company_name")} required>
          <input className={cn(fieldClass, "h-9")} value={name} onChange={(e) => { setName(e.target.value); setError(""); }} maxLength={200} />
        </Field>
      )}
      {error && <p role="alert" className="mt-2 text-[12.5px] text-red-400">{error}</p>}
    </FormDialog>
  );
}
