import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Briefcase, Plus, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { EmptyState, StatusPill } from "@/components/app/kit";
import { cleanData } from "@/lib/cleanData";
import { useTranslation } from "@/i18n/react";
import { currencyFor, dealWriteFields, findStage, formatMoney } from "@/lib/pipelineOps";
import { canPerform, getScopedUser } from "@/lib/permissions";
import { dealStageName } from "../pipelineConstants";
import OpportunityModal from "../OpportunityModal";
import { DEAL_STATUS_LABEL, DEAL_STATUS_TONE, dealStatusOf, sortNewestFirst, stageMoveText } from "./opportunityForm";
import { fetchContactDeals, logDealActivity, useDealAccess } from "./records";
import { pgCreateDeal, pgUpdateDeal, pgListPipelines, pgDeleteDeal } from "@/lib/opportunitiesApi";
import { TabLoading, TabError, errorText } from "./shared";

const stagesOf = (pipeline) => (Array.isArray(pipeline?.stages) ? pipeline.stages : []);

/**
 * The contact page's Opportunities section: the contact's deals (pipeline, current stage name, status, value in the
 * deal's currency), "Add Opportunity" (the opportunity window prefilled with this contact) and click-to-open. Saves
 * go through dealWriteFields with the deal's pipeline; staff limited to "only assigned data" see only deals they own
 * or follow.
 * inlineStage: each open deal gets a stage menu under it (the Conversations right rail, GHL parity); headerExtra: more
 * buttons after "Add" (the rail panel's close button).
 */
