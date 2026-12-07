import AiInsightCard from "@/components/ai/AiInsightCard";
import { useEffect, useId, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { X, Settings as SettingsIcon, Loader2, Trash2, AlertTriangle, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Field, NativeSelect, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { vpsListAssignees, vpsReadSubAccount } from "@/lib/crmVpsApi";
import { lostReasonsFor } from "@/lib/crmModel";
import { pgGetContact } from "@/lib/contactsApi";
import { currencyFor, dealProbability, formatMoney } from "@/lib/pipelineOps";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { canonicalTagText } from "@/lib/tagNames";
import { addTagsCaseInsensitive } from "@/utils/validation";
import QuickContactModal from "./QuickContactModal";
import CustomizeCardDrawer from "./CustomizeCardDrawer";
import { dealStageName, stageWriteFields } from "./pipelineConstants";
import ModalTabs, { panelId, tabId } from "./modal/ModalTabs";
import ContactPicker from "./modal/ContactPicker";
import ContactQuickView from "./modal/ContactQuickView";
import CustomFieldInputs from "./modal/CustomFieldInputs";
import NotesTab from "./modal/NotesTab";
import TasksTab from "./modal/TasksTab";
import AppointmentsTab from "./modal/AppointmentsTab";
import ActivityTab from "./modal/ActivityTab";
import { useTranslation } from "@/i18n/react";
import {
  OPPORTUNITY_TABS,
  DEAL_STATUS_LABEL,
  DEAL_STATUS_TONE,
  allowsDuplicateOpportunities,
  buildDealPayload,
  changedDealFields,
  isEmptyDealChange,
  contactDisplayName,
  contactFromDeal,
  currencySymbol,
  dealStatusOf,
  emptyForm,
  findOpenDuplicate,
  formFromDeal,
  formSnapshot,
  splitName,
  validateForm,
} from "./modal/opportunityForm";
import {
  createQuickContact,
  fetchContactDeals,
  findExistingContact,
  loadOpportunityCustomFields,
  useDealAccess,
} from "./modal/records";

const TAB_LABELS = { details: "Details", notes: "Notes", tasks: "Tasks", appointments: "Appointments", activity: "Activity" }; // i18n-ignore: English fallbacks, shown via modal.window.tabs
const stageNameOf = (s) => (typeof s === "string" ? s : s?.name || "");
const sortedStages = (pipeline) =>
  Array.isArray(pipeline?.stages) ? [...pipeline.stages].filter(Boolean).sort((a, b) => (a?.order ?? 0) - (b?.order ?? 0)) : [];

/** The form as it was when the window loaded the deal (the "unchanged" snapshot), or null. */
const loadedForm = (snapshot) => {
  try {
    const f = snapshot ? JSON.parse(snapshot) : null;
    return f && typeof f === "object" ? { ...emptyForm(), ...f } : null;
  } catch {
    return null;
  }
};

const fieldLabel = "block text-[12.5px] font-medium text-ink-2";
const groupTitle = "eyebrow mb-3";

/**
 * The opportunity window (GoHighLevel style): Details, plus the contact's Notes, Tasks and Appointments and the
 * deal's Activity once the opportunity exists.
 *
 * Props: open, onOpenChange, deal (null = create), pipelines, activePipelineId, accountId, agencyId, assignees,
 * lostReasons (fallback; the list comes from lostReasonsFor(pipeline, subAccount)), subAccount (optional, else
 * loaded), contacts (optional: when given, the contact search filters this list instead of querying), prefilledStage,
 * prefilledContact (create mode), initialTab ("details" | "notes" | "tasks" | "appointments" | "activity"),
 * currency (the sub-account's currency code, else read from subAccount), canEdit / canDelete (default true: without
 * edit rights an existing opportunity opens read-only, without delete rights there is no Delete button),
 * cardConfig + onApplyCardConfig (card fields drawer), onSave(data) (returns a promise; data carries `id` when
 * editing: the caller writes it through dealWriteFields), onDelete(id), onContactCreated(contact),
 * onOpenDeal(deal) ("Open existing" on the duplicate warning; without it the window switches to that deal itself).
 * onRefreshContacts is accepted for older callers but no longer called: a contact created here is kept locally.
 */
export default function OpportunityModal({
  open,
  onOpenChange,
  deal = null,
  pipelines = [],
  activePipelineId = null,
  contacts = [],
  accountId = null,
  agencyId = null,
  subAccount: subAccountProp = null,
  prefilledStage = null,
  prefilledContact = null,
  assignees = [],
  lostReasons = [],
  cardConfig,
  onApplyCardConfig,
  onSave,
  onDelete,
  onContactCreated,
  onOpenDeal,
  initialTab = "details",
  currency: currencyProp = null,
  canEdit = true,
  canDelete = true,
}) {
  const idBase = `opp${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const navigate = useNavigate();
  const { t } = useTranslation("pipeline");
  const location = useLocation();
  const access = useDealAccess(accountId);
  const user = access.user;

  const [openedDeal, setOpenedDeal] = useState(null); // "Open existing" without an onOpenDeal handler
  const current = openedDeal || deal;
  const isEditing = Boolean(current?.id);

  const [tab, setTab] = useState("details");
  const [visited, setVisited] = useState(() => new Set(["details"]));
  const [form, setForm] = useState(() => emptyForm());
  const [baseline, setBaseline] = useState("");
  const [contact, setContact] = useState(null);
  const [contactLoading, setContactLoading] = useState(false);
  const [createdContacts, setCreatedContacts] = useState([]);
  const [quickContactDefaults, setQuickContactDefaults] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [duplicate, setDuplicate] = useState(null);
  const [dupAllowed, setDupAllowed] = useState(false);
  const [dupBlocked, setDupBlocked] = useState(false);
  const [blockedHint, setBlockedHint] = useState(false);
  const [showCardDrawer, setShowCardDrawer] = useState(false);
  const [loadedSubAccount, setLoadedSubAccount] = useState(null);
  const [customDefs, setCustomDefs] = useState([]);
  const [team, setTeam] = useState([]);

  const subAccount = subAccountProp || (loadedSubAccount && loadedSubAccount.id === accountId ? loadedSubAccount : null);
  const currency = current?.currency || currencyProp || currencyFor(subAccount);
  const readOnly = isEditing && canEdit === false;
  const symbol = currencySymbol(currency);
  const people = assignees.length ? assignees : team;

  const currentPipeline = useMemo(() => pipelines.find((p) => p.id === form.pipelineId) || null, [pipelines, form.pipelineId]);
  const stages = useMemo(() => sortedStages(currentPipeline), [currentPipeline]);
  const stageObjects = useMemo(() => stages.filter((s) => s && typeof s === "object"), [stages]);
  const stageDefault = useMemo(() => {
    const st = stageObjects.find((s) => s.name === form.stage);
    return dealProbability({ status: "open", probability: null, stage_id: st?.id || null, stage: form.stage }, stageObjects);
  }, [stageObjects, form.stage]);
  const reasons = useMemo(
    () => lostReasonsFor(currentPipeline, subAccount || (lostReasons.length ? { lost_reasons: lostReasons } : null)),
    [currentPipeline, subAccount, lostReasons]
  );
  const dirty = open && formSnapshot(form) !== baseline;
  const status = dealStatusOf({ status: form.status });

  const defaultPipelineId = () =>
    (activePipelineId && pipelines.some((p) => p.id === activePipelineId) ? activePipelineId : null) ||
    pipelines.find((p) => p.is_default)?.id ||
    pipelines[0]?.id ||
    "";

  /** Fills the form from a deal (or the create defaults) and makes that the "unchanged" state. */
  const resetFrom = (d, { tab: wantTab = "details" } = {}) => {
    const pipeId = d?.pipeline_id && pipelines.some((p) => p.id === d.pipeline_id) ? d.pipeline_id : defaultPipelineId();
    const st = sortedStages(pipelines.find((p) => p.id === pipeId));
    const stageName = d
      ? dealStageName(d, st) || stageNameOf(st[0])
      : prefilledStage && st.some((s) => stageNameOf(s) === prefilledStage) ? prefilledStage : stageNameOf(st[0]) || prefilledStage || "";
    const f = d ? formFromDeal(d, { pipelineId: pipeId, stageName }) : emptyForm({ pipelineId: pipeId, stageName });
    let c = null;
    if (d) {
      // Always the contact of THIS deal (never one left over from the previous deal).
      c = (d.contact_id && contacts.find((x) => x.id === d.contact_id)) || contactFromDeal(d);
    } else if (prefilledContact?.id) {
      c = prefilledContact;
      f.contactId = c.id;
      f.businessName = c.company || "";
      f.title = `${contactDisplayName(c)} Opportunity`;
    }
    // Staff limited to "only assigned data" can only create deals they own (firestore.rules).
    if (!d && access.restricted && access.uid) f.ownerId = access.uid;
    setForm(f);
    setBaseline(formSnapshot(f));
    setContact(c);
    setError(null);
    setDuplicate(null);
    setDupAllowed(false);
    setDupBlocked(false);
    setBlockedHint(false);
    setSaving(false);
    const startTab = d?.id && OPPORTUNITY_TABS.includes(wantTab) ? wantTab : "details";
    setTab(startTab);
    setVisited(new Set(["details", startTab]));
  };

  // Reset only when the window opens or another deal is shown. Re-renders of the parent (new `contacts`, reloaded
  // pipelines, a refreshed deal object) must not wipe what is being typed.
  useEffect(() => {
    if (!open) return;
    setOpenedDeal(null);
    resetFrom(deal, { tab: initialTab });
  }, [open, deal?.id]);

  // Pipelines that arrive after the window opened: pick the default one if nothing is chosen yet.
  // Works on the LATEST form (functional update): on open this effect runs in the same commit as the reset above,
  // and reading `form` from this render would overwrite the freshly loaded deal with the previous (empty) form.
  useEffect(() => {
    if (!open || !pipelines.length) return;
    setForm((f) => {
      if (f.pipelineId) return f;
      const pipeId = current?.pipeline_id && pipelines.some((p) => p.id === current.pipeline_id) ? current.pipeline_id : defaultPipelineId();
      const st = sortedStages(pipelines.find((p) => p.id === pipeId));
      const stageName = current ? dealStageName(current, st) || stageNameOf(st[0]) : prefilledStage && st.some((s) => stageNameOf(s) === prefilledStage) ? prefilledStage : stageNameOf(st[0]) || "";
      const next = { ...f, pipelineId: pipeId, stage: stageName };
      const before = formSnapshot(f);
      setBaseline((b) => (b === before ? formSnapshot(next) : b));
      return next;
    });
  }, [open, pipelines]);

  // Fresh contact details for the quick view (the deal only carries a copy).
  useEffect(() => {
    if (!open || !contact?._stub || !contact.id) return undefined;
    let cancelled = false;
    const id = contact.id;
    setContactLoading(true);
    pgGetContact(accountId, id)
      .then((docData) => { if (!cancelled && docData) setContact((c) => (c?.id === id ? docData : c)); })
      .catch(() => null)
      .finally(() => { if (!cancelled) setContactLoading(false); });
    return () => { cancelled = true; };
  }, [open, accountId, contact?.id, contact?._stub]);

  // Sub-account (currency, lost reasons, duplicate setting) when the caller did not pass it.
  useEffect(() => {
    if (!open || subAccountProp || !accountId || loadedSubAccount?.id === accountId) return undefined;
    let cancelled = false;
    vpsReadSubAccount(accountId).then((s) => { if (!cancelled && s) setLoadedSubAccount(s); }).catch(() => null);
    return () => { cancelled = true; };
  }, [open, accountId, subAccountProp]);

  useEffect(() => {
    if (!open || !accountId) return undefined;
    let cancelled = false;
    loadOpportunityCustomFields(accountId).then((defs) => { if (!cancelled) setCustomDefs(defs); });
    return () => { cancelled = true; };
  }, [open, accountId]);

  // Team list for owner / followers / task assignee when the caller passed none.
  useEffect(() => {
    if (!open || assignees.length || team.length || !accountId) return undefined;
    let cancelled = false;
    vpsListAssignees(accountId).then((list) => { if (!cancelled) setTeam(list || []); }).catch(() => null);
    return () => { cancelled = true; };
  }, [open, accountId, assignees.length]);

  /** An open deal of this contact in this pipeline, unless the sub-account allows duplicates. */
  const checkDuplicate = async (contactId, pipelineId) => {
    if (!contactId || !pipelineId || allowsDuplicateOpportunities(subAccount)) return null;
    const list = await fetchContactDeals({ accountId, contactId, uid: access.uid, restricted: access.restricted });
    return findOpenDuplicate(list, { contactId, pipelineId, excludeId: current?.id || null });
  };

  useEffect(() => {
    setDupAllowed(false);
    setDupBlocked(false);
  }, [form.contactId, form.pipelineId]);

  useEffect(() => {
    if (!open || isEditing || !form.contactId || !form.pipelineId || !access.ready || !accountId) {
      setDuplicate(null);
      return undefined;
    }
    let cancelled = false;
    checkDuplicate(form.contactId, form.pipelineId)
      .then((d) => { if (!cancelled) setDuplicate(d); })
      .catch(() => { if (!cancelled) setDuplicate(null); });
    return () => { cancelled = true; };
  }, [open, isEditing, form.contactId, form.pipelineId, access.ready, access.restricted, subAccount, accountId]);

  /* ------------------------------------------------------------------ form handlers ------------------------------------------------------------------ */

  const setField = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setError(null);
  };
  const setNewContact = (key, value) => {
    setForm((f) => ({ ...f, newContact: { ...f.newContact, [key]: value } }));
    setError(null);
  };

  const pickContact = (c) => {
    setContact(c);
    setForm((f) => ({
      ...f,
      contactId: c?.id || "",
      newContact: { name: "", email: "", phone: "" },
      businessName: f.businessName || c?.company || "",
      title: f.title || (c ? t("modal.window.default_title", { name: contactDisplayName(c) }) : ""),
    }));
    setError(null);
  };

  const clearContact = () => {
    setContact(null);
    setForm((f) => ({ ...f, contactId: "" }));
    requestAnimationFrame(() => document.getElementById("opp-contact")?.focus());
  };

  const rememberCreated = (c) => {
    setCreatedContacts((prev) => [c, ...prev.filter((x) => x.id !== c.id)]);
    onContactCreated?.(c);
  };

  const handlePipelineChange = (id) => {
    const st = sortedStages(pipelines.find((p) => p.id === id));
    const stage = current && id === current.pipeline_id ? dealStageName(current, st) || stageNameOf(st[0]) : stageNameOf(st[0]) || "";
    setForm((f) => ({ ...f, pipelineId: id, stage }));
    setError(null);
  };

  // Suggestions while typing a tag: the sub-account's saved tags (TagSuggestInput); an existing one typed in another
  // case is added the way it is spelled there.
  const { tags: knownTags } = useAccountTags(open ? accountId : null);
  const addTag = (raw) => {
    const clean = canonicalTagText(raw, knownTags);
    setForm((f) => ({ ...f, tagInput: "", tags: clean ? addTagsCaseInsensitive(clean, f.tags) : f.tags }));
  };

  const focusField = (fieldId) =>
    requestAnimationFrame(() => {
      const el = document.getElementById(fieldId);
      el?.focus();
      el?.scrollIntoView?.({ block: "center" });
    });

  const confirmDiscard = () =>
    confirmAction({
      title: t("modal.window.discard_title"),
      description: t("modal.window.discard_body"),
      confirmText: t("modal.window.discard_confirm"),
      cancelText: t("modal.window.keep_editing"),
    });

  const requestClose = async () => {
    if (saving) return;
    if (dirty && !(await confirmDiscard())) return;
    onOpenChange(false);
  };

  /** Leaves the window for another page (asks first when there are unsaved changes). */
  const goTo = async (path) => {
    if (dirty && !(await confirmDiscard())) return;
    onOpenChange(false);
    navigate(path);
  };

  const handleSubmit = async ({ skipDuplicateCheck = false } = {}) => {
    if (saving || readOnly) return;
    const problem = validateForm(form, { hasContact: Boolean(contact?.id) });
    if (problem) {
      setError(problem);
      setTab("details");
      focusField(problem.field);
      return;
    }
    setSaving(true);
    try {
      let c = contact;
      if (!c?.id) {
        // No contact picked: use the one with this email / phone, or create it (QuickContactModal's logic).
        const nc = form.newContact;
        try {
          c = await findExistingContact(accountId, { email: nc.email, phone: nc.phone });
          if (c) {
            toast.success(t("modal.quick_contact.existing", { name: contactDisplayName(c) }), { description: t("modal.quick_contact.existing_body") });
          } else {
            c = await createQuickContact({
              accountId,
              agencyId: agencyId || subAccount?.agency_id || null,
              fields: { name: nc.name, email: nc.email, phone: nc.phone, company: form.businessName },
              createdBy: user,
            });
            toast.success(t("modal.quick_contact.created", { name: contactDisplayName(c) }));
            rememberCreated(c);
          }
          pickContact(c);
        } catch (err) {
          console.error("Could not create the contact:", err);
          toast.error(err?.code === "permission-denied" ? t("modal.quick_contact.no_permission") : t("modal.window.contact_failed"));
          return;
        }
      }

      if (!isEditing && !skipDuplicateCheck && !dupAllowed) {
        const dup = await checkDuplicate(c.id, form.pipelineId).catch(() => null);
        if (dup) {
          setDuplicate(dup);
          setDupBlocked(true);
          setTab("details");
          toast.warning(t("modal.window.dup_toast"));
          return;
        }
      }

      const formNow = {
        ...form,
        businessName: form.businessName || c?.company || "",
        ...(!isEditing && access.restricted && access.uid ? { ownerId: access.uid } : {}),
      };
      const ctx = { deal: current, people, accountId, currency, customFieldDefs: customDefs, ownerFallback: access.restricted ? access.uid : "" };
      const payload = buildDealPayload(formNow, {
        ...ctx,
        contact: c,
        stageFields: stageWriteFields(form.stage || stageNameOf(stages[0]) || "", stages),
      });
      let toSave = payload;
      const loaded = isEditing ? loadedForm(baseline) : null;
      if (loaded) {
        // Only what was changed here is written: the rest may have been changed meanwhile by a teammate or a workflow.
        // The contact counts as changed only when another one was picked here (not when it was replaced meanwhile).
        const beforeContact = (c?.id || "") === (loaded.contactId || "") ? c : contactFromDeal(current);
        const loadedStages = sortedStages(pipelines.find((p) => p.id === loaded.pipelineId));
        const before = buildDealPayload(
          { ...loaded, businessName: loaded.businessName || beforeContact?.company || "" },
          { ...ctx, contact: beforeContact, stageFields: stageWriteFields(loaded.stage || stageNameOf(loadedStages[0]) || "", loadedStages) }
        );
        toSave = changedDealFields(before, payload);
        if (isEmptyDealChange(toSave)) {
          onOpenChange(false);
          return;
        }
      }
      await onSave?.(toSave);
      onOpenChange(false);
    } catch (err) {
      // The caller explains failed saves (toast); keep the window open so nothing typed is lost.
      console.error("Save error:", err);
    } finally {
      setSaving(false);
    }
  };

  const openExisting = async () => {
    const dup = duplicate;
    if (!dup) return;
    if (dirty && !(await confirmAction({
      title: t("modal.window.open_title"),
      description: t("modal.window.open_body"),
      confirmText: t("modal.window.open_confirm"),
      cancelText: t("modal.window.stay"),
      tone: "default",
    }))) return;
    if (onOpenDeal) {
      onOpenDeal(dup);
      return;
    }
    setOpenedDeal(dup);
    resetFrom(dup, { tab: "details" });
  };

  const createAnyway = () => {
    setDupAllowed(true);
    if (dupBlocked) {
      setDupBlocked(false);
      handleSubmit({ skipDuplicateCheck: true });
    }
  };

  const handleDelete = async () => {
    if (!current?.id) return;
    if (!(await confirmAction({
      title: t("modal.window.delete_title", { title: current.title || t("modal.window.this_opportunity") }),
      description: t("modal.window.delete_body"),
      confirmText: t("modal.window.delete_confirm"),
    }))) return;
    try {
      await onDelete?.(current.id);
      onOpenChange(false);
    } catch (err) {
      console.error("Delete error:", err);
    }
  };

  const changeTab = (key) => {
    setTab(key);
    setBlockedHint(false);
    setVisited((v) => (v.has(key) ? v : new Set([...v, key])));
  };

  /* ------------------------------------------------------------------ render ------------------------------------------------------------------ */

  const tabItems = OPPORTUNITY_TABS.map((key) => ({
    key,
    label: t(`modal.window.tabs.${key}`, { defaultValue: TAB_LABELS[key] }),
    disabled: key !== "details" && !isEditing,
    hint: t("modal.window.tab_hint"),
  }));

  // The contact tabs always show the SAVED contact of the deal (not one picked but not yet saved).
  const savedContact = isEditing
    ? (contact?.id && contact.id === current.contact_id ? contact : contactFromDeal(current))
    : null;
  const showOpenContact = Boolean(accountId && contact?.id && !location.pathname.includes(`/contacts/${contact.id}`));
  const errText = (e) => (e ? t(`modal.window.errors.${e.code}`, { defaultValue: e.message }) : undefined);
  const errFor = (fieldId) => (error?.field === fieldId ? errText(error) : undefined);
  const currentStageMissing = form.stage && !stages.some((s) => stageNameOf(s) === form.stage);
  const dupStage = duplicate ? dealStageName(duplicate, sortedStages(pipelines.find((p) => p.id === duplicate.pipeline_id))) : "";
  const tabProps = { idBase, accountId, agencyId: agencyId || subAccount?.agency_id || null, contact: savedContact, deal: current, user, people };

  const renderTab = (key) => {
    if (key === "notes") return <NotesTab {...tabProps} />;
    if (key === "tasks") return <TasksTab {...tabProps} />;
    if (key === "appointments") return <AppointmentsTab {...tabProps} onNavigate={goTo} />;
    if (key === "activity") return <ActivityTab accountId={accountId} deal={current} />;
    return null;
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => { if (v) onOpenChange(true); else requestClose(); }}>
        <DialogContent
          className="flex max-h-[92vh] max-w-3xl flex-col gap-0 overflow-hidden p-0"
          onEscapeKeyDown={(e) => {
            // Escape first closes an open contact search list, not the whole window.
            const el = document.activeElement;
            if (el?.getAttribute?.("role") === "combobox" && el.getAttribute("aria-expanded") === "true") e.preventDefault();
          }}
        >
          {/* Header + tabs */}
          <div className="border-b border-line px-6 pt-5 pr-12">
            <DialogTitle>{readOnly ? t("modal.window.opportunity") : isEditing ? t("modal.window.edit_title") : t("modal.window.add_title")}</DialogTitle>
            <DialogDescription className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              {isEditing ? (
                <>
                  <span className="truncate font-medium text-ink-2">{current.title || t("modal.window.untitled")}</span>
                  <StatusPill tone={DEAL_STATUS_TONE[dealStatusOf(current)]}>{t(`modal.status.${dealStatusOf(current)}`, { defaultValue: DEAL_STATUS_LABEL[dealStatusOf(current)] })}</StatusPill>
                  <span className="tabular-nums">{formatMoney(current.value, currency)}</span>
                </>
              ) : (
                t("modal.window.new_desc")
              )}
            </DialogDescription>
            <ModalTabs
              className="mt-3"
              idBase={idBase}
              label={t("modal.window.tabs_label")}
              items={tabItems}
              value={tab}
              onChange={changeTab}
              onBlocked={() => setBlockedHint(true)}
            />
          </div>
          {!isEditing && (
            <p
              role={blockedHint ? "status" : undefined}
              className={`border-b border-line px-6 py-2 text-[12px] ${blockedHint ? "bg-amber-500/10 text-amber-200" : "text-ink-4"}`}
            >
              {t("modal.window.locked_tabs")}
            </p>
          )}

          {/* Body */}
          <div className="min-h-[280px] flex-1 overflow-y-auto px-6 py-5">
            {/* DETAILS */}
            <div role="tabpanel" id={panelId(idBase, "details")} aria-labelledby={tabId(idBase, "details")} hidden={tab !== "details"}>
              {isEditing && current?.id ? (
                <AiInsightCard
                  kind="deal_insights"
                  accountId={accountId}
                  dealId={current.id}
                  className="mb-5"
                  records={{ deal: { title: current.title, value: current.value, currency, status: current.status, stage: current.stage, probability: current.probability, close_date: current.close_date, source: current.source, owner: current.owner_name, created_at: current.created_date || current.created_at, updated_at: current.updated_date || current.updated_at, last_stage_change: current.last_stage_change, lost_reason: current.lost_reason }, contact: { name: contactDisplayName(contact) || current.contact_name }, today: new Date().toISOString().slice(0, 10) }}
                />
              ) : null}
              {duplicate && !isEditing && !dupAllowed && (
                <div role="alert" className="mb-5 flex gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-amber-100">
                      {t("modal.window.dup_title", { name: contactDisplayName(contact) || t("modal.window.this_contact") })}
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-ink-2">
                      “{duplicate.title || t("modal.window.untitled")}”{dupStage ? ` · ${dupStage}` : ""} · {formatMoney(duplicate.value, duplicate.currency || currency)}
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={openExisting}>{t("modal.window.open_existing")}</Button>
                      <Button type="button" size="sm" variant="ghost" onClick={createAnyway} disabled={saving}>{t("modal.window.create_anyway")}</Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Contact */}
              <fieldset>
                <legend className={groupTitle}>{t("modal.window.contact")}</legend>
                {contact ? (
                  <ContactQuickView
                    contact={contact}
                    loading={contactLoading}
                    onOpen={showOpenContact ? () => goTo(`/account/${accountId}/contacts/${contact.id}`) : undefined}
                    onChange={readOnly ? undefined : clearContact}
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5 sm:col-span-2">
                      <label htmlFor="opp-contact" className={fieldLabel}>
                        {t("modal.window.primary_contact")} <span className="text-red-400" aria-hidden="true">*</span>
                      </label>
                      <ContactPicker
                        id="opp-contact"
                        accountId={accountId}
                        contacts={contacts}
                        extraContacts={createdContacts}
                        term={form.newContact.name}
                        onTermChange={(term) => setNewContact("name", term)}
                        onPick={pickContact}
                        onCreate={(term) => setQuickContactDefaults({ ...splitName(term), email: form.newContact.email, phone: form.newContact.phone, company: form.businessName })}
                        invalid={error?.field === "opp-contact"}
                        describedBy={["opp-contact-hint", error?.field === "opp-contact" ? "opp-contact-err" : null].filter(Boolean).join(" ")}
                      />
                      <p id="opp-contact-hint" className="text-[12px] text-ink-3">
                        {t("modal.window.contact_hint")}
                      </p>
                      {error?.field === "opp-contact" && <p id="opp-contact-err" role="alert" className="text-[12px] text-red-400">{errText(error)}</p>}
                    </div>
                    <Field label={t("modal.quick_contact.email")} error={errFor("opp-new-email")}>
                      <Input
                        id="opp-new-email"
                        type="email"
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={t("modal.window.email_ph")}
                        value={form.newContact.email}
                        onChange={(e) => setNewContact("email", e.target.value)}
                      />
                    </Field>
                    <Field label={t("modal.quick_contact.phone")}>
                      <Input
                        id="opp-new-phone"
                        type="tel"
                        autoComplete="off"
                        placeholder={t("modal.window.phone_ph")}
                        value={form.newContact.phone}
                        onChange={(e) => setNewContact("phone", e.target.value)}
                      />
                    </Field>
                  </div>
                )}
              </fieldset>

              {readOnly && (
                <div role="note" className="mt-5 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-3">
                  <span className="min-w-0 flex-1">{t("modal.window.read_only")}</span>
                  <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey="opportunities:edit_deals" label={t("modal.window.edit_access_label")}>
                    {t("modal.window.request_edit")}
                  </RequestAccessButton>
                </div>
              )}

              {/* Everything below is read-only without edit rights. */}
              <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
              <legend className="sr-only">{t("modal.window.details_legend")}</legend>
              {/* Deal */}
              <fieldset className="mt-6 border-t border-line pt-5">
                <legend className="sr-only">{t("modal.window.opportunity")}</legend>
                <p className={groupTitle} aria-hidden="true">{t("modal.window.opportunity")}</p>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={t("modal.window.name")} required className="sm:col-span-2" error={errFor("opp-name")}>
                    <Input
                      id="opp-name"
                      required
                      autoComplete="off"
                      placeholder={t("modal.window.name_ph")}
                      value={form.title}
                      onChange={(e) => setField("title", e.target.value)}
                    />
                  </Field>

                  <Field label={t("modal.window.pipeline")} error={errFor("opp-pipeline")}>
                    <NativeSelect id="opp-pipeline" value={form.pipelineId} onChange={(e) => handlePipelineChange(e.target.value)}>
                      {!form.pipelineId && <option value="" disabled>{t("modal.window.pick_pipeline")}</option>}
                      {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </NativeSelect>
                  </Field>
                  <Field label={t("modal.window.stage")}>
                    <NativeSelect id="opp-stage" value={form.stage} onChange={(e) => setField("stage", e.target.value)} disabled={!stages.length && !form.stage}>
                      {!form.stage && <option value="" disabled>{t("modal.window.pick_stage")}</option>}
                      {currentStageMissing && <option value={form.stage}>{form.stage}</option>}
                      {stages.map((st) => <option key={st.id || stageNameOf(st)} value={stageNameOf(st)}>{stageNameOf(st)}</option>)}
                    </NativeSelect>
                  </Field>

                  <Field label={t("modal.window.status")}>
                    <NativeSelect id="opp-status" value={form.status} onChange={(e) => setField("status", e.target.value)}>
                      <option value="open">{t("modal.status.open")}</option>
                      <option value="won">{t("modal.status.won")}</option>
                      <option value="lost">{t("modal.status.lost")}</option>
                      <option value="abandoned">{t("modal.status.abandoned")}</option>
                    </NativeSelect>
                  </Field>
                  <div className="space-y-1.5">
                    <label htmlFor="opp-value" className={fieldLabel}>{t("modal.window.value", { currency })}</label>
                    <div className="flex">
                      <span aria-hidden="true" className="inline-flex h-9 items-center rounded-l-lg border border-r-0 border-line-2 bg-surface-2 px-2.5 text-[13px] text-ink-3">
                        {symbol}
                      </span>
                      <Input
                        id="opp-value"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="0"
                        value={form.value}
                        onChange={(e) => setField("value", e.target.value)}
                        className="rounded-l-none tabular-nums"
                      />
                    </div>
                  </div>

                  <Field
                    label={t("modal.window.probability")}
                    error={errFor("opp-probability")}
                    hint={
                      status === "won" ? t("modal.window.prob_won")
                        : status === "open" ? t("modal.window.prob_open")
                          : t(`modal.window.prob_${status}`, { defaultValue: `${DEAL_STATUS_LABEL[status]} opportunities count as 0%.` }) // i18n-ignore: English fallback
                    }
                  >
                    <Input
                      id="opp-probability"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={100}
                      step={1}
                      placeholder={t("modal.window.prob_ph", { n: stageDefault })}
                      value={form.probability}
                      disabled={status !== "open"}
                      onChange={(e) => setField("probability", e.target.value)}
                      className="tabular-nums"
                    />
                  </Field>
                  <Field label={t("modal.window.close_date")}>
                    <Input
                      id="opp-close"
                      type="date"
                      value={form.closeDate}
                      onChange={(e) => setField("closeDate", e.target.value)}
                      className="tabular-nums"
                    />
                  </Field>

                  {status === "lost" && (
                    <>
                      <Field label={t("modal.window.lost_reason")} required error={errFor("opp-lost-reason")}>
                        <NativeSelect id="opp-lost-reason" value={form.lostReason} onChange={(e) => setField("lostReason", e.target.value)} required>
                          <option value="" disabled>{t("modal.window.pick_reason")}</option>
                          {form.lostReason && !reasons.includes(form.lostReason) && <option value={form.lostReason}>{form.lostReason}</option>}
                          {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
                        </NativeSelect>
                      </Field>
                      <Field label={t("modal.window.lost_note")}>
                        <Input id="opp-lost-note" autoComplete="off" placeholder={t("modal.window.optional_detail")} value={form.lostNote} onChange={(e) => setField("lostNote", e.target.value)} />
                      </Field>
                    </>
                  )}
                </div>
              </fieldset>

              {/* Ownership & details */}
              <fieldset className="mt-6 border-t border-line pt-5">
                <legend className="sr-only">{t("modal.window.details")}</legend>
                <p className={groupTitle} aria-hidden="true">{t("modal.window.details")}</p>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={t("modal.window.owner")} hint={access.restricted ? (isEditing ? t("modal.window.owner_locked") : t("modal.window.owner_self")) : undefined}>
                    <NativeSelect id="opp-owner" value={form.ownerId} onChange={(e) => setField("ownerId", e.target.value)} disabled={access.restricted}>
                      <option value="">{t("modal.window.unassigned")}</option>
                      {form.ownerId && !people.some((a) => a.id === form.ownerId) && (
                        <option value={form.ownerId}>{current?.owner_name || (form.ownerId === user?.uid ? user?.displayName || t("modal.window.me") : t("modal.window.former_member"))}</option>
                      )}
                      {people.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}{a.email && a.email !== a.name ? ` (${a.email})` : ""}</option>
                      ))}
                    </NativeSelect>
                  </Field>
                  <div className="space-y-1.5">
                    <Field label={t("modal.window.followers")}>
                      <NativeSelect
                        id="opp-followers"
                        value=""
                        onChange={(e) => {
                          const id = e.target.value;
                          if (id && !form.followerIds.includes(id)) setField("followerIds", [...form.followerIds, id]);
                        }}
                        disabled={people.filter((a) => !form.followerIds.includes(a.id)).length === 0}
                      >
                        <option value="">{people.length ? t("modal.window.add_follower") : t("modal.window.no_members")}</option>
                        {people.filter((a) => !form.followerIds.includes(a.id)).map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                      </NativeSelect>
                    </Field>
                    {form.followerIds.length > 0 && (
                      <ul className="flex flex-wrap gap-1.5 pt-1" aria-label={t("modal.window.followers")}>
                        {form.followerIds.map((id) => {
                          const person = people.find((a) => a.id === id);
                          const idx = Array.isArray(current?.follower_ids) ? current.follower_ids.indexOf(id) : -1;
                          const label = person?.name || (idx >= 0 ? current?.follower_names?.[idx] : null) || t("modal.window.former_member");
                          return (
                            <li key={id} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-4 py-0.5 pl-2 pr-1 text-[12px] text-ink-2">
                              {label}
                              <button
                                type="button"
                                aria-label={t("modal.window.remove_follower", { name: label })}
                                onClick={() => setField("followerIds", form.followerIds.filter((x) => x !== id))}
                                className="grid h-4 w-4 place-items-center rounded text-ink-4 hover:text-ink"
                              >
                                <X aria-hidden="true" className="h-3 w-3" />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  <Field label={t("modal.window.business")}>
                    <Input id="opp-business" autoComplete="off" placeholder={t("modal.window.business_ph")} value={form.businessName} onChange={(e) => setField("businessName", e.target.value)} />
                  </Field>
                  <Field label={t("modal.window.source")}>
                    <Input id="opp-source" autoComplete="off" placeholder={t("modal.window.source_ph")} value={form.source} onChange={(e) => setField("source", e.target.value)} />
                  </Field>

                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="opp-tags" className={fieldLabel}>{t("modal.window.tags")}</label>
                    <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-line-2 bg-surface-2 px-1.5 py-1 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/30">
                      {form.tags.map((tag) => (
                        <span key={tag} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-4 py-0.5 pl-2 pr-1 text-[12px] text-ink-2">
                          {tag}
                          <button
                            aria-label={t("modal.window.remove_tag", { tag })}
                            type="button"
                            onClick={() => setField("tags", form.tags.filter((x) => x !== tag))}
                            className="grid h-4 w-4 place-items-center rounded text-ink-4 hover:text-ink"
                          >
                            <X aria-hidden="true" className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                      <TagSuggestInput
                        id="opp-tags"
                        className="min-w-[120px] flex-1"
                        value={form.tagInput}
                        onChange={(v) => setField("tagInput", v)}
                        onCommit={addTag}
                        suggestions={knownTags}
                        exclude={form.tags}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.preventDefault();
                          else if (e.key === "Backspace" && !form.tagInput && form.tags.length) {
                            setField("tags", form.tags.slice(0, -1));
                          }
                        }}
                        onBlur={() => { if (form.tagInput.trim()) addTag(form.tagInput); }}
                        placeholder={form.tags.length === 0 ? t("modal.window.tag_ph") : ""}
                        inputClassName="w-full bg-transparent px-1 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </fieldset>

              {/* Custom fields */}
              <fieldset className="mt-6 border-t border-line pt-5">
                <legend className="sr-only">{t("modal.window.custom_fields")}</legend>
                <div className="mb-3 flex items-center justify-between gap-3">
                  <p className="eyebrow" aria-hidden="true">{t("modal.window.custom_fields")}</p>
                  {accountId && (
                    <button
                      type="button"
                      onClick={() => goTo(`/account/${accountId}/settings-account?tab=custom-fields`)}
                      className="inline-flex items-center gap-1 rounded text-[12px] font-medium text-blue-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      <SlidersHorizontal aria-hidden="true" className="h-3 w-3" />
                      {t("modal.window.manage_custom")}
                    </button>
                  )}
                </div>
                {customDefs.length ? (
                  <CustomFieldInputs
                    idBase={idBase}
                    defs={customDefs}
                    values={form.customValues}
                    onChange={(cf, v) => setField("customValues", { ...form.customValues, [cf.id]: v })}
                  />
                ) : (
                  <p className="text-[12.5px] text-ink-3">{t("modal.window.no_custom")}</p>
                )}
              </fieldset>
              </fieldset>
            </div>

            {/* NOTES / TASKS / APPOINTMENTS / ACTIVITY (mounted on first visit, kept while the window is open) */}
            {OPPORTUNITY_TABS.filter((k) => k !== "details").map((k) => (
              <div
                key={`${k}-${current?.id || "new"}`}
                role="tabpanel"
                id={panelId(idBase, k)}
                aria-labelledby={tabId(idBase, k)}
                hidden={tab !== k}
              >
                {isEditing && visited.has(k) && renderTab(k)}
              </div>
            ))}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-3.5">
            <div className="flex items-center gap-1">
              {tab === "details" && isEditing && onDelete && canDelete && (
                <Button type="button" variant="ghost" size="sm" onClick={handleDelete} className="text-red-300 hover:bg-red-500/10 hover:text-red-300">
                  <Trash2 aria-hidden="true" />
                  {t("modal.window.delete")}
                </Button>
              )}
              {tab === "details" && isEditing && onDelete && !canDelete && (
                <LockedButton variant="ghost" size="sm" icon={Trash2} label={t("modal.window.delete_label")} requestKey="opportunities:delete_deals" accountId={accountId}>
                  {t("modal.window.delete")}
                </LockedButton>
              )}
              {tab === "details" && onApplyCardConfig && !readOnly && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowCardDrawer(true)}>
                  <SettingsIcon aria-hidden="true" />
                  {t("modal.window.card_fields")}
                </Button>
              )}
              {tab !== "details" && dirty && (
                <p className="text-[12px] text-amber-300">{t("modal.window.unsaved_details")}</p>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={requestClose} disabled={saving}>
                {tab === "details" && !readOnly ? t("common:actions.cancel") : t("common:actions.close")}
              </Button>
              {!readOnly && (tab === "details" || dirty) && (
                <Button type="button" size="sm" disabled={saving} onClick={() => handleSubmit()}>
                  {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                  {saving ? t("modal.window.saving") : isEditing ? t("modal.window.save_changes") : t("modal.window.create")}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Create Contact (from the contact search) */}
      <QuickContactModal
        open={Boolean(quickContactDefaults)}
        onOpenChange={(v) => { if (!v) setQuickContactDefaults(null); }}
        accountId={accountId}
        agencyId={agencyId || subAccount?.agency_id || null}
        defaults={quickContactDefaults}
        onContactCreated={(c) => {
          // Kept in a local list: reloading the board here used to reset (wipe) this form.
          rememberCreated(c);
          pickContact(c);
        }}
      />

      {onApplyCardConfig && (
        <CustomizeCardDrawer
          open={showCardDrawer}
          onClose={() => setShowCardDrawer(false)}
          cardConfig={cardConfig}
          accountId={accountId}
          onApply={(cfg) => {
            onApplyCardConfig?.(cfg);
            setShowCardDrawer(false);
          }}
        />
      )}
    </>
  );
}
