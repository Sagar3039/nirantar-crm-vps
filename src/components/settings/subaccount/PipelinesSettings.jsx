import { useEffect, useState } from "react";
import { GitBranch, Plus, Pencil, X, Loader2, Copy, Trash2, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonForm, SkeletonList } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect } from "@/components/app/kit";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import PipelineManagerModal from "@/components/pipeline/PipelineManagerModal";
import { usePipelineDelete } from "@/components/pipeline/manage/DeletePipelineDialog";
import { stagesForEditing } from "@/components/pipeline/manage/stageModel";
import { deletePipelineDirect } from "@/components/pipeline/manage/pipelineAdmin";
import { countDeals } from "@/lib/pipelineOps";
import { toast } from "sonner";
import { DEFAULT_LOST_REASONS } from "@/lib/crmModel";
import { errorText } from "./api";
import { vpsReadSubAccount, vpsSaveSubAccount as saveSubAccountFields } from "@/lib/crmVpsApi";
import { pgCreatePipeline, pgListPipelines, pgSetDefaultPipeline, pgUpdatePipeline } from "@/lib/opportunitiesApi";
import { useTranslation } from "@/i18n/react";

const REQUEST_KEY = "settings:opportunities-pipelines";

/**
 * Settings > Opportunities & Pipelines: the sub-account's Pipeline docs (create / edit stages / duplicate / delete,
 * using the same editor as the Opportunities board), the default pipeline, the account's lost reasons
 * (SubAccount.lost_reasons, used by every pipeline without its own list, see lostReasonsFor() in src/lib/crmModel.js)
 * and opportunity settings (SubAccount.opportunity_settings).
 *
 * Without `canEdit` (viewers) the page is read-only: the add buttons stay visible but locked (LockedButton) and a note
 * at the top offers "Request edit access", so nobody wonders where the controls went.
 */
