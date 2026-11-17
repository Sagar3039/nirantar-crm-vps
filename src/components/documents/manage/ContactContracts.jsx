/**
 * "Contracts" on a contact's Documents tab: the contact's proposals / contracts with their status (live), and
 * "New from template", which creates a draft for this contact and opens it in the editor.
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileSignature, Plus, ChevronRight, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { roleLockHelp } from "@/lib/accessRequests";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { canPerform, getScopedUser, isModuleEnabled } from "@/lib/permissions";
import {
  sortDocuments, filterTemplates, isDraft, documentValue, formatMoney, recipientProgress, toMillis,
} from "./manageModel";
import { useLiveDocuments, useLiveTemplates, useSubAccountInfo, useStarterTemplates } from "./documentsData";
import { DocStatusPill, fmtDate } from "./ui";
import NewDocumentDialog from "./NewDocumentDialog";

export default function ContactContracts({ accountId, contactId, contact }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const ent = useEntitlements();
  const scoped = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const visible = isModuleEnabled(scoped, "payments") && (!ent?.ready || ent.hasModule("payments"));
  const canCreate = canPerform(scoped, "payments", "create");
  const canEdit = canPerform(scoped, "payments", "edit");
  const uid = user?.uid || auth.currentUser?.uid || null;
  const { docs, loading, error, retry } = useLiveDocuments(accountId, { contactId, enabled: visible });
  const tplState = useLiveTemplates(accountId, { enabled: visible && canCreate });
  const info = useSubAccountInfo(accountId);
  useStarterTemplates({ accountId, templatesState: tplState, canEdit: visible && canEdit, info, uid });
  const [open, setOpen] = useState(false);

  const rows = useMemo(() => sortDocuments(docs, { key: "activity", dir: "desc" }), [docs]);
  const templates = useMemo(() => filterTemplates(tplState.templates), [tplState.templates]);
  const person = useMemo(() => (contact ? { ...contact, id: contactId } : null), [contact, contactId]);

  // Locked (plan or role): keep the section, say why and how to get it, instead of hiding it.
  if (!visible) {
    const planLocked = Boolean(ent?.ready && !ent.hasModule("payments"));
    return (
      <section aria-labelledby="contact-contracts-h" className="space-y-2.5">
        <h3 id="contact-contracts-h" className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <FileSignature aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> Contracts
          <Lock aria-hidden="true" className="h-3 w-3 text-ink-4" /><span className="sr-only">(locked)</span>
        </h3>
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line px-3 py-3 text-[12.5px] text-ink-3">
          <span className="min-w-0 flex-1">
            {planLocked
              ? "Proposals and contracts are part of Payments, which isn't included in the current plan. Whoever manages billing can upgrade the plan."
              : `Proposals and contracts are part of Payments, which your role doesn't include. ${roleLockHelp(false)}`}
          </span>
          <RequestAccessButton
            variant="outline"
            size="sm"
            className="h-7 shrink-0 px-2.5 text-[12.5px]"
            accountId={accountId}
            kind={planLocked ? "plan" : "role"}
            requestKey="payments"
            label="Documents & Contracts"
          />
        </div>
      </section>
    );
  }

  const openDoc = (d) => navigate(isDraft(d) ? `/account/${accountId}/documents/${d.id}` : `/account/${accountId}/documents?doc=${d.id}`);

  return (
    <section aria-labelledby="contact-contracts-h" className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 id="contact-contracts-h" className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <FileSignature aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> Contracts{!loading && docs.length ? ` (${docs.length})` : ""}
        </h3>
        {canCreate ? (
          <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-[12.5px]" onClick={() => setOpen(true)} disabled={!person}>
            <Plus aria-hidden="true" /> New from template
          </Button>
        ) : (
          <LockedButton size="sm" className="h-7 px-2.5 text-[12.5px]" icon={Plus} label="Create documents" requestKey="payments" accountId={accountId} reason="Viewers can look but not change anything.">
            New from template
          </LockedButton>
        )}
      </div>

      {loading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading contracts">
          {[0, 1].map((i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-surface-2" />)}
        </div>
      ) : error ? (
        <p className="rounded-xl border border-line px-3 py-3 text-[12.5px] text-ink-3">
          Contracts couldn't be loaded.{" "}
          {error !== "denied" && <button type="button" onClick={retry} className="font-medium text-blue-300 hover:underline">Try again</button>}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-[12.5px] text-ink-3">
          No proposals or contracts for this contact yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((d) => {
            const v = documentValue(d);
            const p = recipientProgress(d);
            return (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => openDoc(d)}
                  className="group flex w-full items-center gap-3 rounded-xl border border-line bg-surface-1 p-3 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold text-ink">{d.name || "Untitled document"}</p>
                    <p className="mt-0.5 truncate text-[11.5px] text-ink-3">
                      {[
                        toMillis(d.sent_at) ? `Sent ${fmtDate(d.sent_at)}` : `Created ${fmtDate(d.created_at)}`,
                        !isDraft(d) && p.total ? p.label : null,
                        v.hasPricing ? formatMoney(v.total, v.currency) : null,
                      ].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <DocStatusPill status={d.status} />
                  <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4 group-hover:text-ink-3" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {canCreate && person && (
        <NewDocumentDialog
          open={open}
          onOpenChange={setOpen}
          accountId={accountId}
          templates={templates}
          templatesLoading={tplState.loading}
          info={info}
          uid={uid}
          initialTemplateId={templates[0]?.id || null}
          initialContact={person}
          onCreated={(id) => { setOpen(false); navigate(`/account/${accountId}/documents/${id}`); }}
        />
      )}
    </section>
  );
}
