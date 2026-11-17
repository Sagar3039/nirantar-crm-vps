/**
 * Documents & Contracts (GoHighLevel parity): proposals, contracts and agreements built from blocks, sent to contacts
 * for e-signature. Documents tab (status buckets, live list, row actions, detail drawer) and Templates tab.
 * Routes: /account/:accountId/documents, /documents/templates (Templates tab); ?doc=<id> opens a document's details.
 * Editing lives on /documents/:documentId and /documents/templates/:templateId (DocumentEditorPage).
 * Permissions: the Payments module. Viewers (and staff without Payments access) are read-only.
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Plus, Lock, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, EmptyState } from "@/components/app/kit";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { canPerform, getScopedUser, isModuleEnabled } from "@/lib/permissions";
import DocumentsList from "@/components/documents/manage/DocumentsList";
import TemplatesTab from "@/components/documents/manage/TemplatesTab";
import NewDocumentDialog from "@/components/documents/manage/NewDocumentDialog";
import SendDocumentDialog from "@/components/documents/manage/SendDocumentDialog";
import DocumentDetailDrawer from "@/components/documents/manage/DocumentDetailDrawer";
import {
  useLiveDocuments, useLiveTemplates, useSubAccountInfo, useContactsById, useStarterTemplates,
} from "@/components/documents/manage/documentsData";
import { contactNameOf, isDraft } from "@/components/documents/manage/manageModel";

export default function AccountDocuments() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const scoped = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const canSee = isModuleEnabled(scoped, "payments");
  const canCreate = canPerform(scoped, "payments", "create");
  const canEdit = canPerform(scoped, "payments", "edit");
  const uid = user?.uid || auth.currentUser?.uid || null;

  const onTemplatesPath = /\/documents\/templates\/?$/.test(pathname);
  const tab = onTemplatesPath || params.get("tab") === "templates" ? "templates" : "documents";
  const setTab = (key) => navigate(`/account/${accountId}/documents${key === "templates" ? "?tab=templates" : ""}`, { replace: true });

  const info = useSubAccountInfo(accountId);
  const docsState = useLiveDocuments(accountId, { enabled: canSee });
  const tplState = useLiveTemplates(accountId, { enabled: canSee });
  useStarterTemplates({ accountId, templatesState: tplState, canEdit, info, uid });
  const contactIds = useMemo(() => docsState.docs.map((d) => d.contact_id).filter(Boolean), [docsState.docs]);
  const contactsById = useContactsById(accountId, contactIds);
  const liveTemplates = useMemo(() => tplState.templates.filter((t) => !t.deleted_at), [tplState.templates]);

  const [newDoc, setNewDoc] = useState(null); // { templateId } while the New document dialog is open
  const [sendId, setSendId] = useState(null);
  const detailId = params.get("doc");
  const setDetailId = (id) => {
    const next = new URLSearchParams(params);
    if (id) next.set("doc", id); else next.delete("doc");
    setParams(next, { replace: true });
  };

  const docsById = useMemo(() => Object.fromEntries(docsState.docs.map((d) => [d.id, d])), [docsState.docs]);
  const detailDoc = detailId ? docsById[detailId] || null : null;
  const sendDoc = sendId ? docsById[sendId] || null : null;

  // A link to a document that is gone (deleted, other account) just shows the list.
  useEffect(() => {
    if (detailId && !docsState.loading && !docsState.error && !docsById[detailId]) {
      const next = new URLSearchParams(params);
      next.delete("doc");
      setParams(next, { replace: true });
    }
  }, [detailId, docsState.loading, docsState.error, docsById]);

  const editorPath = (id) => `/account/${accountId}/documents/${id}`;
  const openDoc = (d, { row = false } = {}) => (row && !isDraft(d) ? setDetailId(d.id) : navigate(editorPath(d.id)));

  if (!canSee) {
    return (
      <Page>
        <PageHeader title="Documents & Contracts" />
        <div className="panel">
          <EmptyState icon={Lock} title="You don't have access to Documents & Contracts" body="Documents are part of Payments. Ask a sub-account admin to give you access." />
        </div>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Documents & Contracts"
        description="Proposals, contracts and agreements your contacts review and sign online."
        actions={canCreate ? <Button onClick={() => setNewDoc({ templateId: null })}><Plus aria-hidden="true" /> New document</Button> : null}
      >
        <PageTabs
          items={[
            { key: "documents", label: "Documents", count: docsState.loading ? null : docsState.docs.length },
            { key: "templates", label: "Templates", count: tplState.loading ? null : liveTemplates.length },
          ]}
          value={tab}
          onChange={setTab}
        />
      </PageHeader>

      {!canEdit && (
        <p role="note" className="-mt-2 flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          View only. You can open and download documents, but not create, edit or send them.
        </p>
      )}

      {tab === "documents" ? (
        <DocumentsList
          accountId={accountId}
          docs={docsState.docs}
          loading={docsState.loading}
          error={docsState.error}
          onRetry={docsState.retry}
          contactsById={contactsById}
          canEdit={canEdit}
          canCreate={canCreate}
          uid={uid}
          onNew={() => setNewDoc({ templateId: null })}
          onOpen={openDoc}
          onDetails={(d) => setDetailId(d.id)}
          onSend={(d) => setSendId(d.id)}
          onCreated={(id) => navigate(editorPath(id))}
        />
      ) : (
        <TemplatesTab
          accountId={accountId}
          templates={tplState.templates}
          loading={tplState.loading}
          error={tplState.error}
          onRetry={tplState.retry}
          canEdit={canEdit}
          canCreate={canCreate}
          uid={uid}
          info={info}
          onUse={(t) => setNewDoc({ templateId: t.id })}
          onEdit={(t) => navigate(`/account/${accountId}/documents/templates/${t.id}`)}
          onCreated={(id) => navigate(`/account/${accountId}/documents/templates/${id}`)}
        />
      )}

      {canCreate && (
        <NewDocumentDialog
          open={Boolean(newDoc)}
          onOpenChange={(v) => { if (!v) setNewDoc(null); }}
          accountId={accountId}
          templates={liveTemplates}
          templatesLoading={tplState.loading}
          info={info}
          uid={uid}
          initialTemplateId={newDoc?.templateId || null}
          onCreated={(id) => { setNewDoc(null); navigate(editorPath(id)); }}
        />
      )}
      {canEdit && (
        <SendDocumentDialog
          open={Boolean(sendDoc) && isDraft(sendDoc)}
          onOpenChange={(v) => { if (!v) setSendId(null); }}
          accountId={accountId}
          doc={sendDoc}
          info={info}
          onSent={() => { const id = sendId; setSendId(null); if (id) setDetailId(id); }}
        />
      )}
      <DocumentDetailDrawer
        open={Boolean(detailDoc)}
        onOpenChange={(v) => { if (!v) setDetailId(null); }}
        accountId={accountId}
        doc={detailDoc}
        contactName={detailDoc ? contactNameOf(detailDoc, contactsById) : ""}
        canEdit={canEdit}
        uid={uid}
        onOpenEditor={(d) => navigate(editorPath(d.id))}
        onCreated={(id) => navigate(editorPath(id))}
        onSend={(d) => { setDetailId(null); setSendId(d.id); }}
      />
    </Page>
  );
}