export default function PipelinesSettings({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const [pipelines, setPipelines] = useState([]);
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // { mode: "create" | "edit", pipeline }
  const [reasons, setReasons] = useState([]);
  const [newReason, setNewReason] = useState("");
  const [savingReasons, setSavingReasons] = useState(false);
  const [counts, setCounts] = useState({}); // pipelineId -> number | null
  const [savingSetting, setSavingSetting] = useState(false);

  // Reloads without the "Loading…" placeholder (only the first load shows it).
  const load = async () => {
    try {
      // the pipelines live on the VPS (src/lib/opportunitiesApi.js)
      const [rows, acc] = await Promise.all([pgListPipelines(accountId), vpsReadSubAccount(accountId)]);
      const list = [...rows];
      list.sort((a, b) => (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0) || String(a.name || "").localeCompare(String(b.name || "")));
      setPipelines(list);
      setAccount(acc);
      setReasons(Array.isArray(acc?.lost_reasons) ? acc.lost_reasons : []);
      // Opportunity counts (shown per pipeline; unknown when the count is not allowed).
      Promise.all(list.map((p) => countDeals(accountId, p.id).then((n) => [p.id, n]).catch(() => [p.id, null])))
        .then((pairs) => setCounts(Object.fromEntries(pairs)));
    } catch (err) {
      toast.error(errorText(err, t("pipelines.load_failed")));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { setLoading(true); load(); }, [accountId]);

  // The modal shows its own success / error toasts; these handlers only persist.
  // Timestamps are created_at / updated_at like every other Pipeline writer (the board orders pipelines by created_at;
  // pipelines made here used to carry only created_date and jumped to the top of the board's list).
  const savePipeline = async ({ id, name, stages, lost_reasons, moves }) => {
    {
      // deleted stages' moves go with the save; the server runs the stage job
      // -> { pipeline, actionId? }: the modal follows the stage job (moves / renames) with its progress toast
      const saved = await pgUpdatePipeline(accountId, id, { name, stages, ...(Array.isArray(lost_reasons) ? { lost_reasons } : {}), ...(Array.isArray(moves) && moves.length ? { moves } : {}) });
      await load();
      return saved;
    }
  };
  const createPipeline = async (data) => {
    await pgCreatePipeline(accountId, { name: data?.name, stages: data?.stages || [], lost_reasons: Array.isArray(data?.lost_reasons) ? data.lost_reasons : [] });
    await load();
  };
  const duplicatePipeline = async (p) => {
    try {
      const base = `${p.name || "Pipeline"} (Copy)`;
      let name = base;
      for (let i = 2; pipelines.some((x) => x.name === name); i += 1) name = `${base} ${i}`;
      await pgCreatePipeline(accountId, { name, stages: p.stages || [], fresh_ids: true, lost_reasons: Array.isArray(p.lost_reasons) ? p.lost_reasons : [] });
      toast.success(t("pipelines.duplicated", { name }));
      await load();
    } catch (err) {
      toast.error(errorText(err, t("pipelines.duplicate_failed")));
    }
  };
  const writeDefault = (id) => pgSetDefaultPipeline(accountId, id);
  const deletePipeline = async (id) => {
    await deletePipelineDirect(id, accountId);
    await load();
  };
  const setDefault = async (id) => {
    try {
      await writeDefault(id);
      toast.success(t("pipelines.default_updated"));
      await load();
    } catch (err) {
      toast.error(errorText(err, t("pipelines.default_failed")));
      throw err;
    }
  };

  const { requestDelete, checkingId, dialog: deleteDialog } = usePipelineDelete({
    accountId,
    pipelines,
    onDeletePipeline: deletePipeline,
    onSetDefaultPipeline: writeDefault, // no toast here: the delete flow reports the result
    // A pipeline with opportunities is deleted by the server job that moves them: reload once it is gone.
    onDeleted: () => { load(); },
  });

  const persistReasons = async (next) => {
    setSavingReasons(true);
    try {
      await saveSubAccountFields(accountId, { lost_reasons: next });
      setReasons(next);
      return true;
    } catch (err) {
      toast.error(errorText(err, t("pipelines.reasons_failed")));
      return false;
    } finally {
      setSavingReasons(false);
    }
  };

  const addReason = async (e) => {
    e.preventDefault();
    const r = newReason.trim();
    if (!r) return;
    if (reasons.some((x) => x.toLowerCase() === r.toLowerCase())) {
      toast.error(t("pipelines.reason_exists"));
      return;
    }
    if (await persistReasons([...reasons, r])) setNewReason("");
  };

  const allowDuplicates = account?.opportunity_settings?.allow_duplicate_opportunities === true;
  const setAllowDuplicates = async (value) => {
    setSavingSetting(true);
    try {
      await saveSubAccountFields(accountId, { "opportunity_settings.allow_duplicate_opportunities": value });
      setAccount((a) => ({ ...(a || {}), opportunity_settings: { ...(a?.opportunity_settings || {}), allow_duplicate_opportunities: value } }));
      toast.success(value ? t("pipelines.duplicates_on") : t("pipelines.duplicates_off"));
    } catch (err) {
      toast.error(errorText(err, t("pipelines.setting_failed")));
    } finally {
      setSavingSetting(false);
    }
  };

  if (loading) {
    return (
      <>
        <Section flush title={t("pipelines.title")} description={t("pipelines.description")}>
          <SkeletonList rows={3} avatar={false} label={t("common:status.loading")} />
        </Section>
        <Section title={t("pipelines.settings_title")} description={t("pipelines.settings_description")}>
          <SkeletonForm fields={3} button={false} label={t("common:status.loading")} />
        </Section>
      </>
    );
  }

  const defaultPipeline = pipelines.find((p) => p.is_default) || null;
  const countLabel = (id) => {
    const n = counts[id];
    if (n === undefined || n === null) return "";
    return ` · ${t("pipelines.opportunity_count", { count: n })}`;
  };

  const lockProps = { accountId, requestKey: REQUEST_KEY, reason: t("pipelines.viewer_reason") };

  return (
    <>
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">{t("pipelines.view_only")}</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label={t("pipelines.edit_label")}>
            {t("pipelines.request_edit_access")}
          </RequestAccessButton>
        </div>
      )}
      <Section
        flush
        title={t("pipelines.title")}
        description={t("pipelines.description")}
        actions={canEdit
          ? <Button size="sm" onClick={() => setEditing({ mode: "create", pipeline: null })}><Plus aria-hidden="true" />{t("pipelines.add")}</Button>
          : <LockedButton variant="default" size="sm" icon={Plus} label={t("pipelines.edit_label")} {...lockProps}>{t("pipelines.add")}</LockedButton>}
      >
        {pipelines.length === 0 ? (
          <EmptyState
            icon={GitBranch}
            title={t("pipelines.empty_title")}
            body={t("pipelines.empty_body")}
            action={canEdit
              ? <Button size="sm" onClick={() => setEditing({ mode: "create", pipeline: null })}>{t("pipelines.add")}</Button>
              : <LockedButton variant="default" size="sm" label={t("pipelines.edit_label")} {...lockProps}>{t("pipelines.add")}</LockedButton>}
          />
        ) : (
          <ul className="divide-y divide-line">
            {pipelines.map((p) => {
              const stages = stagesForEditing(p.stages || []);
              return (
                <li key={p.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
                      <span className="truncate">{p.name || t("pipelines.untitled")}</span>
                      {p.is_default && <StatusPill tone="blue" dot={false}>{t("pipelines.default")}</StatusPill>}
                    </p>
                    <p className="mt-0.5 truncate text-[12.5px] text-ink-3">
                      {t("pipelines.stage_count", { count: stages.length })}{countLabel(p.id)}
                      {stages.length ? ` · ${stages.map((s) => s.name).join(" → ")}` : ""}
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1">
                      {!p.is_default && <Button variant="ghost" size="sm" onClick={() => setDefault(p.id).catch(() => null)}>{t("pipelines.make_default")}</Button>}
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("pipelines.duplicate_label", { name: p.name })} title={t("pipelines.duplicate")} onClick={() => duplicatePipeline(p)}>
                        <Copy aria-hidden="true" />
                      </Button>
                      {pipelines.length > 1 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                          aria-label={t("pipelines.delete_label", { name: p.name })}
                          title={t("common:actions.delete")}
                          disabled={checkingId === p.id}
                          onClick={() => requestDelete(p)}
                        >
                          {checkingId === p.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                        </Button>
                      )}
                      <Button variant="outline" size="sm" onClick={() => setEditing({ mode: "edit", pipeline: p })}><Pencil aria-hidden="true" />{t("common:actions.edit")}</Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title={t("pipelines.settings_title")} description={t("pipelines.settings_description")}>
        <div className="divide-y divide-line">
          <Field
            layout="row"
            className="pt-0"
            label={t("pipelines.default_pipeline")}
            hint={t("pipelines.default_pipeline_hint")}
          >
            <NativeSelect
              value={defaultPipeline?.id || ""}
              disabled={!canEdit || pipelines.length === 0}
              onChange={(e) => e.target.value && setDefault(e.target.value).catch(() => null)}
            >
              {!defaultPipeline && <option value="">{t("pipelines.choose")}</option>}
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name || t("pipelines.untitled")}</option>)}
            </NativeSelect>
          </Field>
          <div className="grid gap-3 py-4 pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-6">
            <div className="space-y-0.5">
              <label htmlFor="opp-allow-duplicates" className="block text-[12.5px] font-medium text-ink-2">
                {t("pipelines.allow_duplicates")}
              </label>
              <p className="text-[12px] text-ink-3">
                {t("pipelines.allow_duplicates_hint")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {savingSetting && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-3" />}
              <Switch
                id="opp-allow-duplicates"
                checked={allowDuplicates}
                disabled={!canEdit || savingSetting}
                onCheckedChange={setAllowDuplicates}
              />
            </div>
          </div>
        </div>
      </Section>

      <Section title={t("pipelines.reasons_title")} description={t("pipelines.reasons_description")}>
        {reasons.length === 0 ? (
          <p className="text-[13px] text-ink-3">{t("pipelines.reasons_default", { list: DEFAULT_LOST_REASONS.join(", ") })}</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {reasons.map((r) => (
              <li key={r} className="flex h-7 items-center gap-1 rounded-full border border-line-2 bg-surface-3 pl-3 pr-1 text-[12.5px] text-ink-2">
                {r}
                {canEdit && (
                  <button
                    type="button"
                    aria-label={t("pipelines.remove_reason", { reason: r })}
                    disabled={savingReasons}
                    onClick={() => persistReasons(reasons.filter((x) => x !== r))}
                    className="grid h-5 w-5 place-items-center rounded-full text-ink-4 transition-colors hover:bg-surface-4 hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!canEdit ? (
          <div className="mt-4">
            <LockedButton icon={Plus} label={t("pipelines.edit_reasons_label")} {...lockProps}>{t("pipelines.add_reason")}</LockedButton>
          </div>
        ) : (
          <form onSubmit={addReason} className="mt-4 flex gap-2">
            <label htmlFor="lost-reason-new" className="sr-only">{t("pipelines.new_reason")}</label>
            <Input id="lost-reason-new" value={newReason} onChange={(e) => setNewReason(e.target.value)} placeholder={t("pipelines.new_reason_placeholder")} maxLength={80} />
            <Button type="submit" variant="outline" disabled={savingReasons || !newReason.trim()}>
              {savingReasons && <Loader2 aria-hidden="true" className="animate-spin" />}
              {t("pipelines.add_reason")}
            </Button>
          </form>
        )}
      </Section>

      <PipelineManagerModal
        open={Boolean(editing)}
        onOpenChange={(open) => { if (!open) setEditing(null); }}
        mode={editing?.mode || "create"}
        pipeline={editing?.pipeline || null}
        pipelines={pipelines}
        accountId={accountId}
        subAccount={account}
        onSavePipeline={savePipeline}
        onCreatePipeline={createPipeline}
        onDeletePipeline={deletePipeline}
        onSetDefaultPipeline={writeDefault}
      />
      {deleteDialog}
    </>
  );
}