export default function ContactOpportunities({ accountId, contact, subAccount = null, assignees = [], inlineStage = false, headerExtra = null, hideHeading = false }) {
  const { t } = useTranslation(inlineStage ? ["pipeline", "conversations"] : "pipeline");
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
  const lockReason = scopedUser?.isViewer ? t("modal.opps.viewer_lock") : undefined;
  const agencyId = subAccount?.agency_id || contact?.agency_id || null;
  const accountCurrency = currencyFor(subAccount);

  const load = useCallback(async () => {
    if (!accountId || !contactId || !access.ready) return;
    setError("");
    try {
      const pipes = await pgListPipelines(accountId).catch(() => []);
      setPipelines(pipes);
      const list = await fetchContactDeals({ accountId, contactId, uid: access.uid, restricted: access.restricted, includeLegacy: true, pipelines: pipes });
      setDeals(sortNewestFirst(list));
    } catch (err) {
      setDeals([]);
      setError(errorText(err, t("modal.opps.load_failed")));
    }
  }, [accountId, contactId, access.ready, access.uid, access.restricted, t]);

  useEffect(() => { load(); }, [load]);

  const pipelineById = useMemo(() => new Map(pipelines.map((p) => [p.id, p])), [pipelines]);
  const defaultPipelineId = (pipelines.find((p) => p.is_default) || pipelines[0])?.id || null;

  const openNew = () => {
    if (!pipelines.length) {
      toast.error(t("modal.opps.need_pipeline"), { description: t("modal.opps.need_pipeline_body") });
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
        // The API applies the same deal rules (stage id + name, dates) and writes the timeline entries.
        const saved = await pgUpdateDeal(accountId, id, fields);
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
        toast.success(t("modal.opps.updated"));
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
        const created = await pgCreateDeal(accountId, data); // owner / creator / restriction checks on the server too
        setDeals((list) => [created, ...(list || [])]);
        logDealActivity({
          deal: created,
          accountId,
          agencyId,
          user: access.user,
          // i18n-ignore: stored activity text (data)
          title: `New Opportunity: ${created.title}`,
          description: `Value: ${formatMoney(created.value, created.currency || accountCurrency)} in stage "${created.stage || ""}"`, // i18n-ignore: stored activity text (data)
        });
        toast.success(t("modal.opps.created"));
      }
    } catch (err) {
      console.error("Save opportunity error:", err);
      toast.error(err?.code === "permission-denied" ? t("modal.opps.no_save_permission") : t("modal.opps.save_failed"));
      throw err;
    }
  };

  const handleDelete = async (dealId) => {
    const d = (deals || []).find((x) => x.id === dealId);
    try {
      await pgDeleteDeal(accountId, dealId);
      setDeals((list) => (list || []).filter((x) => x.id !== dealId));
      toast.success(t("modal.opps.deleted"));
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? t("modal.opps.no_delete_permission") : t("modal.opps.delete_failed"));
      throw err;
    }
  };

  const count = deals?.length || 0;

  return (
    <section aria-labelledby="contact-opps-heading" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
        <h3 id="contact-opps-heading" className={hideHeading ? "sr-only" : "whitespace-nowrap text-[13px] font-semibold text-ink"}>
          {t("modal.opps.heading")}{deals ? <span className="ml-1 font-normal text-ink-3 tabular-nums">({count})</span> : null}
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Link to={`/account/${accountId}/opportunities`} className="whitespace-nowrap rounded px-1 text-[12px] font-medium text-blue-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {t("modal.opps.view_pipeline")}
          </Link>
          {canCreate && deals?.length === 0 && !error ? null : canCreate ? (
            <Button type="button" size="sm" variant="outline" onClick={openNew} disabled={!deals}>
              <Plus aria-hidden="true" />
              {t("modal.opps.add")}
            </Button>
          ) : access.ready && (
            <LockedButton size="sm" icon={Plus} label={t("modal.opps.create_label")} requestKey="opportunities:create_deals" accountId={accountId} reason={lockReason}>
              {t("modal.opps.add")}
            </LockedButton>
          )}
          {headerExtra}
        </div>
      </div>

      {error && <TabError message={error} onRetry={load} />}
      {deals === null ? (
        <TabLoading label={t("modal.opps.loading")} />
      ) : deals.length === 0 ? (
        !error && (
          <div className="rounded-xl border border-dashed border-line-2">
            <EmptyState
              compact
              icon={Briefcase}
              title={t("modal.opps.empty_title")}
              body={canCreate ? t("modal.opps.empty_body_create") : t("modal.opps.empty_body")}
              action={canCreate ? <Button type="button" size="sm" onClick={openNew}><Plus aria-hidden="true" />{t("modal.opps.add")}</Button> : null}
            />
          </div>
        )
      ) : (
        <ul className="space-y-2">
          {deals.map((d) => {
            const pipe = pipelineById.get(d.pipeline_id);
            const status = dealStatusOf(d);
            const stage = dealStageName(d, stagesOf(pipe)) || t("modal.opps.no_stage");
            return (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => setModal({ open: true, deal: d, tab: "details" })}
                  className="group flex w-full items-start justify-between gap-3 rounded-xl border border-line bg-surface-1 p-3 text-left transition-colors hover:border-line-2 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  aria-label={t("modal.opps.open_label", { title: d.title || t("modal.opps.untitled") })}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">{d.title || t("modal.opps.untitled_opportunity")}</span>
                    <span className="mt-0.5 block truncate text-[12px] text-ink-3">
                      {pipe?.name || t("modal.opps.unknown_pipeline")} · {stage}
                    </span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-2">
                      <StatusPill tone={DEAL_STATUS_TONE[status]}>{t(`modal.status.${status}`, { defaultValue: DEAL_STATUS_LABEL[status] })}</StatusPill>
                      {status === "lost" && d.lost_reason && <span className="text-[12px] text-ink-3">{t("modal.opps.reason", { reason: d.lost_reason })}</span>}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <span className="text-[13px] font-semibold tabular-nums text-ink">{formatMoney(d.value, d.currency || accountCurrency)}</span>
                    <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-4 group-hover:text-ink-3" />
                  </span>
                </button>
                {inlineStage && canEdit && status === "open" && stagesOf(pipe).length > 0 && (
                  <select
                    className="mt-1 h-7 w-full rounded-md border border-line-2 bg-surface-1 px-2 text-[12px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    aria-label={t("conversations:rail.opportunities.stage_for", { title: d.title || t("modal.opps.untitled") })}
                    value={findStage(d, stagesOf(pipe))?.id || ""}
                    onChange={(e) => { const st = stagesOf(pipe).find((x) => x.id === e.target.value); if (st) handleSave({ id: d.id, pipeline_id: d.pipeline_id, stage_id: st.id, stage: st.name }).catch(() => {}); }}
                  >
                    {!findStage(d, stagesOf(pipe)) && <option value="">{stage}</option>}
                    {stagesOf(pipe).map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                  </select>
                )}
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
