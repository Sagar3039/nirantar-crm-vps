/**
 * Editor page for a document (/account/:accountId/documents/:documentId) or a template
 * (/account/:accountId/documents/templates/:templateId): header (back, name, type, status, save state, Preview,
 * Send / Use template, more actions) and the shared DocumentEditor in the body.
 * Drafts and templates autosave (debounced, one write at a time, retried on network errors). A document is read-only
 * once it has been sent, and for people without Payments edit permission.
 */
import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowLeft, Eye, Send, Loader2, MoreHorizontal, Copy, FilePlus2, Download, Trash2, Info, PanelRight, LayoutTemplate, Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import AccessWall from "@/components/access/AccessWall";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { cn } from "@/lib/utils";
import { EmptyState, NativeSelect } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { canPerform, getScopedUser, isModuleEnabled } from "@/lib/permissions";
import { DOCUMENT_KINDS } from "../documentModel";
import { editorValueOf, isDraft, isSignDocument, canDeleteDocument, flattenFieldValues, toMillis, contactNameOf } from "./manageModel";
import { useLiveRecord, useLiveTemplates, useSubAccountInfo, useContactsById, softDeleteTemplate, updateDocument, updateTemplate } from "./documentsData";
import { duplicateAction, saveAsTemplateAction, downloadAction, deleteAction } from "./documentActions";
import { DocumentEditor } from "./external";
import { DocStatusPill, SaveIndicator, PreviewDialog, fmtDate } from "./ui";
import SendDocumentDialog from "./SendDocumentDialog";
import DocumentDetailDrawer from "./DocumentDetailDrawer";
import NewDocumentDialog from "./NewDocumentDialog";
import { reportBoundaryError } from "@/lib/errorReporting";

// Anyone who can see documents can edit them unless they are a viewer.
const LOCK_REASON = "Viewers can look but not change anything.";
const AUTOSAVE_MS = 800;
const RETRY_MS = 5000;
/** Firestore rejects `undefined`; the JSON round trip drops it (blocks are plain JSON anyway). */
const plain = (v) => JSON.parse(JSON.stringify(v));

/** One editor instance per record, so pending saves always go to the record they were made on. */
export default function DocumentEditorRoute() {
  const { documentId, templateId } = useParams();
  return <DocumentEditorPage key={templateId ? `t:${templateId}` : `d:${documentId}`} />;
}

