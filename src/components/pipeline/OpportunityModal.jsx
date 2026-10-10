import { useState, useEffect, useMemo } from "react";
import {
  X,
  Search,
  User,
  Building2,
  Mail,
  Calendar,
  DollarSign,
  Percent,
  Tag as TagIcon,
  FileText,
  Trash2,
  Plus,
  UserPlus,
  Loader2,
  Layers,
  Sparkles
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { getInitials, getAvatarBgColor } from "./pipelineConstants";
import QuickContactModal from "./QuickContactModal";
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
  onSave,
  onDelete,
  onRefreshContacts
}) {
  const isEditing = Boolean(deal?.id);

  // Form State
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  const [selectedPipelineId, setSelectedPipelineId] = useState("");
  const [stage, setStage] = useState("");
  const [status, setStatus] = useState("open");
  const [probability, setProbability] = useState(50);
  const [closeDate, setCloseDate] = useState("");
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState("");

  // Contact Selection State
  const [selectedContact, setSelectedContact] = useState(null);
  const [contactSearch, setContactSearch] = useState("");
  const [isContactDropdownOpen, setIsContactDropdownOpen] = useState(false);
  const [showQuickContact, setShowQuickContact] = useState(false);

  // UI state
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
      return [{ name: "Lead In", color: "#3b82f6" }];
    }
    return currentPipeline.stages;
  }, [currentPipeline]);

  // Sync state when deal or modal open changes
  useEffect(() => {
    if (open) {
      if (deal) {
        setTitle(deal.title || "");
        setValue(deal.value !== undefined && deal.value !== null ? String(deal.value) : "");
        const targetPipeId = deal.pipeline_id || activePipelineId || pipelines[0]?.id || "";
        setSelectedPipelineId(targetPipeId);
        setStage(deal.stage || "");
        setStatus(deal.status || "open");
        setProbability(typeof deal.probability === "number" ? deal.probability : deal.status === "won" ? 100 : 50);
        setCloseDate(deal.close_date ? deal.close_date.split("T")[0] : "");
        setNotes(deal.notes || "");
        setTags(Array.isArray(deal.tags) ? [...deal.tags] : []);

        // Find associated contact if available
        if (deal.contact_id) {
          const match = contacts.find((c) => c.id === deal.contact_id);
          if (match) {
            setSelectedContact(match);
          } else {
            setSelectedContact({
              id: deal.contact_id,
              first_name: deal.contact_name?.split(" ")[0] || "Contact",
              last_name: deal.contact_name?.split(" ").slice(1).join(" ") || "",
              email: deal.contact_email,
              company: deal.contact_company
            });
          }
        } else if (deal.contact_name) {
          setSelectedContact({
            id: null,
            first_name: deal.contact_name,
            last_name: "",
            email: deal.contact_email,
            company: deal.contact_company
          });
        } else {
          setSelectedContact(null);
        }
      } else {
        // New deal defaults
        setTitle("");
        setValue("");
        const defaultPipeId = activePipelineId || pipelines[0]?.id || "";
        setSelectedPipelineId(defaultPipeId);
        const pObj = pipelines.find((p) => p.id === defaultPipeId) || pipelines[0];
        const firstStageName = pObj?.stages?.[0]?.name || "Lead In";
        setStage(deal?.stage || firstStageName);
        setStatus("open");
        setProbability(50);
        setCloseDate("");
        setNotes("");
        setTags([]);
        setSelectedContact(null);
      }
      setTagInput("");
      setContactSearch("");
      setIsContactDropdownOpen(false);
      setShowDeleteConfirm(false);
    }
  }, [open, deal, activePipelineId, pipelines, contacts]);

  // Handle pipeline change -> cascade first stage if current stage not in pipeline
  const handlePipelineChange = (newPipelineId) => {
    setSelectedPipelineId(newPipelineId);
    const targetPipeline = pipelines.find((p) => p.id === newPipelineId);
    if (targetPipeline?.stages?.length > 0) {
      const stageExists = targetPipeline.stages.some((s) => s.name === stage);
      if (!stageExists) {
        setStage(targetPipeline.stages[0].name);
      }
    }
  };

  // Handle status change -> sync probability
  const handleStatusChange = (newStatus) => {
    setStatus(newStatus);
    if (newStatus === "won") {
      setProbability(100);
    } else if (newStatus === "lost" || newStatus === "abandoned") {
      setProbability(0);
    } else if (status === "won" || status === "lost" || status === "abandoned") {
      setProbability(50);
    }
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

  // Tag management
  const handleAddTag = (e) => {
    e?.preventDefault();
    const clean = tagInput.trim();
    if (!clean) return;
    if (!tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTags((prev) => [...prev, clean]);
    }
    setTagInput("");
  };

  const handleRemoveTag = (tagToRemove) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  // Save handler
  const handleSave = async (e) => {
    e?.preventDefault();
    if (!title.trim()) {
      toast.error("Opportunity title is required");
      return;
    }

    setSaving(true);
    try {
      const numericValue = Number(value.toString().replace(/[^0-9.-]+/g, "")) || 0;
      const contactFullName = selectedContact
        ? `${selectedContact.first_name || ""} ${selectedContact.last_name || ""}`.trim() || selectedContact.name || selectedContact.email || ""
        : "";

      const rawPayload = {
        title: title.trim(),
        value: numericValue,
        currency: "USD",
        pipeline_id: selectedPipelineId || activePipelineId || pipelines[0]?.id || "",
        stage: stage || currentStages[0]?.name || "Lead In",
        status: status || "open",
        probability: Number(probability) || 0,
        close_date: closeDate || null,
        notes: notes.trim() || "",
        tags: tags.length > 0 ? tags : [],
        contact_id: selectedContact?.id || null,
        contact_name: contactFullName || null,
        contact_email: selectedContact?.email || null,
        contact_phone: selectedContact?.phone || null,
        contact_company: selectedContact?.company || null,
        sub_account_id: accountId || null
      };

      // Filter out any undefined fields
      const payload = Object.fromEntries(
        Object.entries(rawPayload).filter(([_, v]) => v !== undefined)
      );

      if (isEditing) {
        payload.id = deal.id;
      }

      await onSave?.(payload);
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error saving opportunity:", err);
      toast.error("Failed to save opportunity");
    } finally {
      setSaving(false);
    }
  };

  // Delete handler
  const handleDelete = async () => {
    if (!deal?.id) return;
    setSaving(true);
    try {
      await onDelete?.(deal.id);
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error deleting opportunity:", err);
      toast.error("Failed to delete opportunity");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl z-50 p-6">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-primary/10 text-primary">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <DialogTitle className="text-lg font-bold text-foreground">
                    {isEditing ? "Edit Opportunity" : "New Opportunity"}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-muted-foreground">
                    {isEditing ? "Update deal parameters, contact, and stage" : "Create a new deal in your pipeline"}
                  </DialogDescription>
                </div>
              </div>
            </div>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-4 pt-2">
            {/* Title */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground flex items-center justify-between">
                <span>Opportunity Title *</span>
                <span className="text-[11px] text-muted-foreground font-normal">e.g. Enterprise CRM License</span>
              </Label>
              <Input
                required
                placeholder="Deal / Opportunity Name"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="rounded-xl text-sm font-medium"
              />
            </div>

            {/* Contact Selector */}
            <div className="space-y-1.5 relative">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>Associated Contact</span>
                </Label>
                <button
                  type="button"
                  onClick={() => setShowQuickContact(true)}
                  className="text-xs text-primary hover:underline flex items-center gap-1 font-semibold"
                >
                  <Plus className="w-3 h-3" />
                  <span>Quick Create</span>
                </button>
              </div>

              {selectedContact ? (
                <div className="flex items-center justify-between p-2.5 rounded-xl border border-border bg-muted/30">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={cn(
                        "w-8 h-8 rounded-full text-white flex items-center justify-center text-xs font-bold shrink-0",
                        getAvatarBgColor(selectedContact.first_name || selectedContact.company || "C")
                      )}
                    >
                      {getInitials(`${selectedContact.first_name || ""} ${selectedContact.last_name || ""}`)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground truncate">
                        {selectedContact.first_name} {selectedContact.last_name}
                      </p>
                      <div className="flex items-center gap-2 text-[11px] text-muted-foreground truncate">
                        {selectedContact.email && (
                          <span className="flex items-center gap-1 truncate">
                            <Mail className="w-3 h-3 shrink-0" />
                            <span className="truncate">{selectedContact.email}</span>
                          </span>
                        )}
                        {selectedContact.company && (
                          <span className="flex items-center gap-1 truncate">
                            <Building2 className="w-3 h-3 shrink-0" />
                            <span className="truncate">{selectedContact.company}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSelectedContact(null);
                      setContactSearch("");
                    }}
                    className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground rounded-lg"
                  >
                    <X className="w-3.5 h-3.5 mr-1" />
                    <span>Unlink</span>
                  </Button>
                </div>
              ) : (
                <div className="relative">
                  <div className="relative">
                    <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      placeholder="Search contacts by name, email, or company..."
                      value={contactSearch}
                      onChange={(e) => {
                        setContactSearch(e.target.value);
                        setIsContactDropdownOpen(true);
                      }}
                      onFocus={() => setIsContactDropdownOpen(true)}
                      className="pl-9 pr-8 rounded-xl text-sm"
                    />
                    {contactSearch && (
                      <button
                        type="button"
                        onClick={() => {
                          setContactSearch("");
                          setIsContactDropdownOpen(false);
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Dropdown list */}
                  {isContactDropdownOpen && (
                    <div className="absolute top-full left-0 right-0 mt-1.5 bg-popover border border-border rounded-xl shadow-xl z-50 max-h-56 overflow-y-auto p-1 divide-y divide-border/40">
                      {filteredContacts.length > 0 ? (
                        filteredContacts.map((contact) => (
                          <button
                            key={contact.id}
                            type="button"
                            onClick={() => {
                              setSelectedContact(contact);
                              setIsContactDropdownOpen(false);
                              setContactSearch("");
                            }}
                            className="w-full text-left p-2 hover:bg-accent rounded-lg flex items-center gap-2.5 transition-colors"
                          >
                            <div
                              className={cn(
                                "w-7 h-7 rounded-full text-white flex items-center justify-center text-[10px] font-bold shrink-0",
                                getAvatarBgColor(contact.first_name || contact.company || "C")
                              )}
                            >
                              {getInitials(`${contact.first_name || ""} ${contact.last_name || ""}`)}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-foreground truncate">
                                {contact.first_name} {contact.last_name}
                              </p>
                              <div className="flex items-center gap-2 text-[10px] text-muted-foreground truncate">
                                {contact.email && <span className="truncate">{contact.email}</span>}
                                {contact.company && <span className="truncate">• {contact.company}</span>}
                              </div>
                            </div>
                          </button>
                        ))
                      ) : (
                        <div className="p-3 text-center text-xs text-muted-foreground space-y-1">
                          <p>No contacts found matching &ldquo;{contactSearch}&rdquo;</p>
                          <button
                            type="button"
                            onClick={() => {
                              setIsContactDropdownOpen(false);
                              setShowQuickContact(true);
                            }}
                            className="text-primary hover:underline font-semibold text-xs inline-flex items-center gap-1"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>Create &ldquo;{contactSearch}&rdquo; as new contact</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Pipeline & Stage Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>Pipeline</span>
                </Label>
                <Select value={selectedPipelineId} onValueChange={handlePipelineChange}>
                  <SelectTrigger className="rounded-xl text-sm">
                    <SelectValue placeholder="Select Pipeline" />
                  </SelectTrigger>
                  <SelectContent className="z-50">
                    {pipelines.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground">Stage</Label>
                <Select value={stage} onValueChange={setStage}>
                  <SelectTrigger className="rounded-xl text-sm">
                    <SelectValue placeholder="Select Stage" />
                  </SelectTrigger>
                  <SelectContent className="z-50">
                    {currentStages.map((s) => (
                      <SelectItem key={s.name} value={s.name}>
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: s.color || "#3b82f6" }}
                          />
                          <span>{s.name}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Monetary Value & Win Probability Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground flex items-center gap-1">
                  <DollarSign className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>Deal Value ($ USD)</span>
                </Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground font-semibold">
                    $
                  </span>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="25,000"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    className="pl-7 rounded-xl text-sm font-semibold"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold text-foreground flex items-center gap-1">
                    <Percent className="w-3.5 h-3.5 text-muted-foreground" />
                    <span>Win Probability</span>
                  </Label>
                  <span className="text-xs font-bold text-primary">{probability}%</span>
                </div>
                <div className="pt-2">
                  <Slider
                    value={[probability]}
                    min={0}
                    max={100}
                    step={5}
                    onValueChange={(vals) => setProbability(vals[0])}
                    className="py-1"
                  />
                  {/* Preset pills */}
                  <div className="flex items-center justify-between gap-1 mt-2">
                    {[10, 25, 50, 75, 100].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setProbability(preset)}
                        className={cn(
                          "text-[10px] font-semibold px-2 py-0.5 rounded-md border transition-colors",
                          probability === preset
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-muted text-muted-foreground hover:text-foreground border-border"
                        )}
                      >
                        {preset}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Status & Expected Close Date Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground">Status</Label>
                <Select value={status} onValueChange={handleStatusChange}>
                  <SelectTrigger className="rounded-xl text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-50">
                    <SelectItem value="open">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-blue-500" />
                        <span>Open</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="won">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" />
                        <span>Won (100% Probability)</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="lost">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-rose-500" />
                        <span>Lost (0% Probability)</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="abandoned">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-slate-400" />
                        <span>Abandoned</span>
                      </div>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>Expected Close Date</span>
                </Label>
                <Input
                  type="date"
                  value={closeDate}
                  onChange={(e) => setCloseDate(e.target.value)}
                  className="rounded-xl text-sm"
                />
              </div>
            </div>

            {/* Tags Manager */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <TagIcon className="w-3.5 h-3.5 text-muted-foreground" />
                <span>Tags</span>
              </Label>
              <div className="flex flex-wrap gap-1.5 p-2 rounded-xl border border-border bg-muted/20 min-h-[42px] items-center">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 text-xs bg-primary/10 text-primary border border-primary/20 px-2.5 py-0.5 rounded-full font-medium"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      className="hover:text-destructive text-primary/70"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <div className="flex-1 min-w-[120px] flex items-center gap-1">
                  <input
                    placeholder="Add tag (Press Enter)..."
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    className="bg-transparent border-none text-xs outline-none w-full placeholder:text-muted-foreground"
                  />
                  {tagInput && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleAddTag}
                      className="h-6 px-1.5 text-xs text-primary"
                    >
                      Add
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* Notes / Details */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-muted-foreground" />
                <span>Opportunity Notes & Details</span>
              </Label>
              <Textarea
                rows={3}
                placeholder="Key requirements, decision timeline, stakeholder notes..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="rounded-xl text-xs resize-none"
              />
            </div>

            {/* Delete Confirmation Box */}
            {showDeleteConfirm && (
              <div className="p-3.5 rounded-xl border border-destructive/30 bg-destructive/10 space-y-2">
                <p className="text-xs font-semibold text-destructive">
                  Are you sure you want to permanently delete this opportunity?
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={handleDelete}
                    disabled={saving}
                    className="rounded-lg h-7 text-xs"
                  >
                    Confirm Delete
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowDeleteConfirm(false)}
                    className="rounded-lg h-7 text-xs"
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Dialog Footer */}
            <DialogFooter className="pt-3 gap-2 sm:gap-0 flex-row justify-between items-center">
              <div>
                {isEditing && !showDeleteConfirm && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowDeleteConfirm(true)}
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive rounded-xl text-xs gap-1.5"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span className="hidden sm:inline">Delete Deal</span>
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange?.(false)}
                  className="rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={saving || !title.trim()}
                  className="rounded-xl text-xs font-semibold gap-1.5"
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>{isEditing ? "Save Changes" : "Create Opportunity"}</span>
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Quick Contact Creation Sub-Modal */}
      <QuickContactModal
        open={showQuickContact}
        onOpenChange={setShowQuickContact}
        accountId={accountId}
        onContactCreated={(newContact) => {
          setSelectedContact(newContact);
          onRefreshContacts?.();
        }}
      />
    </>
  );
}
