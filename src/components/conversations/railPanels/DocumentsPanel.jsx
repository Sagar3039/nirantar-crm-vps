/**
 * Conversations right rail: the open contact's documents and contracts (GHL "Documents"): status, "Search by document
 * name", Add (a document from a template, prefilled with this contact, then the send window), and opening a document
 * here (details drawer, or the send window for a draft), so nobody has to leave Conversations.
 * Built from the Documents module's own pieces (documentsData hooks, NewDocumentDialog, SendDocumentDialog,
 * DocumentDetailDrawer, the same permission rules as the contact page's Contracts section). Documents are read for this
 * contact only (GET /documents?contact_id=), live.
 * Below: "Files", the contact's uploaded files and links (ContactFilesSection, shared with the contact page through
 * lib/contactFiles.js). Files belong to Contacts, so they show even when Documents & Contracts is locked.
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileSignature, Lock } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { canPerform, getScopedUser, isModuleEnabled } from "@/lib/permissions";
import NewDocumentDialog from "@/components/documents/manage/NewDocumentDialog";
import SendDocumentDialog from "@/components/documents/manage/SendDocumentDialog";
import DocumentDetailDrawer from "@/components/documents/manage/DocumentDetailDrawer";
import { useLiveDocuments, useLiveTemplates, useStarterTemplates, useSubAccountInfo } from "@/components/documents/manage/documentsData";
import { documentValue, filterTemplates, formatMoney, isDraft, recipientProgress, sortDocuments, toMillis } from "@/components/documents/manage/manageModel";
import { DocStatusPill, fmtDate, progressLabel } from "@/components/documents/manage/ui";
import { useTranslation } from "@/i18n/react";
import { PanelEmpty, PanelShell, matches } from "./PanelShell";
import useRailContact from "./useRailContact";
import ContactFilesSection from "./ContactFilesSection";

export default function DocumentsPanel({ accountId, contactId, contact: given = null }) {
  const { t } = useTranslation("conversations");
  const navigate = useNavigate();
  const { user } = useAuth();
  const ent = useEntitlements();
  const { contact } = useRailContact(accountId, contactId, given);
  const scoped = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const visible = isModuleEnabled(scoped, "payments") && (!ent?.ready || ent.hasModule("payments"));
  const canCreate = canPerform(scoped, "payments", "create");
  const canEdit = canPerform(scoped, "payments", "edit");
  const uid = user?.uid || auth.currentUser?.uid || null;
  const { docs, loading, error, retry } = useLiveDocuments(accountId, { contactId, enabled: visible });
  const tplState = useLiveTemplates(accountId, { enabled: visible && canCreate });
  const info = useSubAccountInfo(accountId);
  useStarterTemplates({ accountId, templatesState: tplState, canEdit: visible && canEdit, info, uid });
  const templates = useMemo(() => filterTemplates(tplState.templates), [tplState.templates]);
  const person = useMemo(() => (contact ? { ...contact, id: contactId } : null), [contact, contactId]);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [sendId, setSendId] = useState(null);

  const rows = useMemo(() => sortDocuments(docs, { key: "activity", dir: "desc" }).filter((d) => matches(q, d.name)), [docs, q]);
  const byId = useMemo(() => Object.fromEntries(docs.map((d) => [d.id, d])), [docs]);
  const openDoc = openId ? byId[openId] || null : null;
  const sendDoc = sendId ? byId[sendId] || null : null;

  if (!visible) {
    const planLocked = Boolean(ent?.ready && !ent.hasModule("payments"));
    return (
      <div className="h-full min-h-0 overflow-y-auto bg-surface-1" data-testid="rail-documents-panel">
        <PanelShell title={t("rail.documents.contracts")} heading={t("rail.documents.contracts")} testId="rail-documents-contracts" className="h-auto flex-none"
          empty={<PanelEmpty icon={Lock} title={t("rail.documents.locked")} body={planLocked ? t("rail.documents.plan_locked") : t("rail.documents.role_locked")} />} />
        <div className="border-t border-line"><ContactFilesSection accountId={accountId} contactId={contactId} contact={contact} /></div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-surface-1" data-testid="rail-documents-panel">
      <PanelShell
        title={t("rail.documents.contracts")}
        heading={t("rail.documents.contracts")}
        testId="rail-documents-contracts"
        addTestId="rail-documents-add"
        className="h-auto flex-none"
        count={loading ? null : docs.length}
        onAdd={canCreate ? () => setAdding(true) : null}
        addDisabled={!person}
        search={q}
        onSearch={setQ}
        searchPlaceholder={t("rail.documents.search")}
        loading={loading}
        error={error ? t("rail.documents.load_failed") : ""}
        onRetry={error !== "denied" ? retry : null}
        empty={!rows.length && <PanelEmpty icon={FileSignature} title={q ? t("rail.common.no_match") : t("rail.documents.empty")} body={q || !canCreate ? null : t("rail.documents.empty_body")} />}
      >
        <ul className="space-y-2" aria-label={t("rail.documents.title")}>
          {rows.map((d) => {
            const v = documentValue(d);
            const p = recipientProgress(d);
            return (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => (isDraft(d) ? (canEdit ? setSendId(d.id) : setOpenId(d.id)) : setOpenId(d.id))}
                  className="flex w-full items-start gap-2 rounded-lg border border-line bg-surface-2/40 px-3 py-2.5 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink">{d.name || t("rail.documents.untitled")}</span>
                    <span className="mt-0.5 block truncate text-[11.5px] text-ink-3">
                      {[
                        toMillis(d.sent_at) ? t("rail.documents.sent_on", { date: fmtDate(d.sent_at) }) : t("rail.documents.created_on", { date: fmtDate(d.created_at) }),
                        !isDraft(d) && p.total ? progressLabel(p) : null,
                        v.hasPricing ? formatMoney(v.total, v.currency) : null,
                      ].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <DocStatusPill status={d.status} />
                </button>
              </li>
            );
          })}
        </ul>
      </PanelShell>
      <div className="border-t border-line"><ContactFilesSection accountId={accountId} contactId={contactId} contact={contact} /></div>
      {canCreate && adding && (
        <NewDocumentDialog
          open
          onOpenChange={(v) => { if (!v) setAdding(false); }}
          accountId={accountId}
          templates={templates}
          templatesLoading={tplState.loading}
          info={info}
          uid={uid}
          initialContact={person}
          onCreated={(id) => { setAdding(false); retry(); if (canEdit) setSendId(id); }}
        />
      )}
      {canEdit && (
        <SendDocumentDialog
          open={Boolean(sendDoc) && isDraft(sendDoc)}
          onOpenChange={(v) => { if (!v) setSendId(null); }}
          accountId={accountId}
          doc={sendDoc}
          info={info}
          onSent={() => { const id = sendId; setSendId(null); if (id) setOpenId(id); }}
        />
      )}
      <DocumentDetailDrawer
        open={Boolean(openDoc)}
        onOpenChange={(v) => { if (!v) setOpenId(null); }}
        accountId={accountId}
        doc={openDoc}
        contactName={person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || person.email || "" : ""}
        canEdit={canEdit}
        uid={uid}
        onOpenEditor={(d) => navigate(`/account/${accountId}/documents/${d.id}`)}
        onCreated={(id) => navigate(`/account/${accountId}/documents/${id}`)}
        onSend={(d) => { setOpenId(null); setSendId(d.id); }}
      />
    </div>
  );
}
