import { useState, useEffect, useMemo } from "react";
import {
  X,
  Search,
  User,
  Calendar,
  Settings as SettingsIcon,
  Plus,
  Loader2,
  Trash2,
  ChevronDown
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter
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
import CustomizeCardDrawer from "./CustomizeCardDrawer";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

export default function OpportunityModal({
  open,
  onOpenChange,
  deal = null,
  pipelines = [],
  activePipelineId = null,
  contacts = [],
  accountId = null,
  prefilledStage = null,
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
  const [owner, setOwner] = useState("unassigned");
  const [followers, setFollowers] = useState("");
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
        setStage(deal.stage || "");
        setStatus(deal.status || "open");
        setExpectedCloseDate(deal.close_date ? deal.close_date.split("T")[0] : "");
        setBusinessName(deal.contact_company || "");
        setSource(deal.source || "");
        setOwner(deal.owner || "unassigned");
        setFollowers(deal.followers || "");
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
        setOwner("unassigned");
        setFollowers("");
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

    setSaving(true);
    try {
      const numericValue = Number(value.toString().replace(/[^0-9.-]+/g, "")) || 0;

      const payload = {
        title: opportunityName.trim(),
        value: numericValue,
        currency: "USD",
        pipeline_id: selectedPipelineId || activePipelineId || pipelines[0]?.id || "",
        stage: stage || currentStages[0]?.name || "New Lead",
        status: status || "open",
        probability: status === "won" ? 100 : status === "lost" || status === "abandoned" ? 0 : 50,
        close_date: expectedCloseDate || null,
        owner: owner || "unassigned",
        followers: followers || null,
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
      toast.error("Failed to save opportunity");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl z-50">
          {/* Header (Matches Screenshot 3) */}
          <div className="flex items-start justify-between px-6 pt-5 pb-3 border-b border-slate-150">
            <div>
              <DialogTitle className="text-lg font-bold text-slate-900 tracking-tight">
                {isEditing ? "Edit opportunity" : "Add new opportunity"}
              </DialogTitle>
              <p className="text-xs text-slate-500 mt-1">
                Create new opportunity by filling in details and selecting a contact
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body: Two Column Layout */}
          <div className="flex min-h-[460px] max-h-[75vh]">
            {/* Left Sidebar (Matches Screenshot 3) */}
            <div className="w-52 border-r border-slate-200 p-4 flex flex-col justify-between bg-white flex-shrink-0">
              <div className="space-y-1">
                <button
                  type="button"
                  className="w-full text-left px-3 py-2 rounded-lg text-xs font-semibold bg-blue-50/80 text-[#155eef] transition-colors"
                >
                  Opportunity details
                </button>
              </div>

              {/* Bottom: Manage fields button */}
              <button
                type="button"
                onClick={() => setShowManageFieldsDrawer(true)}
                className="flex items-center gap-2 text-xs font-semibold text-[#155eef] hover:underline pt-3 border-t border-slate-100 cursor-pointer"
              >
                <SettingsIcon className="w-4 h-4 text-[#155eef]" />
                <span>Manage fields</span>
              </button>
            </div>

            {/* Right Main Form Content (Matches Screenshot 3) */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* SECTION 1: Contact details */}
              <div className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900">Contact details</h3>

                {/* Row 1: Primary contact name * & Primary email */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Primary contact name */}
                  <div className="space-y-1.5 relative">
                    <Label className="text-xs font-medium text-slate-700">
                      Primary contact name <span className="text-rose-500">*</span>
                    </Label>

                    <div className="relative">
                      <div
                        onClick={() => setIsContactDropdownOpen(!isContactDropdownOpen)}
                        className="flex items-center justify-between w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white text-slate-800 cursor-pointer shadow-2xs hover:border-slate-300"
                      >
                        <span className={primaryContactName ? "font-medium" : "text-slate-400"}>
                          {primaryContactName || "Select contact"}
                        </span>
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      </div>

                      {/* Dropdown popup */}
                      {isContactDropdownOpen && (
                        <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-xl z-50 p-2 space-y-2 max-h-56 overflow-y-auto">
                          <div className="relative">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              value={contactSearch}
                              onChange={(e) => setContactSearch(e.target.value)}
                              placeholder="Search contacts..."
                              className="w-full pl-8 pr-2 py-1 text-xs border border-slate-200 rounded-md outline-none focus:border-[#155eef]"
                              autoFocus
                            />
                          </div>

                          <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto">
                            {filteredContacts.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => handleSelectContact(c)}
                                className="w-full text-left py-1.5 px-2 text-xs hover:bg-slate-50 rounded flex items-center justify-between"
                              >
                                <div>
                                  <p className="font-semibold text-slate-800">
                                    {c.first_name} {c.last_name}
                                  </p>
                                  {c.email && <p className="text-[10px] text-slate-400">{c.email}</p>}
                                </div>
                                {c.company && (
                                  <span className="text-[10px] text-slate-400">{c.company}</span>
                                )}
                              </button>
                            ))}

                            <button
                              type="button"
                              onClick={() => {
                                setIsContactDropdownOpen(false);
                                setShowQuickContact(true);
                              }}
                              className="w-full text-left py-2 px-2 text-xs text-[#155eef] font-semibold hover:bg-blue-50 flex items-center gap-1.5"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>+ Add new contact</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Primary email */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Primary email</Label>
                    <Input
                      type="email"
                      placeholder="Enter email"
                      value={primaryEmail}
                      onChange={(e) => setPrimaryEmail(e.target.value)}
                      className="rounded-lg text-xs h-9 border-slate-200"
                    />
                  </div>
                </div>

                {/* Row 2: Primary phone */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Primary phone</Label>
                    <Input
                      type="tel"
                      placeholder="Enter phone"
                      value={primaryPhone}
                      onChange={(e) => setPrimaryPhone(e.target.value)}
                      className="rounded-lg text-xs h-9 border-slate-200"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 2: Opportunity details */}
              <div className="space-y-4 pt-3 border-t border-slate-100">
                <h3 className="text-sm font-bold text-slate-900">Opportunity details</h3>

                {/* Row 3: Opportunity name * */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium text-slate-700">
                    Opportunity name <span className="text-rose-500">*</span>
                  </Label>
                  <Input
                    required
                    placeholder="Enter opportunity name"
                    value={opportunityName}
                    onChange={(e) => setOpportunityName(e.target.value)}
                    className="rounded-lg text-xs h-9 border-slate-200"
                  />
                </div>

                {/* Row 4: Pipeline & Stage */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Pipeline</Label>
                    <Select value={selectedPipelineId} onValueChange={handlePipelineChange}>
                      <SelectTrigger className="rounded-lg text-xs h-9 border-slate-200">
                        <SelectValue placeholder="Select pipeline" />
                      </SelectTrigger>
                      <SelectContent className="rounded-lg border-slate-200">
                        {pipelines.map((p) => (
                          <SelectItem key={p.id} value={p.id} className="text-xs">
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Stage</Label>
                    <Select value={stage} onValueChange={setStage}>
                      <SelectTrigger className="rounded-lg text-xs h-9 border-slate-200">
                        <SelectValue placeholder="Select stage" />
                      </SelectTrigger>
                      <SelectContent className="rounded-lg border-slate-200">
                        {currentStages.map((st) => (
                          <SelectItem key={st.name} value={st.name} className="text-xs">
                            {st.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Row 5: Status & Value */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Status</Label>
                    <Select value={status} onValueChange={setStatus}>
                      <SelectTrigger className="rounded-lg text-xs h-9 border-slate-200 capitalize">
                        <SelectValue placeholder="Select status" />
                      </SelectTrigger>
                      <SelectContent className="rounded-lg border-slate-200">
                        <SelectItem value="open" className="text-xs">Open</SelectItem>
                        <SelectItem value="won" className="text-xs">Won</SelectItem>
                        <SelectItem value="lost" className="text-xs">Lost</SelectItem>
                        <SelectItem value="abandoned" className="text-xs">Abandoned</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Value</Label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-500 font-medium">
                        $
                      </span>
                      <Input
                        type="text"
                        placeholder="Please Input"
                        value={value}
                        onChange={(e) => setValue(e.target.value)}
                        className="rounded-lg text-xs h-9 border-slate-200 pl-7"
                      />
                    </div>
                  </div>
                </div>

                {/* Row 6: Owner & Followers */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Owner</Label>
                    <Select value={owner} onValueChange={setOwner}>
                      <SelectTrigger className="rounded-lg text-xs h-9 border-slate-200">
                        <SelectValue placeholder="Unassigned" />
                      </SelectTrigger>
                      <SelectContent className="rounded-lg border-slate-200">
                        <SelectItem value="unassigned" className="text-xs">Unassigned</SelectItem>
                        <SelectItem value="admin" className="text-xs">Account Owner</SelectItem>
                        <SelectItem value="sales" className="text-xs">Sales Rep</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Followers</Label>
                    <Select value={followers} onValueChange={setFollowers}>
                      <SelectTrigger className="rounded-lg text-xs h-9 border-slate-200">
                        <SelectValue placeholder="Add followers" />
                      </SelectTrigger>
                      <SelectContent className="rounded-lg border-slate-200">
                        <SelectItem value="team" className="text-xs">All Team Members</SelectItem>
                        <SelectItem value="manager" className="text-xs">Sales Manager</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Row 7: Business name & Source */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Business name</Label>
                    <Input
                      placeholder="Enter business name"
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      className="rounded-lg text-xs h-9 border-slate-200"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Source</Label>
                    <Input
                      placeholder="Enter source"
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                      className="rounded-lg text-xs h-9 border-slate-200"
                    />
                  </div>
                </div>

                {/* Row 8: Expected Close Date & Tags */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Expected Close Date</Label>
                    <div className="relative">
                      <Input
                        type="date"
                        value={expectedCloseDate}
                        onChange={(e) => setExpectedCloseDate(e.target.value)}
                        className="rounded-lg text-xs h-9 border-slate-200 pr-8"
                      />
                      <Calendar className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium text-slate-700">Tags</Label>
                    <div className="flex flex-wrap items-center gap-1.5 p-1.5 border border-slate-200 rounded-lg min-h-[36px] bg-white">
                      {tags.map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-[11px] font-medium text-slate-700"
                        >
                          <span>{t}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveTag(t)}
                            className="text-slate-400 hover:text-slate-700"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        value={tagInput}
                        onChange={(e) => setTagInput(e.target.value)}
                        onKeyDown={handleAddTag}
                        placeholder={tags.length === 0 ? "Add tags (press Enter)" : ""}
                        className="text-xs outline-none flex-1 min-w-[100px] px-1"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Footer (Matches Screenshot 3) */}
          <div className="flex items-center justify-between px-6 py-4 border-t border-slate-200 bg-white">
            <div>
              {isEditing && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (confirm("Are you sure you want to delete this opportunity?")) {
                      onDelete?.(deal.id);
                      onOpenChange(false);
                    }
                  }}
                  className="text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                className="text-xs font-medium px-4 py-2 border-slate-200 hover:bg-slate-50 text-slate-700 rounded-md cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saving}
                onClick={handleSubmit}
                className="bg-[#155eef] hover:bg-[#124bba] text-white text-xs font-semibold px-5 py-2 rounded-md shadow-xs cursor-pointer gap-1.5"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isEditing ? "Save changes" : "Create"}</span>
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
        onApply={() => setShowManageFieldsDrawer(false)}
      />
    </>
  );
}
