import { useEffect, useState } from "react";
import { GitBranch, Plus, Pencil, X, Loader2, Copy, Trash2, Eye } from "lucide-react";
import { collection, query, where, getDocs, doc, addDoc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect } from "@/components/app/kit";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import PipelineManagerModal from "@/components/pipeline/PipelineManagerModal";
import { usePipelineDelete } from "@/components/pipeline/manage/DeletePipelineDialog";
import { stagesForEditing } from "@/components/pipeline/manage/stageModel";
import { deletePipelineDirect } from "@/components/pipeline/manage/pipelineAdmin";
import { normalizeStages, countDeals } from "@/lib/pipelineOps";
import { toast } from "sonner";
import { DEFAULT_LOST_REASONS } from "@/lib/crmModel";
import { loadSubAccount, saveSubAccountFields, errorText } from "./api";
import { accountOnVps } from "@/lib/vpsRecords";
import { pgCreatePipeline, pgListPipelines, pgSetDefaultPipeline, pgUpdatePipeline } from "@/lib/opportunitiesApi";

const REQUEST_KEY = "settings:opportunities-pipelines";
const VIEWER_REASON = "Viewers can look but not change anything.";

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
      // a sub-account on the VPS: its pipelines live there (src/lib/opportunitiesApi.js)
      const onVps = accountOnVps(accountId);
      const [snap, acc] = await Promise.all([
        onVps ? pgListPipelines(accountId) : getDocs(query(collection(db, "Pipeline"), where("sub_account_id", "==", accountId))),
        loadSubAccount(accountId),
      ]);
      const list = onVps ? [...snap] : snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0) || String(a.name || "").localeCompare(String(b.name || "")));
      setPipelines(list);
      setAccount(acc);
      setReasons(Array.isArray(acc?.lost_reasons) ? acc.lost_reasons : []);
      // Opportunity counts (shown per pipeline; unknown when the count is not allowed).
      Promise.all(list.map((p) => countDeals(accountId, p.id).then((n) => [p.id, n]).catch(() => [p.id, null])))
        .then((pairs) => setCounts(Object.fromEntries(pairs)));
    } catch (err) {
      toast.error(errorText(err, "Could not load pipelines."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { setLoading(true); load(); }, [accountId]);

  // The modal shows its own success / error toasts; these handlers only persist.
  // Timestamps are created_at / updated_at like every other Pipeline writer (the board orders pipelines by created_at;
  // pipelines made here used to carry only created_date and jumped to the top of the board's list).
  const savePipeline = async ({ id, name, stages, lost_reasons, moves }) => {
    if (accountOnVps(accountId)) {
      // deleted stages' moves go with the save; the server runs the stage job
      // -> { pipeline, actionId? }: the modal follows the stage job (moves / renames) with its progress toast
      const saved = await pgUpdatePipeline(accountId, id, { name, stages, ...(Array.isArray(lost_reasons) ? { lost_reasons } : {}), ...(Array.isArray(moves) && moves.length ? { moves } : {}) });
      await load();
      return saved;
    }
    const patch = { name, stages, updated_at: new Date().toISOString() };
    if (Array.isArray(lost_reasons)) patch.lost_reasons = lost_reasons;
    await updateDoc(doc(db, "Pipeline", id), patch);
    await load();
  };
  const createPipeline = async (data) => {
    const now = new Date().toISOString();
    if (accountOnVps(accountId)) {
      await pgCreatePipeline(accountId, { name: data?.name, stages: data?.stages || [], lost_reasons: Array.isArray(data?.lost_reasons) ? data.lost_reasons : [] });
      await load();
      return;
    }
    await addDoc(collection(db, "Pipeline"), {
      ...data,
      is_default: pipelines.length === 0,
      sub_account_id: accountId,
      agency_id: account?.agency_id || null,
      created_at: now,
      updated_at: now,
    });
    await load();
  };
  const duplicatePipeline = async (p) => {
    try {
      const base = `${p.name || "Pipeline"} (Copy)`;
      let name = base;
      for (let i = 2; pipelines.some((x) => x.name === name); i += 1) name = `${base} ${i}`;
      const now = new Date().toISOString();
      if (accountOnVps(accountId)) await pgCreatePipeline(accountId, { name, stages: p.stages || [], fresh_ids: true, lost_reasons: Array.isArray(p.lost_reasons) ? p.lost_reasons : [] });
      else await addDoc(collection(db, "Pipeline"), {
        name,
        // Fresh stage ids: the copy never shares stage ids with the original.
        stages: normalizeStages(stagesForEditing(p.stages || []), { freshIds: true }),
        lost_reasons: Array.isArray(p.lost_reasons) ? p.lost_reasons : [],
        is_default: false,
        sub_account_id: accountId,
        agency_id: account?.agency_id || null,
        created_at: now,
        updated_at: now,
      });
      toast.success(`Created “${name}”`);
      await load();
    } catch (err) {
      toast.error(errorText(err, "Could not duplicate the pipeline."));
    }
  };
  const writeDefault = (id) => (accountOnVps(accountId) ? pgSetDefaultPipeline(accountId, id) : Promise.all(pipelines.map((p) => updateDoc(doc(db, "Pipeline", p.id), { is_default: p.id === id }))));
  const deletePipeline = async (id) => {
    await deletePipelineDirect(id, accountId);
    await load();
  };
  const setDefault = async (id) => {
    try {
      await writeDefault(id);
      toast.success("Default pipeline updated");
      await load();
    } catch (err) {
      toast.error(errorText(err, "Could not change the default pipeline."));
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
      toast.error(errorText(err, "Could not save lost reasons."));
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
      toast.error("That lost reason already exists.");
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
      toast.success(value ? "Contacts can now have more than one open opportunity per pipeline" : "One open opportunity per contact per pipeline");
    } catch (err) {
      toast.error(errorText(err, "Could not save the setting."));
    } finally {
      setSavingSetting(false);
    }
  };

  if (loading) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const defaultPipeline = pipelines.find((p) => p.is_default) || null;
  const countLabel = (id) => {
    const n = counts[id];
    if (n === undefined || n === null) return "";
    return ` · ${n} ${n === 1 ? "opportunity" : "opportunities"}`;
  };

  const lockProps = { accountId, requestKey: REQUEST_KEY, reason: VIEWER_REASON };

  return (
    <>
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">View only. You can see the pipelines and their settings, but not add or change them.</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label="Edit pipelines">
            Request edit access
          </RequestAccessButton>
        </div>
      )}
      <Section
        flush
        title="Pipelines"
        description="Stages your opportunities move through. Deals keep their stage when you rename it."
        actions={canEdit
          ? <Button size="sm" onClick={() => setEditing({ mode: "create", pipeline: null })}><Plus aria-hidden="true" />Add Pipeline</Button>
          : <LockedButton variant="default" size="sm" icon={Plus} label="Edit pipelines" {...lockProps}>Add Pipeline</LockedButton>}
      >
        {pipelines.length === 0 ? (
          <EmptyState
            icon={GitBranch}
            title="No pipelines yet"
            body="Create a pipeline to start tracking opportunities in this sub-account."
            action={canEdit
              ? <Button size="sm" onClick={() => setEditing({ mode: "create", pipeline: null })}>Add Pipeline</Button>
              : <LockedButton variant="default" size="sm" label="Edit pipelines" {...lockProps}>Add Pipeline</LockedButton>}
          />
        ) : (
          <ul className="divide-y divide-line">
            {pipelines.map((p) => {
              const stages = stagesForEditing(p.stages || []);
              return (
                <li key={p.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
                      <span className="truncate">{p.name || "Untitled pipeline"}</span>
                      {p.is_default && <StatusPill tone="blue" dot={false}>Default</StatusPill>}
                    </p>
                    <p className="mt-0.5 truncate text-[12.5px] text-ink-3">
                      {stages.length} {stages.length === 1 ? "stage" : "stages"}{countLabel(p.id)}
                      {stages.length ? ` · ${stages.map((s) => s.name).join(" → ")}` : ""}
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1">
                      {!p.is_default && <Button variant="ghost" size="sm" onClick={() => setDefault(p.id).catch(() => null)}>Make Default</Button>}
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Duplicate ${p.name}`} title="Duplicate" onClick={() => duplicatePipeline(p)}>
                        <Copy aria-hidden="true" />
                      </Button>
                      {pipelines.length > 1 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                          aria-label={`Delete ${p.name}`}
                          title="Delete"
                          disabled={checkingId === p.id}
                          onClick={() => requestDelete(p)}
                        >
                          {checkingId === p.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                        </Button>
                      )}
                      <Button variant="outline" size="sm" onClick={() => setEditing({ mode: "edit", pipeline: p })}><Pencil aria-hidden="true" />Edit</Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Opportunity Settings" description="Rules that apply to every pipeline in this sub-account.">
        <div className="divide-y divide-line">
          <Field
            layout="row"
            className="pt-0"
            label="Default pipeline"
            hint="Opens first on the Opportunities board and is used when a new opportunity doesn't name a pipeline."
          >
            <NativeSelect
              value={defaultPipeline?.id || ""}
              disabled={!canEdit || pipelines.length === 0}
              onChange={(e) => e.target.value && setDefault(e.target.value).catch(() => null)}
            >
              {!defaultPipeline && <option value="">Choose a pipeline</option>}
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name || "Untitled pipeline"}</option>)}
            </NativeSelect>
          </Field>
          <div className="grid gap-3 py-4 pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-6">
            <div className="space-y-0.5">
              <label htmlFor="opp-allow-duplicates" className="block text-[12.5px] font-medium text-ink-2">
                Allow more than one open opportunity per contact in the same pipeline
              </label>
              <p className="text-[12px] text-ink-3">
                When off, a contact can only have one open opportunity in each pipeline. Imports skip the extra ones
                unless you choose otherwise. Won, lost and abandoned opportunities never count.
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

      <Section title="Lost Reasons" description="The choices your team picks from when an opportunity is marked lost. Every pipeline uses this list unless it has its own (Edit → Lost Reasons → Custom for this pipeline).">
        {reasons.length === 0 ? (
          <p className="text-[13px] text-ink-3">Using the default list: {DEFAULT_LOST_REASONS.join(", ")}. Add your own reasons to replace it.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {reasons.map((r) => (
              <li key={r} className="flex h-7 items-center gap-1 rounded-full border border-line-2 bg-surface-3 pl-3 pr-1 text-[12.5px] text-ink-2">
                {r}
                {canEdit && (
                  <button
                    type="button"
                    aria-label={`Remove ${r}`}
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
            <LockedButton icon={Plus} label="Edit lost reasons" {...lockProps}>Add Reason</LockedButton>
          </div>
        ) : (
          <form onSubmit={addReason} className="mt-4 flex gap-2">
            <label htmlFor="lost-reason-new" className="sr-only">New lost reason</label>
            <Input id="lost-reason-new" value={newReason} onChange={(e) => setNewReason(e.target.value)} placeholder="e.g. Chose a competitor" maxLength={80} />
            <Button type="submit" variant="outline" disabled={savingReasons || !newReason.trim()}>
              {savingReasons && <Loader2 aria-hidden="true" className="animate-spin" />}
              Add Reason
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
