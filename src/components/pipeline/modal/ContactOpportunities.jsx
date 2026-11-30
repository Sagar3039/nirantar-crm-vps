import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Briefcase, Plus, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { collection, addDoc, doc, updateDoc, setDoc, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { EmptyState, StatusPill } from "@/components/app/kit";
import { cleanData } from "@/lib/firestoreCrud";
import { dealFromLegacy } from "@/lib/crmModel";
import { currencyFor, dealWriteFields, findStage, formatMoney } from "@/lib/pipelineOps";
import { canPerform, getScopedUser } from "@/lib/permissions";
import { dealStageName } from "../pipelineConstants";
import OpportunityModal from "../OpportunityModal";
import { DEAL_STATUS_LABEL, DEAL_STATUS_TONE, dealStatusOf, sortNewestFirst, stageMoveText } from "./opportunityForm";
import { fetchContactDeals, listWhere, logDealActivity, useDealAccess } from "./records";
import { usesPgOpportunities, pgCreateDeal, pgUpdateDeal, pgListPipelines, pgDeleteDeal } from "@/lib/opportunitiesApi";
import { TabLoading, TabError, errorText } from "./shared";

const stagesOf = (pipeline) => (Array.isArray(pipeline?.stages) ? pipeline.stages : []);

/**
 * The contact page's Opportunities section: the contact's deals (pipeline, current stage name, status, value in the
 * deal's currency), "Add Opportunity" (the opportunity window prefilled with this contact) and click-to-open. Saves
 * go through dealWriteFields with the deal's pipeline; staff limited to "only assigned data" see only deals they own
 * or follow.
 */
export default function ContactOpportunities({ accountId, contact, subAccount = null, assignees = [] }) {
  const access = useDealAccess(accountId);
  const contactId = contact?.id || null;
  const [pipelines, setPipelines] = useState([]);
  const [deals, setDeals] = useState(null);
  const [error, setError] = useState("");
  const [modal, setModal] = useState({ open: false, deal: null, tab: "details" });

  const scopedUser = useMemo(() => getScopedUser(access.user, accountId), [access.user, accountId]);
  const canCreate = canPerform(scopedUser, "opportunities", "create");
  const canEdit = canPerform(scopedUser, "opportunities", "edit");
  const canDelete = canPerform(scopedUser, "opportunities", "delete");
  const lockReason = scopedUser?.isViewer ? "Viewers can look but not change anything." : undefined;
  const agencyId = subAccount?.agency_id || contact?.agency_id || null;
  const accountCurrency = currencyFor(subAccount);

  const load = useCallback(async () => {
    if (!accountId || !contactId || !access.ready) return;
    setError("");
    try {
      const pipes = await (usesPgOpportunities(accountId) ? pgListPipelines(accountId) : listWhere("Pipeline", { sub_account_id: accountId })).catch(() => []);
      setPipelines(pipes);
      const list = await fetchContactDeals({ accountId, contactId, uid: access.uid, restricted: access.restricted, includeLegacy: true, pipelines: pipes });
      setDeals(sortNewestFirst(list));
    } catch (err) {
      setDeals([]);
      setError(errorText(err, "Opportunities could not be loaded."));
    }
  }, [accountId, contactId, access.ready, access.uid, access.restricted]);

  useEffect(() => { load(); }, [load]);

  const pipelineById = useMemo(() => new Map(pipelines.map((p) => [p.id, p])), [pipelines]);
  const defaultPipelineId = (pipelines.find((p) => p.is_default) || pipelines[0])?.id || null;

  const openNew = () => {
    if (!pipelines.length) {
      toast.error("Set up a pipeline first", { description: "Open Opportunities once to create the default pipelines." });
      return;
    }
    setModal({ open: true, deal: null, tab: "details" });
  };

  /** Writes the window's data through dealWriteFields (the deal's pipeline keeps stage_id, dates, currency right). */
  const handleSave = async (payload) => {
    const { id, sub_account_id: _s, ...fields } = payload;
    const pipeline = pipelineById.get(fields.pipeline_id) || null;
    try {
      if (id) {
        const prev = (deals || []).find((d) => d.id === id) || { id };
        const patch = dealWriteFields(prev, fields, pipeline, { currency: accountCurrency });
        let saved;
        if (usesPgOpportunities(accountId)) {
          // PostgreSQL: the API applies the same deal rules (stage id + name, dates) and writes the timeline entries.
          saved = await pgUpdateDeal(accountId, id, fields);
        } else if (prev._legacy) {
          // Older Opportunity doc: written to Deal under the same id, then the old doc is removed.
          const data = cleanData({ ...dealFromLegacy(prev, patch), sub_account_id: accountId, agency_id: prev.agency_id || agencyId });
          await setDoc(doc(db, "Deal", id), data);
          await deleteDoc(doc(db, "Opportunity", id)).catch(() => null);
          saved = { id, ...data };
        } else {
          const clean = cleanData(patch);
          await updateDoc(doc(db, "Deal", id), clean);
          saved = { ...prev, ...clean };
        }
        setDeals((list) => (list || []).map((d) => (d.id === id ? saved : d)));
        // Same entries as the board: a stage move (with stage ids, which the Forecast tab's time in stage and stage
        // conversion read; 'Stage updated to "X"' without ids was invisible to them) and / or a status change.
        const prevPipeline = pipelineById.get(prev.pipeline_id) || null;
        const prevStageObj = findStage(prev, stagesOf(prevPipeline));
        const prevStage = prevStageObj?.name || dealStageName(prev, stagesOf(prevPipeline));
        const movedPipeline = Boolean(fields.pipeline_id && prev.pipeline_id && fields.pipeline_id !== prev.pipeline_id);
        const stageMoved = movedPipeline || (patch.stage_id ? patch.stage_id !== (prevStageObj?.id || prev.stage_id || null) : Boolean(patch.stage && patch.stage !== prevStage));
        const statusChanged = patch.status && patch.status !== dealStatusOf(prev);
        const log = (title, description, extra = null) => logDealActivity({ deal: saved, accountId, agencyId, user: access.user, title, description, extra });
        if (stageMoved) {
          const nextPipeline = pipelineById.get(saved.pipeline_id);
          const dest = movedPipeline && nextPipeline ? `${nextPipeline.name} › ${saved.stage}` : saved.stage;
          log(`Opportunity Moved: ${saved.title}`, stageMoveText(prevStage, dest), {
            from_stage_id: prevStageObj?.id || null,
            to_stage_id: saved.stage_id || null,
            pipeline_id: saved.pipeline_id || null,
          });
        }
        if (statusChanged) {
          log(
            `Opportunity ${saved.status === "open" ? "Reopened" : `Marked ${DEAL_STATUS_LABEL[saved.status]}`}: ${saved.title}`,
            saved.status === "lost" && saved.lost_reason ? `Lost reason: ${saved.lost_reason}${saved.lost_note ? ` - ${saved.lost_note}` : ""}` : `Status set to ${saved.status}`
          );
        }
        if (!stageMoved && !statusChanged) log(`Opportunity Updated: ${saved.title}`, "Details edited from the contact page");
        toast.success("Opportunity updated");
      } else {
        if (!access.uid) throw Object.assign(new Error("Not signed in"), { code: "permission-denied" });
        // firestore.rules: created_by is the caller; staff limited to "only assigned data" must own what they create.
        const data = cleanData(dealWriteFields(
          null,
          {
            ...fields,
            ...(access.restricted ? { owner_id: access.uid, owner_name: fields.owner_id === access.uid ? fields.owner_name : access.user?.displayName || access.user?.email || null } : {}),
            sub_account_id: accountId,
            agency_id: agencyId,
            created_by: access.uid,
          },
          pipeline,
          { currency: accountCurrency }
        ));
        let created;
        if (usesPgOpportunities(accountId)) {
          created = await pgCreateDeal(accountId, data); // owner / creator / restriction checks on the server too
        } else {
          const ref = await addDoc(collection(db, "Deal"), data);
          created = { id: ref.id, ...data };
        }
        setDeals((list) => [created, ...(list || [])]);
        logDealActivity({
          deal: created,
          accountId,
          agencyId,
          user: access.user,
          title: `New Opportunity: ${created.title}`,
          description: `Value: ${formatMoney(created.value, created.currency || accountCurrency)} in stage "${created.stage || ""}"`,
        });
        toast.success("Opportunity created");
      }
    } catch (err) {
      console.error("Save opportunity error:", err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to save opportunities." : "Could not save the opportunity. Try again.");
      throw err;
    }
  };

  const handleDelete = async (dealId) => {
    const d = (deals || []).find((x) => x.id === dealId);
    try {
      if (usesPgOpportunities(accountId)) await pgDeleteDeal(accountId, dealId);
      else await deleteDoc(doc(db, d?._legacy ? "Opportunity" : "Deal", dealId));
      setDeals((list) => (list || []).filter((x) => x.id !== dealId));
      toast.success("Opportunity deleted");
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? "You do not have permission to delete opportunities." : "Could not delete the opportunity.");
      throw err;
    }
  };

  const count = deals?.length || 0;

  return (
    <section aria-labelledby="contact-opps-heading" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id="contact-opps-heading" className="text-[13px] font-semibold text-ink">
          Opportunities{deals ? <span className="ml-1 font-normal text-ink-3 tabular-nums">({count})</span> : null}
        </h3>
        <div className="flex items-center gap-1.5">
          <Link to={`/account/${accountId}/opportunities`} className="rounded px-1 text-[12px] font-medium text-blue-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            View Pipeline
          </Link>
          {canCreate ? (
            <Button type="button" size="sm" variant="outline" onClick={openNew} disabled={!deals}>
              <Plus aria-hidden="true" />
              Add Opportunity
            </Button>
          ) : access.ready && (
            <LockedButton size="sm" icon={Plus} label="Create opportunities" requestKey="opportunities:create_deals" accountId={accountId} reason={lockReason}>
              Add Opportunity
            </LockedButton>
          )}
        </div>
      </div>

      {error && <TabError message={error} onRetry={load} />}
      {deals === null ? (
        <TabLoading label="Loading opportunities…" />
      ) : deals.length === 0 ? (
        !error && (
          <div className="rounded-xl border border-dashed border-line-2">
            <EmptyState
              compact
              icon={Briefcase}
              title="No opportunities yet"
              body={canCreate ? "Track a deal with this contact through your pipeline." : "Deals with this contact show up here."}
              action={canCreate ? <Button type="button" size="sm" onClick={openNew}><Plus aria-hidden="true" />Add Opportunity</Button> : null}
            />
          </div>
        )
      ) : (
        <ul className="space-y-2">
          {deals.map((d) => {
            const pipe = pipelineById.get(d.pipeline_id);
            const status = dealStatusOf(d);
            const stage = dealStageName(d, stagesOf(pipe)) || "No stage";
            return (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => setModal({ open: true, deal: d, tab: "details" })}
                  className="group flex w-full items-start justify-between gap-3 rounded-xl border border-line bg-surface-1 p-3 text-left transition-colors hover:border-line-2 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  aria-label={`Open opportunity ${d.title || "Untitled"}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">{d.title || "Untitled opportunity"}</span>
                    <span className="mt-0.5 block truncate text-[12px] text-ink-3">
                      {pipe?.name || "Unknown pipeline"} · {stage}
                    </span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-2">
                      <StatusPill tone={DEAL_STATUS_TONE[status]}>{DEAL_STATUS_LABEL[status]}</StatusPill>
                      {status === "lost" && d.lost_reason && <span className="text-[12px] text-ink-3">Reason: {d.lost_reason}</span>}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <span className="text-[13px] font-semibold tabular-nums text-ink">{formatMoney(d.value, d.currency || accountCurrency)}</span>
                    <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-4 group-hover:text-ink-3" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <OpportunityModal
        open={modal.open}
        onOpenChange={(v) => setModal((m) => ({ ...m, open: v }))}
        deal={modal.deal}
        initialTab={modal.tab}
        pipelines={pipelines}
        activePipelineId={modal.deal?.pipeline_id || defaultPipelineId}
        accountId={accountId}
        agencyId={agencyId}
        subAccount={subAccount}
        prefilledContact={contact}
        assignees={assignees}
        onSave={handleSave}
        onDelete={handleDelete}
        canEdit={canEdit}
        canDelete={canDelete}
        onOpenDeal={(d) => setModal({ open: true, deal: (deals || []).find((x) => x.id === d.id) || d, tab: "details" })}
      />
    </section>
  );
}
