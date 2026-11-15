import { useState, useEffect, useMemo } from "react";
import {
  X,
  Search,
  Settings as SettingsIcon,
  Plus,
  Loader2,
  Trash2,
  ChevronDown
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import QuickContactModal from "./QuickContactModal";
import { dealStageName, stageWriteFields } from "./pipelineConstants";
import CustomizeCardDrawer from "./CustomizeCardDrawer";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";
import { NativeSelect } from "@/components/app/kit";

export default function OpportunityModal({
  open,
  onOpenChange,
  deal = null,
  pipelines = [],
  activePipelineId = null,
  contacts = [],
  accountId = null,
  prefilledStage = null,
  assignees = [],
  lostReasons = [],
  cardConfig,
  onApplyCardConfig,
  onSave,
  onDelete,
  onRefreshContacts
}) {
  const isEditing = Boolean(deal?.id);

  // Form Fields matching GoHighLevel Screenshot 3
  const [primaryContactName, setPrimaryContactName] = useState("");
  const [primaryEmail, setPrimaryEmail] = useState("");
  const [primaryPhone, setPrimaryPhone] = useState("");
  const [selectedContact, setSelectedContact] = useState(null);

  const [opportunityName, setOpportunityName] = useState("");
  const [selectedPipelineId, setSelectedPipelineId] = useState("");
  const [stage, setStage] = useState("");
  const [status, setStatus] = useState("open");
  const [value, setValue] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [followerIds, setFollowerIds] = useState([]);
  const [lostReason, setLostReason] = useState("");
  const [lostNote, setLostNote] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [source, setSource] = useState("");
  const [expectedCloseDate, setExpectedCloseDate] = useState("");
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState("");

  // Contact dropdown search
  const [contactSearch, setContactSearch] = useState("");
  const [isContactDropdownOpen, setIsContactDropdownOpen] = useState(false);
  const [showQuickContact, setShowQuickContact] = useState(false);

  // Sub-modals
  const [showManageFieldsDrawer, setShowManageFieldsDrawer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Active pipeline object
  const currentPipeline = useMemo(() => {
    return (
      pipelines.find((p) => p.id === selectedPipelineId) ||
      pipelines.find((p) => p.id === activePipelineId) ||
      pipelines[0] ||
      null
    );
  }, [pipelines, selectedPipelineId, activePipelineId]);

  const currentStages = useMemo(() => {
    if (!currentPipeline?.stages || currentPipeline.stages.length === 0) {
      return [{ name: "New Lead", color: "#3b82f6" }];
    }
    return currentPipeline.stages;
  }, [currentPipeline]);

  // Sync state on open / deal change
  useEffect(() => {
    if (open) {
      if (deal) {
        setOpportunityName(deal.title || "");
        setValue(deal.value !== undefined && deal.value !== null ? String(deal.value) : "");
        const targetPipeId = deal.pipeline_id || activePipelineId || pipelines[0]?.id || "";
        setSelectedPipelineId(targetPipeId);
        // Resolve by stage_id first so a renamed stage still shows as selected.
        const dealPipe = pipelines.find((p) => p.id === targetPipeId);
        setStage(dealStageName(deal, dealPipe?.stages || []) || "");
        setStatus(deal.status || "open");
        setExpectedCloseDate(deal.close_date ? deal.close_date.split("T")[0] : "");
        setBusinessName(deal.contact_company || "");
        setSource(deal.source || "");
        setOwnerId(deal.owner_id || "");
        setFollowerIds(Array.isArray(deal.follower_ids) ? deal.follower_ids : []);
        setLostReason(deal.lost_reason || "");
        setLostNote(deal.lost_note || "");
        setTags(Array.isArray(deal.tags) ? [...deal.tags] : []);

        setPrimaryContactName(deal.contact_name || "");
        setPrimaryEmail(deal.contact_email || "");
        setPrimaryPhone(deal.contact_phone || "");

        if (deal.contact_id) {
          const match = contacts.find((c) => c.id === deal.contact_id);
          if (match) setSelectedContact(match);
        } else {
          setSelectedContact(null);
        }
      } else {
        // Defaults for New Opportunity
        setOpportunityName("");
        setValue("");
        const defaultPipeId = activePipelineId || pipelines[0]?.id || "";
        setSelectedPipelineId(defaultPipeId);
        const pObj = pipelines.find((p) => p.id === defaultPipeId) || pipelines[0];
        const firstStageName = prefilledStage || pObj?.stages?.[0]?.name || "New Lead";
        setStage(firstStageName);
        setStatus("open");
        setExpectedCloseDate("");
        setBusinessName("");
        setSource("");
        setOwnerId("");
        setFollowerIds([]);
        setLostReason("");
        setLostNote("");
        setTags([]);
        setPrimaryContactName("");
        setPrimaryEmail("");
        setPrimaryPhone("");
        setSelectedContact(null);
      }

      setTagInput("");
      setContactSearch("");
      setIsContactDropdownOpen(false);
      setShowDeleteConfirm(false);
    }
  }, [open, deal, activePipelineId, pipelines, contacts, prefilledStage]);

  // When pipeline selection changes, ensure stage belongs to it
  const handlePipelineChange = (newPipelineId) => {
    setSelectedPipelineId(newPipelineId);
    const pipe = pipelines.find((p) => p.id === newPipelineId);
    if (pipe?.stages && pipe.stages.length > 0) {
      setStage(pipe.stages[0].name);
    }
  };

  // When a contact is chosen
  const handleSelectContact = (contact) => {
    setSelectedContact(contact);
    const fullName = `${contact.first_name || ""} ${contact.last_name || ""}`.trim();
    setPrimaryContactName(fullName || contact.company || "Contact");
    setPrimaryEmail(contact.email || "");
    setPrimaryPhone(contact.phone || "");
    if (contact.company && !businessName) {
      setBusinessName(contact.company);
    }
    // Auto-fill opportunity name if empty
    if (!opportunityName) {
      setOpportunityName(`${fullName || contact.company} Opportunity`);
    }
    setIsContactDropdownOpen(false);
    setContactSearch("");
  };

  // Filter contacts by search
  const filteredContacts = useMemo(() => {
    if (!contactSearch.trim()) return contacts.slice(0, 15);
    const q = contactSearch.toLowerCase().trim();
    return contacts
      .filter((c) => {
        const fullName = `${c.first_name || ""} ${c.last_name || ""}`.toLowerCase();
        const email = (c.email || "").toLowerCase();
        const company = (c.company || "").toLowerCase();
        return fullName.includes(q) || email.includes(q) || company.includes(q);
      })
      .slice(0, 15);
  }, [contacts, contactSearch]);

  // Tag addition
  const handleAddTag = (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      const clean = tagInput.trim().replace(/^,+|,+$/g, "");
      if (clean && !tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
        setTags((prev) => [...prev, clean]);
      }
      setTagInput("");
    }
  };

  const handleRemoveTag = (tagToRemove) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  // Submit handler
  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!opportunityName.trim()) {
      toast.error("Opportunity name is required");
      return;
    }
    if (status === "lost" && !lostReason) {
      toast.error("Pick a lost reason");
      return;
    }

    setSaving(true);
    try {
      const numericValue = Number(value.toString().replace(/[^0-9.-]+/g, "")) || 0;

      const payload = {
        title: opportunityName.trim(),
        value: numericValue,
        currency: "USD",
        pipeline_id: selectedPipelineId || activePipelineId || pipelines[0]?.id || "",
        ...stageWriteFields(stage || currentStages[0]?.name || "New Lead", currentStages),
        status: status || "open",
        probability: status === "won" ? 100 : status === "lost" || status === "abandoned" ? 0
          : typeof deal?.probability === "number" && deal.probability > 0 && deal.probability < 100 ? deal.probability : 50,
        close_date: expectedCloseDate || null,
        owner_id: ownerId || null,
        owner_name: assignees.find((a) => a.id === ownerId)?.name || null,
        follower_ids: followerIds,
        follower_names: followerIds.map((id) => assignees.find((a) => a.id === id)?.name).filter(Boolean),
        lost_reason: status === "lost" ? lostReason : null,
        lost_note: status === "lost" ? lostNote.trim() || null : null,
        source: source.trim() || null,
        tags: tags.length > 0 ? tags : [],
        contact_id: selectedContact?.id || null,
        contact_name: primaryContactName.trim() || null,
        contact_email: primaryEmail.trim() || null,
        contact_phone: primaryPhone.trim() || null,
        contact_company: businessName.trim() || null,
        sub_account_id: accountId || null
      };

      if (isEditing) {
        payload.id = deal.id;
      }

      await onSave?.(payload);
      onOpenChange(false);
    } catch (err) {
      console.error("Save error:", err);
    } finally {
      setSaving(false);
    }
  };

  const fieldLabel = "text-[12.5px] font-medium text-ink-2";
  const groupTitle = "eyebrow mb-3";

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl gap-0 overflow-hidden p-0">
          {/* Header */}
          <div className="border-b border-line px-6 pb-4 pt-5 pr-12">
            <DialogTitle>{isEditing ? "Edit Opportunity" : "Add Opportunity"}</DialogTitle>
            <DialogDescription className="mt-1">
              {isEditing
                ? "Update the deal, its stage and the contact it belongs to."
                : "Pick a contact, name the deal and choose where it starts in the pipeline."}
            </DialogDescription>
          </div>

          {/* Body */}
          <div className="max-h-[68vh] overflow-y-auto px-6 py-5">
            {/* GROUP 1: Contact */}
            <fieldset>
              <legend className={groupTitle}>Contact</legend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="relative space-y-1.5 sm:col-span-2">
                  <Label htmlFor="opp-contact" className={fieldLabel}>
                    Primary Contact <span className="text-red-400" aria-hidden="true">*</span>
                  </Label>
                  <div className="relative">
                    <button
                      id="opp-contact"
                      type="button"
                      aria-haspopup="listbox"
                      aria-expanded={isContactDropdownOpen}
                      onClick={() => setIsContactDropdownOpen(!isContactDropdownOpen)}
                      className="flex h-9 w-full items-center justify-between rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink transition-colors hover:border-[#3e3e44] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      <span className={primaryContactName ? "font-medium" : "text-ink-4"}>
                        {primaryContactName || "Select a contact"}
                      </span>
                      <ChevronDown aria-hidden="true" className="h-4 w-4 text-ink-3" />
                    </button>

                    {isContactDropdownOpen && (
                      <div className="absolute left-0 right-0 top-full z-50 mt-1 rounded-xl border border-line-2 bg-surface-2 p-1.5 shadow-xl">
                        <div className="relative mb-1">
                          <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                          <input
                            value={contactSearch}
                            onChange={(e) => setContactSearch(e.target.value)}
                            placeholder="Search contacts…"
                            aria-label="Search contacts"
                            className="h-8 w-full rounded-lg border border-line bg-surface-1 pl-8 pr-2 text-[13px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none"
                            autoFocus
                          />
                        </div>
                        <div role="listbox" className="max-h-48 overflow-y-auto">
                          {filteredContacts.length === 0 && (
                            <p className="px-2 py-3 text-center text-[12.5px] text-ink-4">No contacts match your search.</p>
                          )}
                          {filteredContacts.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              role="option"
                              aria-selected={selectedContact?.id === c.id}
                              onClick={() => handleSelectContact(c)}
                              className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left hover:bg-surface-3"
                            >
                              <span className="min-w-0">
                                <span className="block truncate text-[13px] font-medium text-ink">
                                  {c.first_name} {c.last_name}
                                </span>
                                {c.email && <span className="block truncate text-[12px] text-ink-3">{c.email}</span>}
                              </span>
                              {c.company && <span className="shrink-0 text-[12px] text-ink-4">{c.company}</span>}
                            </button>
                          ))}
                        </div>
                        <div className="mt-1 border-t border-line pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setIsContactDropdownOpen(false);
                              setShowQuickContact(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink"
                          >
                            <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                            Create Contact
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="opp-email" className={fieldLabel}>Email</Label>
                  <Input
                    id="opp-email"
                    spellCheck={false}
                    type="email"
                    autoComplete="off"
                    placeholder="name@company.com"
                    value={primaryEmail}
                    onChange={(e) => setPrimaryEmail(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="opp-phone" className={fieldLabel}>Phone</Label>
                  <Input
                    id="opp-phone"
                    type="tel"
                    autoComplete="off"
                    placeholder="Phone number"
                    value={primaryPhone}
                    onChange={(e) => setPrimaryPhone(e.target.value)}
                  />
                </div>
              </div>
            </fieldset>

            {/* GROUP 2: Deal */}
            <fieldset className="mt-6 border-t border-line pt-5">
              <legend className="sr-only">Deal</legend>
              <p className={groupTitle} aria-hidden="true">Deal</p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="opp-name" className={fieldLabel}>
                    Opportunity Name <span className="text-red-400" aria-hidden="true">*</span>
                  </Label>
                  <Input
                    id="opp-name"
                    required
                    placeholder="e.g. Invisalign treatment plan"
                    value={opportunityName}
                    onChange={(e) => setOpportunityName(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="opp-pipeline" className={fieldLabel}>Pipeline</Label>
                  <Select value={selectedPipelineId} onValueChange={handlePipelineChange}>
                    <SelectTrigger id="opp-pipeline">
                      <SelectValue placeholder="Select pipeline" />
                    </SelectTrigger>
                    <SelectContent>
                      {pipelines.map((p) => (
                        <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="opp-stage" className={fieldLabel}>Stage</Label>
                  <Select value={stage} onValueChange={setStage}>
                    <SelectTrigger id="opp-stage">
                      <SelectValue placeholder="Select stage" />
                    </SelectTrigger>
                    <SelectContent>
                      {currentStages.map((st) => (
                        <SelectItem key={st.name} value={st.name}>{st.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="opp-status" className={fieldLabel}>Status</Label>
                  <Select value={status} onValueChange={setStatus}>
                    <SelectTrigger id="opp-status">
                      <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="open">Open</SelectItem>
                      <SelectItem value="won">Won</SelectItem>
                      <SelectItem value="lost">Lost</SelectItem>
                      <SelectItem value="abandoned">Abandoned</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="opp-value" className={fieldLabel}>Value</Label>
                  <div className="relative">
                    <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-ink-4">$</span>
                    <Input
                      id="opp-value"
                      type="text"
                      inputMode="decimal"
                      placeholder="0"
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      className="pl-7 tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="opp-close" className={fieldLabel}>Expected Close Date</Label>
                  <Input
                    id="opp-close"
                    type="date"
                    value={expectedCloseDate}
                    onChange={(e) => setExpectedCloseDate(e.target.value)}
                    className="tabular-nums [color-scheme:dark]"
                  />
                </div>

                {status === "lost" && (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="opp-lost-reason" className={fieldLabel}>
                        Lost Reason <span className="text-red-400" aria-hidden="true">*</span>
                      </Label>
                      <NativeSelect id="opp-lost-reason" value={lostReason} onChange={(e) => setLostReason(e.target.value)} required>
                        <option value="" disabled>Pick a reason</option>
                        {lostReason && !lostReasons.includes(lostReason) && <option value={lostReason}>{lostReason}</option>}
                        {lostReasons.map((r) => <option key={r} value={r}>{r}</option>)}
                      </NativeSelect>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="opp-lost-note" className={fieldLabel}>Lost Note</Label>
                      <Input id="opp-lost-note" autoComplete="off" placeholder="Optional detail" value={lostNote} onChange={(e) => setLostNote(e.target.value)} />
                    </div>
                  </>
                )}
              </div>
            </fieldset>

            {/* GROUP 3: Ownership & details */}
            <fieldset className="mt-6 border-t border-line pt-5">
              <legend className="sr-only">Details</legend>
              <p className={groupTitle} aria-hidden="true">Details</p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="opp-owner" className={fieldLabel}>Owner</Label>
                  <NativeSelect id="opp-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                    <option value="">Unassigned</option>
                    {ownerId && !assignees.some((a) => a.id === ownerId) && (
                      <option value={ownerId}>{deal?.owner_name || "Former team member"}</option>
                    )}
                    {assignees.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}{a.email && a.email !== a.name ? ` (${a.email})` : ""}</option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="opp-followers" className={fieldLabel}>Followers</Label>
                  <NativeSelect
                    id="opp-followers"
                    value=""
                    onChange={(e) => {
                      const id = e.target.value;
                      if (id && !followerIds.includes(id)) setFollowerIds((prev) => [...prev, id]);
                    }}
                    disabled={assignees.filter((a) => !followerIds.includes(a.id)).length === 0}
                  >
                    <option value="">{assignees.length ? "Add a follower" : "No team members found"}</option>
                    {assignees.filter((a) => !followerIds.includes(a.id)).map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </NativeSelect>
                  {followerIds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {followerIds.map((id) => {
                        const person = assignees.find((a) => a.id === id);
                        const label = person?.name || deal?.follower_names?.[deal?.follower_ids?.indexOf(id)] || "Former team member";
                        return (
                          <span key={id} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-4 py-0.5 pl-2 pr-1 text-[12px] text-ink-2">
                            {label}
                            <button
                              type="button"
                              aria-label={`Remove follower ${label}`}
                              onClick={() => setFollowerIds((prev) => prev.filter((x) => x !== id))}
                              className="grid h-4 w-4 place-items-center rounded text-ink-4 hover:text-ink"
                            >
                              <X aria-hidden="true" className="h-3 w-3" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="opp-business" className={fieldLabel}>Business Name</Label>
                  <Input
                    id="opp-business"
                    autoComplete="off"
                    placeholder="Company or practice"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="opp-source" className={fieldLabel}>Source</Label>
                  <Input
                    id="opp-source"
                    autoComplete="off"
                    placeholder="e.g. Referral, Website"
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="opp-tags" className={fieldLabel}>Tags</Label>
                  <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-line-2 bg-surface-2 px-1.5 py-1 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/30">
                    {tags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-4 py-0.5 pl-2 pr-1 text-[12px] text-ink-2"
                      >
                        {t}
                        <button
                          aria-label={`Remove tag ${t}`}
                          type="button"
                          onClick={() => handleRemoveTag(t)}
                          className="grid h-4 w-4 place-items-center rounded text-ink-4 hover:text-ink"
                        >
                          <X aria-hidden="true" className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                    <input
                      id="opp-tags"
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={handleAddTag}
                      placeholder={tags.length === 0 ? "Type a tag and press Enter" : ""}
                      className="min-w-[120px] flex-1 bg-transparent px-1 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
                    />
                  </div>
                </div>
              </div>
            </fieldset>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-3.5">
            <div className="flex items-center gap-1">
              {isEditing && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    if (await confirmAction({ title: "Delete this opportunity?", description: "The opportunity is permanently deleted. This cannot be undone.", confirmText: "Delete Opportunity" })) {
                      onDelete?.(deal.id);
                      onOpenChange(false);
                    }
                  }}
                  className="text-red-300 hover:bg-red-500/10 hover:text-red-300"
                >
                  <Trash2 aria-hidden="true" />
                  Delete
                </Button>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowManageFieldsDrawer(true)}>
                <SettingsIcon aria-hidden="true" />
                Manage Fields
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={saving} onClick={handleSubmit}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {saving ? "Saving…" : isEditing ? "Save Changes" : "Create Opportunity"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Quick Contact Modal */}
      <QuickContactModal
        open={showQuickContact}
        onOpenChange={setShowQuickContact}
        accountId={accountId}
        onContactCreated={(newContact) => {
          handleSelectContact(newContact);
          onRefreshContacts?.();
        }}
      />

      {/* Customize Card Drawer triggered from Opportunity Modal */}
      <CustomizeCardDrawer
        open={showManageFieldsDrawer}
        onClose={() => setShowManageFieldsDrawer(false)}
        cardConfig={cardConfig}
        accountId={accountId}
        onApply={(cfg) => {
          onApplyCardConfig?.(cfg);
          setShowManageFieldsDrawer(false);
        }}
      />
    </>
  );
}