function DocumentEditorPage() {
  const { accountId, documentId, templateId } = useParams();
  const isTemplate = Boolean(templateId);
  const id = isTemplate ? templateId : documentId;
  const coll = isTemplate ? "DocumentTemplate" : "Document";
  const navigate = useNavigate();
  const { user } = useAuth();
  const scoped = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const canSee = isModuleEnabled(scoped, "payments");
  const canEdit = canPerform(scoped, "payments", "edit");
  const canCreate = canPerform(scoped, "payments", "create");
  const uid = user?.uid || auth.currentUser?.uid || null;
  const info = useSubAccountInfo(accountId);
  const record = useLiveRecord(canSee ? coll : null, id, accountId);
  const remote = record.data && (isTemplate || isSignDocument(record.data)) ? record.data : null;
  const loadState = record.state === "ready" && !remote ? "missing" : record.state;
  const editable = Boolean(canEdit && remote && (isTemplate ? !remote.deleted_at : isDraft(remote)));
  const backTo = isTemplate ? `/account/${accountId}/documents?tab=templates` : `/account/${accountId}/documents`;

  const [value, setValueState] = useState(null);
  const [saveState, setSaveStateRaw] = useState("saved"); // saved | dirty | saving | error | denied | locked
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [useOpen, setUseOpen] = useState(false);

  const valueRef = useRef(null);
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const saveStateRef = useRef("saved");
  const editSeq = useRef(0);
  const savedSeq = useRef(0);
  const ownStamp = useRef(""); // updated_at of our last write (its echo is not a remote change)
  const timer = useRef(null);
  const queue = useRef(Promise.resolve(true));
  const saveRef = useRef(null);
  const target = useRef({ coll, id }); // fixed for this instance (see DocumentEditorRoute)
  const remoteRef = useRef(remote);
  remoteRef.current = remote;

  const setSaveState = useCallback((s) => { saveStateRef.current = s; setSaveStateRaw(s); }, []);
  const setValue = useCallback((v) => { valueRef.current = v; setValueState(v); }, []);
  const pending = useCallback(() => savedSeq.current !== editSeq.current, []);

  // Follow the saved record: on first load, whenever it can't be edited here (sent / read-only), and when someone else
  // changed it while there is nothing unsaved on this page.
  useEffect(() => {
    if (!remote) return;
    const stamp = String(remote.updated_at ?? "");
    if (!valueRef.current || !editable) {
      if (valueRef.current && pending() && !editable) {
        editSeq.current = savedSeq.current;
        setSaveState("locked");
      }
      setValue(editorValueOf(remote));
      return;
    }
    if (stamp && stamp !== ownStamp.current && !pending() && saveStateRef.current !== "saving") {
      setValue(editorValueOf(remote));
    }
  }, [remote, editable, setValue, setSaveState, pending]);

  /* ---------------------------------------------------------------- saving */
  const runSave = useCallback(async () => {
    const v = valueRef.current;
    if (!v || !editableRef.current || !pending()) return true;
    const seq = editSeq.current;
    const now = new Date().toISOString();
    const { coll: c, id: docId } = target.current;
    setSaveState("saving");
    try {
      const save = plain({ name: String(v.name || "").trim() || "Untitled", kind: v.kind || "contract", blocks: v.blocks || [], roles: v.roles || [], updated_at: now });
      // documentsData routes the write (Firestore, or the VPS with VITE_DOCUMENTS_BACKEND=postgres).
      // The sub-account of the page (the route), never the first-render `remote` (null until loaded, so every save
      // failed with "No sub-account is selected" and retried forever).
      const acc = remoteRef.current?.sub_account_id || accountId;
      await (c === "Document" ? updateDocument(docId, save, acc) : updateTemplate(docId, save, acc));
      ownStamp.current = now;
      savedSeq.current = seq;
      setSaveState(editSeq.current === seq ? "saved" : "dirty");
      return true;
    } catch (err) {
      if (err?.code === "permission-denied") {
        setSaveState(editableRef.current ? "denied" : "locked");
        toast.error(editableRef.current ? "You don't have permission to change this, so your edits can't be saved." : "This document was already sent, so it can't be changed.", { id: "doc-save" });
        return false;
      }
      if (err?.code === "not-found" || err?.status === 404) {
        setSaveState("error");
        toast.error("This was deleted, so your changes can't be saved.", { id: "doc-save" });
        return false;
      }
      if (err?.code === "invalid-argument") {
        // A request that can never succeed: report it once instead of retrying every few seconds.
        console.error("Autosave failed:", err);
        setSaveState("error");
        toast.error("Your changes can't be saved here. Reload the page and try again.", { id: "doc-save" });
        return false;
      }
      console.error("Autosave failed:", err);
      setSaveState("error");
      toast.error("Could not save changes. Check your connection - we'll keep trying.", { id: "doc-save" });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => saveRef.current?.(), RETRY_MS);
      return false;
    }
  }, [setSaveState, pending, accountId]);

  const save = useCallback(() => {
    const next = queue.current.then(runSave, runSave);
    queue.current = next.catch(() => false);
    return next;
  }, [runSave]);
  saveRef.current = save;

  const flushSave = useCallback(() => { clearTimeout(timer.current); return save(); }, [save]);

  const onChange = useCallback((nextOrUpdater) => {
    const next = typeof nextOrUpdater === "function" ? nextOrUpdater(valueRef.current) : nextOrUpdater;
    if (!editableRef.current || !next || next === valueRef.current) return;
    setValue({ ...valueRef.current, ...next });
    editSeq.current += 1;
    if (!["denied", "locked"].includes(saveStateRef.current)) setSaveState("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => saveRef.current?.(), AUTOSAVE_MS);
  }, [setValue, setSaveState]);

  // Leaving the page saves what is pending (Firestore keeps the write going after unmount).
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (pending() && editableRef.current) saveRef.current?.();
  }, [pending]);

  useEffect(() => {
    const warn = (e) => {
      if (pending() || saveStateRef.current === "saving" || saveStateRef.current === "error") { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  const leave = async (to) => {
    if (editableRef.current && pending()) {
      const ok = await flushSave();
      if (!ok && !(await confirmAction({ title: "Leave without saving?", description: "Your latest changes could not be saved. If you leave now, they are lost.", confirmText: "Leave Anyway" }))) return;
    }
    navigate(to);
  };

  /* ---------------------------------------------------------------- derived */
  const current = useMemo(() => (remote && value ? { ...remote, ...value } : remote), [remote, value]);
  const contacts = useContactsById(accountId, !isTemplate && remote?.contact_id ? [remote.contact_id] : []);
  const templatesState = useLiveTemplates(accountId, { enabled: useOpen });

  const openSend = async () => {
    const ok = await flushSave();
    if (!ok) { toast.error("Your latest changes aren't saved yet. Fix that first."); return; }
    setSendOpen(true);
  };

  if (!canSee) {
    return (
      <AccessWall
        label="Documents & Contracts"
        requestKey="payments"
        accountId={accountId}
        icon={isTemplate ? LayoutTemplate : Info}
        reason="Documents & Contracts are part of the Payments permission, which your role doesn't include."
        help="An account admin can turn on Payments for you in Settings > My Staff."
      />
    );
  }
  if (loadState === "loading" || (remote && !value)) {
    return <Shell><div role="status" aria-label="Loading" className="flex items-center gap-2 text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading…</div></Shell>;
  }
  if (loadState !== "ready" || !remote) {
    return (
      <Shell>
        <EmptyState
          icon={isTemplate ? LayoutTemplate : Info}
          title={loadState === "denied" ? "You don't have access to this" : loadState === "error" ? "This couldn't be loaded" : isTemplate ? "Template not found" : "Document not found"}
          body={loadState === "error" ? "Check your connection and try again." : "It may have been deleted, or it belongs to another account."}
          action={<Button asChild variant="outline"><Link to={backTo}><ArrowLeft aria-hidden="true" /> Back to {isTemplate ? "templates" : "documents"}</Link></Button>}
        />
      </Shell>
    );
  }

  const deletedTemplate = isTemplate && Boolean(remote.deleted_at);
  const sentDoc = !isTemplate && !isDraft(remote);
  const contactName = !isTemplate ? contactNameOf(remote, contacts) : "";

  const moreItems = isTemplate
    ? [
        !deletedTemplate && {
          label: "Delete template", icon: Trash2, danger: true, locked: !canEdit && "Delete templates",
          onSelect: async () => {
            if (!(await confirmAction({ title: `Delete "${remote.name || "Untitled template"}"?`, description: "Documents already made from it are not affected.", confirmText: "Delete Template" }))) return;
            try { await softDeleteTemplate(remote.id, remote.sub_account_id); toast.success("Template deleted"); navigate(backTo); } catch { toast.error("Could not delete the template."); }
          },
        },
      ]
    : [
        canCreate && { label: "Duplicate", icon: Copy, onSelect: async () => { if (editable) await flushSave(); const nid = await duplicateAction({ doc: current, uid }); if (nid) navigate(`/account/${accountId}/documents/${nid}`); } },
        canEdit && { label: "Save as template", icon: FilePlus2, onSelect: async () => { if (editable) await flushSave(); await saveAsTemplateAction({ doc: current, uid }); } },
        { label: "Download PDF", icon: Download, onSelect: () => downloadAction({ accountId, doc: current }) },
        canDeleteDocument(remote) && { separator: true },
        canDeleteDocument(remote) && {
          label: "Delete", icon: Trash2, danger: true, locked: !canEdit && "Delete documents",
          onSelect: async () => { clearTimeout(timer.current); editSeq.current = savedSeq.current; if (await deleteAction({ doc: remote })) navigate(backTo); },
        },
      ];
  const menu = moreItems.filter(Boolean);

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      {/* header */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface-1 px-3 py-2 sm:px-4">
        <button
          type="button"
          onClick={() => leave(backTo)}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" /> <span className="max-sm:sr-only">{isTemplate ? "Templates" : "Documents"}</span>
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2 max-md:order-last max-md:basis-full">
          {editable ? (
            <input
              aria-label={isTemplate ? "Template name" : "Document name"}
              value={value.name}
              maxLength={160}
              placeholder="Untitled"
              onChange={(e) => onChange({ ...valueRef.current, name: e.target.value })}
              className="h-8 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 text-[14px] font-semibold text-ink transition-colors hover:border-line-2 focus:border-primary/60 focus:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 sm:max-w-[420px]"
            />
          ) : (
            <h1 className="min-w-0 truncate px-2 text-[14px] font-semibold text-ink">{value.name || "Untitled"}</h1>
          )}
          {editable ? (
            <NativeSelect size="sm" aria-label="Type" className="w-[130px] shrink-0" value={value.kind} onChange={(e) => onChange({ ...valueRef.current, kind: e.target.value })}>
              {DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </NativeSelect>
          ) : null}
          {isTemplate ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-2 bg-surface-3 px-2 py-0.5 text-[11.5px] font-medium text-ink-2"><LayoutTemplate aria-hidden="true" className="h-3 w-3" /> {deletedTemplate ? "Deleted template" : "Template"}</span>
          ) : (
            <DocStatusPill status={remote.status} className="shrink-0" />
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {editable && <SaveIndicator state={saveState} onRetry={flushSave} />}
          <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => setPreviewOpen(true)}><Eye aria-hidden="true" /> <span className="max-sm:sr-only">Preview</span></Button>
          {!isTemplate && sentDoc && (
            <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => setDetailsOpen(true)}><PanelRight aria-hidden="true" /> <span className="max-sm:sr-only">Details</span></Button>
          )}
          {!isTemplate && !sentDoc && (canEdit ? (
            <Button type="button" size="sm" className="h-8" onClick={openSend} disabled={saveState === "saving"}><Send aria-hidden="true" /> Send</Button>
          ) : (
            <LockedButton variant="default" size="sm" className="h-8" icon={Send} label="Send documents" requestKey="payments" accountId={accountId} reason={LOCK_REASON}>Send</LockedButton>
          ))}
          {isTemplate && !deletedTemplate && (canCreate ? (
            <Button type="button" size="sm" className="h-8" onClick={async () => { if (editable) await flushSave(); setUseOpen(true); }}>Use template</Button>
          ) : (
            <LockedButton variant="default" size="sm" className="h-8" label="Create documents" requestKey="payments" accountId={accountId} reason={LOCK_REASON}>Use template</LockedButton>
          ))}
          {menu.length > 0 && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="More actions" className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink data-[state=open]:bg-surface-3">
                  <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {menu.map((m, i) => (m.separator ? <DropdownMenuSeparator key={`s${i}`} /> : (
                  <DropdownMenuItem
                    key={m.label}
                    disabled={Boolean(m.locked)}
                    title={m.locked ? `Locked - ask an admin for '${m.locked}'` : undefined}
                    onSelect={() => m.onSelect()}
                    className={cn("text-[13px]", m.danger && "text-red-300 focus:text-red-200", m.locked && "cursor-not-allowed data-[disabled]:pointer-events-auto")}
                  >
                    <m.icon aria-hidden="true" className="h-4 w-4 opacity-80" /> {m.label}
                    {m.locked && <><Lock aria-hidden="true" className="ml-auto !size-3 text-ink-4" /><span className="sr-only">(locked)</span></>}
                  </DropdownMenuItem>
                )))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>

      {!editable && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-4 py-2 text-[13px] text-ink-2">
          <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          {sentDoc
            ? <span className="min-w-0 flex-1">Sent{toMillis(remote.sent_at) ? ` on ${fmtDate(remote.sent_at)}` : ""}, so it can't be changed. To make changes, void it and send an updated copy.</span>
            : deletedTemplate
              ? <span className="min-w-0 flex-1">This template was deleted. You can still look at it.</span>
              : <span className="min-w-0 flex-1">View only. {LOCK_REASON} An admin can give you edit access.</span>}
          {sentDoc && <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setDetailsOpen(true)}>Details and activity</Button>}
          {!sentDoc && !deletedTemplate && !canEdit && (
            <RequestAccessButton variant="outline" size="sm" className="h-7 px-2" accountId={accountId} requestKey="payments" label="Edit documents">
              Request edit access
            </RequestAccessButton>
          )}
        </div>
      )}

      {/* editor */}
      <main className="min-h-0 flex-1 overflow-auto p-2 sm:p-3" aria-label={isTemplate ? "Template editor" : "Document editor"}>
        <EditorBoundary>
          <Suspense fallback={<div role="status" aria-label="Loading editor" className="flex items-center justify-center py-20"><Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-ink-3" /></div>}>
            <DocumentEditor
              value={value}
              onChange={onChange}
              readOnly={!editable}
              accountId={accountId}
              currency={info.currency}
            />
          </Suspense>
        </EditorBoundary>
      </main>

      <PreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title={`Preview: ${value.name || "Untitled"}`}
        description={isTemplate || isDraft(remote) ? "This is what recipients see. Merge tags are filled in when it is sent." : undefined}
        doc={current}
        values={flattenFieldValues(remote.field_values)}
      />
      {!isTemplate && canEdit && (
        <SendDocumentDialog
          open={sendOpen && isDraft(remote)}
          onOpenChange={setSendOpen}
          accountId={accountId}
          doc={current}
          info={info}
          onSent={() => setDetailsOpen(true)}
        />
      )}
      {!isTemplate && (
        <DocumentDetailDrawer
          open={detailsOpen && !isDraft(remote)}
          onOpenChange={setDetailsOpen}
          accountId={accountId}
          doc={remote}
          contactName={contactName}
          canEdit={canEdit}
          uid={uid}
          onOpenEditor={() => setDetailsOpen(false)}
          onCreated={(nid) => { setDetailsOpen(false); navigate(`/account/${accountId}/documents/${nid}`); }}
          onSend={() => { setDetailsOpen(false); setSendOpen(true); }}
        />
      )}
      {isTemplate && canCreate && (
        <NewDocumentDialog
          open={useOpen}
          onOpenChange={setUseOpen}
          accountId={accountId}
          templates={templatesState.templates.some((t) => t.id === remote.id) ? templatesState.templates : [{ ...current }, ...templatesState.templates]}
          templatesLoading={templatesState.loading}
          info={info}
          uid={uid}
          initialTemplateId={remote.id}
          onCreated={(nid) => { setUseOpen(false); navigate(`/account/${accountId}/documents/${nid}`); }}
        />
      )}
    </div>
  );
}

function Shell({ children }) {
  return <div className="flex h-full min-h-[60vh] items-center justify-center bg-canvas p-6">{children}</div>;
}

/** A crash inside the editor keeps the header (and a way back) on screen. */
class EditorBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err, info) { console.error("Document editor crashed:", err); reportBoundaryError(err, info?.componentStack); }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex flex-col items-center gap-3 py-20 text-center">
          <p className="text-[14px] font-semibold text-ink">The editor couldn't be shown</p>
          <p className="max-w-sm text-[13px] text-ink-3">Your saved work is safe. Reload the page to try again.</p>
          <Button variant="outline" onClick={() => window.location.reload()}>Reload</Button>
        </div>
      );
    }
    return this.props.children;
  }
}
