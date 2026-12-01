import AiAssistMenu from "@/components/ai/AiAssistMenu";
import React, { useState, useEffect, useRef } from "react";
import {
  X, Plus, MinusCircle, PlusCircle,
  ChevronDown, Info, Link as LinkIcon, List, ListOrdered,
  Undo2, Redo2, Check, User, Briefcase, Building2, Loader2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { browserTimeZone, defaultCurrency, timeZoneAbbr } from "@/lib/localeDefaults";
import { formatMoney } from "@/lib/pipelineOps";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Field, NativeSelect, SearchInput, fieldClass } from "@/components/app/kit";
import { promptText } from "@/components/app/confirm";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useContactPicker } from "@/hooks/useContactPicker";
import { totalLabel } from "@/lib/accountStatsModel";

// Standard time options in 30-min increments
const TIME_OPTIONS = [
  "12:00 AM", "12:30 AM", "1:00 AM", "1:30 AM", "2:00 AM", "2:30 AM",
  "3:00 AM", "3:30 AM", "4:00 AM", "4:30 AM", "5:00 AM", "5:30 AM",
  "6:00 AM", "6:30 AM", "7:00 AM", "7:30 AM", "8:00 AM", "8:30 AM",
  "9:00 AM", "9:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
  "12:00 PM", "12:30 PM", "1:00 PM", "1:30 PM", "2:00 PM", "2:30 PM",
  "3:00 PM", "3:30 PM", "4:00 PM", "4:30 PM", "5:00 PM", "5:30 PM",
  "6:00 PM", "6:30 PM", "7:00 PM", "7:30 PM", "8:00 PM", "8:30 PM",
  "9:00 PM", "9:30 PM", "10:00 PM", "10:30 PM", "11:00 PM", "11:30 PM"
];

const TEXT_COLORS = [
  { label: "Default", value: "" },
  { label: "Blue", value: "#188bf6" },
  { label: "Green", value: "#16a34a" },
  { label: "Red", value: "#dc2626" },
  { label: "Orange", value: "#ea580c" },
  { label: "Purple", value: "#3b82f6" }
];

const WEEK_DAYS = [
  { key: "S", label: "Sunday" },
  { key: "M", label: "Monday" },
  { key: "T", label: "Tuesday" },
  { key: "W", label: "Wednesday" },
  { key: "T2", label: "Thursday", display: "T" },
  { key: "F", label: "Friday" },
  { key: "S2", label: "Saturday", display: "S" }
];

const contactHasText = (c, text) => {
  const q = text.toLowerCase();
  return `${c.first_name || ""} ${c.last_name || ""} ${c.name || ""}`.toLowerCase().includes(q) || (c.email || "").toLowerCase().includes(q) || (c.phone || "").includes(q);
};

/**
 * Add / edit a task. accountId: the sub-account whose contacts can be linked (none = every sub-account in reach);
 * contactsList: contacts the page already has.
 */
export default function TaskDrawer({
  isOpen,
  onClose,
  onSave,
  taskToEdit = null,
  teamMembers = [],
  accountId = null,
  contactsList = null,
  opportunitiesList = [],
  companiesList = [],
  // The date / time inputs are in the viewer's own zone, so that is the zone named in the label.
  timezone = timeZoneAbbr(browserTimeZone())
}) {
  const [title, setTitle] = useState("");
  const [hasDescription, setHasDescription] = useState(true);
  const [description, setDescription] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("8:00 AM");

  // Recurring
  const [isRecurring, setIsRecurring] = useState(false);
  const [repeatInterval, setRepeatInterval] = useState(1);
  const [repeatUnit, setRepeatUnit] = useState("days"); // days, weeks, months, years
  const [repeatDays, setRepeatDays] = useState(["M"]);
  const [recurringEnds, setRecurringEnds] = useState("never"); // never, date, count
  const [recurringEndsDate, setRecurringEndsDate] = useState("");
  const [recurringEndsCount, setRecurringEndsCount] = useState(10);

  // Assignee
  const [assigneeId, setAssigneeId] = useState("");
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [assigneeDropdownOpen, setAssigneeDropdownOpen] = useState(false);

  // Associated objects
  const [associatedObjects, setAssociatedObjects] = useState([]);
  const [activeAssociateType, setActiveAssociateType] = useState(null); // 'contacts' | 'opportunities' | 'companies' | null
  const [objectSearch, setObjectSearch] = useState("");
  const contactPicker = useContactPicker(accountId, {
    query: objectSearch, enabled: isOpen && activeAssociateType === "contacts", everywhere: !accountId, seed: contactsList, match: contactHasText, max: 20,
  });

  // History for description undo/redo
  const [descHistory, setDescHistory] = useState([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  // Validation
  const [errors, setErrors] = useState({});
  const [isSaving, setIsSaving] = useState(false);

  const titleInputRef = useRef(null);
  const textareaRef = useRef(null);

  // Default date to tomorrow if adding new
  const getDefaultTomorrowDate = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const yr = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const da = String(d.getDate()).padStart(2, "0");
    return `${yr}-${mo}-${da}`;
  };

  useEffect(() => {
    if (!isOpen) return;

    if (taskToEdit) {
      setTitle(taskToEdit.title || "");
      setHasDescription(taskToEdit.has_description !== false && !!taskToEdit.description);
      setDescription(taskToEdit.description || "");
      setDueDate(taskToEdit.due_date || getDefaultTomorrowDate());
      setDueTime(taskToEdit.due_time || "8:00 AM");
      setIsRecurring(!!taskToEdit.is_recurring);
      if (taskToEdit.recurring_config) {
        setRepeatInterval(taskToEdit.recurring_config.repeat_interval || 1);
        setRepeatUnit(taskToEdit.recurring_config.repeat_unit || "days");
        setRepeatDays(taskToEdit.recurring_config.repeat_days || ["M"]);
        setRecurringEnds(taskToEdit.recurring_config.ends || "never");
        setRecurringEndsDate(taskToEdit.recurring_config.ends_date || "");
        setRecurringEndsCount(taskToEdit.recurring_config.ends_count || 10);
      }
      setAssigneeId(taskToEdit.assignee_id || "");

      // Associated objects
      let objs = [];
      if (Array.isArray(taskToEdit.associated_objects) && taskToEdit.associated_objects.length > 0) {
        objs = [...taskToEdit.associated_objects];
      } else if (taskToEdit.contact_id) {
        objs.push({
          type: "contact",
          id: taskToEdit.contact_id,
          name: taskToEdit.contact_name || "Contact"
        });
      }
      setAssociatedObjects(objs);
    } else {
      // New task default
      setTitle("");
      setHasDescription(true);
      setDescription("");
      setDueDate(getDefaultTomorrowDate());
      setDueTime("8:00 AM");
      setIsRecurring(false);
      setRepeatInterval(1);
      setRepeatUnit("days");
      setRepeatDays(["M"]);
      setRecurringEnds("never");
      setRecurringEndsDate("");
      setRecurringEndsCount(10);
      setAssigneeId("");
      setAssociatedObjects([]);
    }

    setErrors({});
    setDescHistory([taskToEdit?.description || ""]);
    setHistoryIndex(0);

    setTimeout(() => {
      titleInputRef.current?.focus();
    }, 150);
  }, [isOpen, taskToEdit]);

  // Handle Description text update with undo history
  const handleDescChange = (newText) => {
    if (newText.length > 2000) return;
    setDescription(newText);
    const newHistory = descHistory.slice(0, historyIndex + 1);
    newHistory.push(newText);
    if (newHistory.length > 30) newHistory.shift();
    setDescHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
  };

  const handleUndo = () => {
    if (historyIndex > 0) {
      const prev = descHistory[historyIndex - 1];
      setHistoryIndex(historyIndex - 1);
      setDescription(prev);
    }
  };

  const handleRedo = () => {
    if (historyIndex < descHistory.length - 1) {
      const next = descHistory[historyIndex + 1];
      setHistoryIndex(historyIndex + 1);
      setDescription(next);
    }
  };

  // Text formatting helpers for rich textarea
  const wrapSelection = (before, after = before) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const current = description;
    const selected = current.substring(start, end) || "text";
    const replaced = before + selected + after;
    const updated = current.substring(0, start) + replaced + current.substring(end);
    handleDescChange(updated);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    }, 50);
  };

  const insertPrefixToLine = (prefix) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const current = description;
    const lineStart = current.lastIndexOf("\n", start - 1) + 1;
    const updated = current.substring(0, lineStart) + prefix + current.substring(lineStart);
    handleDescChange(updated);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    }, 50);
  };

  const handleAddLink = async () => {
    const url = await promptText({ title: "Insert Link", label: "URL", defaultValue: "https://", inputType: "url", confirmText: "Insert Link" });
    if (!url) return;
    wrapSelection("[", `](${url})`);
  };

  const toggleRepeatDay = (dayKey) => {
    if (repeatDays.includes(dayKey)) {
      if (repeatDays.length > 1) {
        setRepeatDays(repeatDays.filter(d => d !== dayKey));
      }
    } else {
      setRepeatDays([...repeatDays, dayKey]);
    }
  };

  // Assignee selector helper
  const selectedAssignee = teamMembers.find(m => m.id === assigneeId || m.uid === assigneeId);

  // Association helpers
  const handleAddAssociation = (type, item) => {
    const exists = associatedObjects.some(o => o.type === type && o.id === item.id);
    if (!exists) {
      let name = item.name || `${item.first_name || ""} ${item.last_name || ""}`.trim() || item.title || "Unnamed";
      setAssociatedObjects(prev => [...prev, {
        type,
        id: item.id,
        name,
        subtitle: item.email || item.pipeline_name || item.industry || ""
      }]);
    }
    setActiveAssociateType(null);
    setObjectSearch("");
  };

  const handleRemoveAssociation = (type, id) => {
    setAssociatedObjects(prev => prev.filter(o => !(o.type === type && o.id === id)));
  };

  // Build task payload
  const buildTaskData = () => {
    if (!title.trim()) {
      setErrors({ title: "Title is required" });
      titleInputRef.current?.focus();
      return null;
    }

    // Determine primary contact if any
    const primaryContact = associatedObjects.find(o => o.type === "contact");
    const primaryOpportunity = associatedObjects.find(o => o.type === "opportunity");
    const primaryCompany = associatedObjects.find(o => o.type === "company");

    const payload = {
      title: title.trim(),
      description: hasDescription ? description.trim() : "",
      has_description: hasDescription && !!description.trim(),
      due_date: dueDate || "",
      due_time: dueTime || "8:00 AM",
      due_datetime: dueDate ? `${dueDate}T${dueTime || "08:00 AM"}` : "",
      is_recurring: isRecurring,
      recurring_config: isRecurring ? {
        repeat_interval: Number(repeatInterval) || 1,
        repeat_unit: repeatUnit,
        repeat_days: repeatDays,
        ends: recurringEnds,
        ends_date: recurringEndsDate,
        ends_count: Number(recurringEndsCount) || 10
      } : null,
      assignee_id: assigneeId || null,
      // The contact page, task reminders (functions/src/automation/sweeps.js) and Manual Actions read assigned_to /
      // owner_email: keep them in step so a reassignment here is not undone there (lib/taskFields.js).
      assigned_to: assigneeId || null,
      owner_email: selectedAssignee?.email ? String(selectedAssignee.email).toLowerCase() : null,
      assignee_name: selectedAssignee ? (selectedAssignee.name || selectedAssignee.display_name || selectedAssignee.email) : "Unassigned",
      associated_objects: associatedObjects,
      contact_id: primaryContact ? primaryContact.id : null,
      contact_name: primaryContact ? primaryContact.name : "",
      opportunity_id: primaryOpportunity ? primaryOpportunity.id : null,
      company_id: primaryCompany ? primaryCompany.id : null,
      status: taskToEdit?.status || "pending",
      completed: taskToEdit?.completed || false,
    };

    return payload;
  };

  const handleSubmit = async (andAddAnother = false) => {
    const data = buildTaskData();
    if (!data) return;

    setIsSaving(true);
    try {
      await onSave(data, taskToEdit?.id, andAddAnother);
      if (andAddAnother) {
        setTitle("");
        setDescription("");
        setAssociatedObjects([]);
        setErrors({});
        titleInputRef.current?.focus();
      } else {
        onClose();
      }
    } catch (err) {
      console.error(err);
      toast.error(err.message || "Failed to save task");
    } finally {
      setIsSaving(false);
    }
  };

  const sectionTitle = "text-[12px] font-medium text-ink-3";
  const toolBtn = "grid h-7 w-7 place-items-center rounded-md text-[12px] text-ink-3 transition-colors hover:bg-surface-4 hover:text-ink disabled:pointer-events-none disabled:opacity-40";
  const smallField = "h-8 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px] text-ink transition-[border-color,box-shadow] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
  const pickerRow = "flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] transition-colors hover:bg-surface-3 focus-visible:bg-surface-3 focus-visible:outline-none";

  return (
    <Sheet open={isOpen} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 sm:max-w-lg">
        {/* Header */}
        <div className="border-b border-line px-5 py-4 pr-12">
          <SheetTitle className="text-[15px] font-semibold text-ink">
            {taskToEdit ? "Edit Task" : "New Task"}
          </SheetTitle>
          <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {taskToEdit ? "Update the details, schedule and links for this task." : "Add a task with a due date, assignee and linked records."}
          </SheetDescription>
        </div>

        {/* Scrollable body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">

          {/* Details */}
          <div className="space-y-4">
            <p className={sectionTitle}>Details</p>
            <Field label="Title" required error={errors.title}>
              <Input
                ref={titleInputRef}
                value={title}
                onChange={e => {
                  setTitle(e.target.value);
                  if (errors.title) setErrors(prev => ({ ...prev, title: null }));
                }}
                placeholder="e.g. Call back about the proposal"
                autoComplete="off"
                className={cn(errors.title && "border-red-500/60")}
              />
            </Field>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                {hasDescription ? (
                  <label htmlFor="task-description" className="block text-[12.5px] font-medium text-ink-2">Description</label>
                ) : <span />}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setHasDescription(!hasDescription)}
                  className="h-7 px-2 text-[12px] text-ink-3 hover:text-ink"
                >
                  {hasDescription ? (
                    <><MinusCircle aria-hidden="true" /> Remove Description</>
                  ) : (
                    <><PlusCircle aria-hidden="true" /> Add Description</>
                  )}
                </Button>
              </div>

              {hasDescription && (
                <div className="overflow-hidden rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                  {/* Formatting toolbar */}
                  <div role="toolbar" aria-label="Formatting" className="flex select-none flex-wrap items-center gap-0.5 border-b border-line bg-surface-2 px-1.5 py-1">
                    <button type="button" aria-label="Bold" title="Bold" onClick={() => wrapSelection("**")} className={cn(toolBtn, "font-semibold")}>B</button>
                    <button type="button" aria-label="Underline" title="Underline" onClick={() => wrapSelection("<u>", "</u>")} className={cn(toolBtn, "underline")}>U</button>
                    <button type="button" aria-label="Italic" title="Italic" onClick={() => wrapSelection("*")} className={cn(toolBtn, "italic")}>I</button>
                    <button type="button" aria-label="Strikethrough" title="Strikethrough" onClick={() => wrapSelection("~~")} className={cn(toolBtn, "line-through")}>S</button>

                    <div aria-hidden="true" className="mx-1 h-4 w-px bg-line-2" />

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" aria-label="Text color" title="Text color" className={cn(toolBtn, "flex flex-col gap-0.5")}>
                          <span aria-hidden="true" className="text-[11px] font-semibold leading-none">A</span>
                          <span aria-hidden="true" className="h-[2px] w-3.5 rounded-full bg-ink-3" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-40">
                        <DropdownMenuLabel className="text-[12px] font-medium text-ink-3">Text Color</DropdownMenuLabel>
                        {TEXT_COLORS.map(c => (
                          <DropdownMenuItem
                            key={c.label}
                            onClick={() => {
                              if (c.value) wrapSelection(`<span style="color:${c.value}">`, `</span>`);
                            }}
                            className="flex cursor-pointer items-center gap-2 text-[13px]"
                          >
                            <span aria-hidden="true" className="h-3 w-3 rounded-full border border-line-2" style={{ backgroundColor: c.value || "hsl(var(--chart-quiet))" }} />
                            <span>{c.label}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <button type="button" aria-label="Insert link" title="Insert link" onClick={handleAddLink} className={toolBtn}>
                      <LinkIcon aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>

                    <div aria-hidden="true" className="mx-1 h-4 w-px bg-line-2" />

                    <button type="button" aria-label="Bulleted list" title="Bulleted list" onClick={() => insertPrefixToLine("• ")} className={toolBtn}>
                      <List aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Numbered list" title="Numbered list" onClick={() => insertPrefixToLine("1. ")} className={toolBtn}>
                      <ListOrdered aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>

                    <div aria-hidden="true" className="mx-1 h-4 w-px bg-line-2" />

                    <button type="button" aria-label="Undo" title="Undo" onClick={handleUndo} disabled={historyIndex <= 0} className={toolBtn}>
                      <Undo2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Redo" title="Redo" onClick={handleRedo} disabled={historyIndex >= descHistory.length - 1} className={toolBtn}>
                      <Redo2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <AiAssistMenu accountId={accountId || undefined} value={description} onChange={handleDescChange} surface="tasks" channel="note" />
                  </div>

                  <textarea
                    id="task-description"
                    ref={textareaRef}
                    rows={4}
                    value={description}
                    onChange={e => handleDescChange(e.target.value)}
                    placeholder="Add notes, context or next steps"
                    aria-describedby="task-description-count"
                    className="block min-h-[110px] w-full resize-y bg-transparent px-3 py-2.5 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
                  />

                  <div className="flex justify-end border-t border-line px-3 py-1.5">
                    <span
                      id="task-description-count"
                      className={cn(
                        "text-[11.5px] tabular-nums",
                        description.length >= 1950 ? "font-medium text-red-400" : "text-ink-4"
                      )}
                    >
                      {description.length} / 2000
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Schedule */}
          <div className="space-y-4 border-t border-line pt-5">
            <p className={sectionTitle}>Schedule</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Due Date (${timezone})`}>
                <Input
                  type="date"
                  value={dueDate}
                  onChange={e => setDueDate(e.target.value)}
                  className="tabular-nums"
                />
              </Field>
              <Field label="Due Time">
                <NativeSelect
                  value={dueTime}
                  onChange={e => setDueTime(e.target.value)}
                  className="tabular-nums"
                >
                  {TIME_OPTIONS.map(time => (
                    <option key={time} value={time}>{time}</option>
                  ))}
                </NativeSelect>
              </Field>
            </div>

            <div className="rounded-xl border border-line bg-surface-2">
              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <div>
                  <label htmlFor="task-recurring" className="block text-[13px] font-medium text-ink">Repeat Task</label>
                  <p className="text-[12px] text-ink-3">Create this task again on a schedule.</p>
                </div>
                <Switch
                  id="task-recurring"
                  checked={isRecurring}
                  onCheckedChange={setIsRecurring}
                />
              </div>

              {isRecurring && (
                <div className="space-y-4 border-t border-line px-3.5 py-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="task-repeat-interval" className="text-[13px] text-ink-2">Repeat every</label>
                    <input
                      id="task-repeat-interval"
                      type="number"
                      min="1"
                      max="99"
                      value={repeatInterval}
                      onChange={e => setRepeatInterval(Math.max(1, parseInt(e.target.value) || 1))}
                      className={cn(smallField, "w-16 text-center tabular-nums")}
                    />
                    <NativeSelect
                      size="sm"
                      aria-label="Repeat unit"
                      value={repeatUnit}
                      onChange={e => setRepeatUnit(e.target.value)}
                      className="w-[120px]"
                    >
                      <option value="days">Day(s)</option>
                      <option value="weeks">Week(s)</option>
                      <option value="months">Month(s)</option>
                      <option value="years">Year(s)</option>
                    </NativeSelect>
                  </div>

                  {repeatUnit === "weeks" && (
                    <fieldset>
                      <legend className="mb-1.5 text-[12px] font-medium text-ink-3">Repeat On</legend>
                      <div className="flex items-center gap-1.5">
                        {WEEK_DAYS.map(day => {
                          const active = repeatDays.includes(day.key);
                          return (
                            <button
                              key={day.key}
                              type="button"
                              onClick={() => toggleRepeatDay(day.key)}
                              aria-pressed={active}
                              aria-label={day.label}
                              title={day.label}
                              className={cn(
                                "h-8 w-8 rounded-lg border text-[12px] font-medium transition-colors",
                                active
                                  ? "border-primary bg-primary text-white"
                                  : "border-line-2 bg-surface-1 text-ink-3 hover:text-ink"
                              )}
                            >
                              {day.display || day.key}
                            </button>
                          );
                        })}
                      </div>
                    </fieldset>
                  )}

                  <fieldset>
                    <legend className="mb-2 text-[12px] font-medium text-ink-3">Ends</legend>
                    <div className="space-y-1">
                      <label className="flex h-8 cursor-pointer items-center gap-2 text-[13px] text-ink-2">
                        <input
                          type="radio"
                          name="recurringEnds"
                          checked={recurringEnds === "never"}
                          onChange={() => setRecurringEnds("never")}
                          className="accent-blue-500"
                        />
                        <span>Never</span>
                      </label>
                      <div className="flex h-8 items-center gap-2">
                        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2">
                          <input
                            type="radio"
                            name="recurringEnds"
                            checked={recurringEnds === "date"}
                            onChange={() => setRecurringEnds("date")}
                            className="accent-blue-500"
                          />
                          <span>On date</span>
                        </label>
                        {recurringEnds === "date" && (
                          <input
                            type="date"
                            aria-label="End date"
                            value={recurringEndsDate}
                            onChange={e => setRecurringEndsDate(e.target.value)}
                            className={cn(smallField, "ml-1 tabular-nums")}
                          />
                        )}
                      </div>
                      <div className="flex h-8 items-center gap-2">
                        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2">
                          <input
                            type="radio"
                            name="recurringEnds"
                            checked={recurringEnds === "count"}
                            onChange={() => setRecurringEnds("count")}
                            className="accent-blue-500"
                          />
                          <span>After</span>
                        </label>
                        {recurringEnds === "count" && (
                          <div className="ml-1 flex items-center gap-1.5">
                            <input
                              type="number"
                              min="1"
                              max="999"
                              aria-label="Number of occurrences"
                              value={recurringEndsCount}
                              onChange={e => setRecurringEndsCount(Math.max(1, parseInt(e.target.value) || 1))}
                              className={cn(smallField, "w-16 text-center tabular-nums")}
                            />
                            <span className="text-[13px] text-ink-3">occurrences</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </fieldset>
                </div>
              )}
            </div>
          </div>

          {/* Assignment */}
          <div className="space-y-4 border-t border-line pt-5">
            <p className={sectionTitle}>Assignment</p>

            <Field label="Assign To">
              <DropdownMenu open={assigneeDropdownOpen} onOpenChange={setAssigneeDropdownOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={cn(fieldClass, "flex h-9 items-center justify-between text-left")}
                  >
                    {selectedAssignee ? (
                      <span className="flex min-w-0 items-center gap-2 text-ink">
                        <span aria-hidden="true" className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-surface-4 text-[11px] font-medium text-ink-2">
                          {(selectedAssignee.name || selectedAssignee.email || "U")[0].toUpperCase()}
                        </span>
                        <span className="truncate">{selectedAssignee.name || selectedAssignee.display_name || selectedAssignee.email}</span>
                      </span>
                    ) : (
                      <span className="text-ink-4">Select assignee</span>
                    )}
                    <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
                  </button>
                </DropdownMenuTrigger>

                <DropdownMenuContent align="start" className="max-h-[300px] w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto p-1.5">
                  <SearchInput
                    value={assigneeSearch}
                    onChange={setAssigneeSearch}
                    placeholder="Search assignee…"
                    className="mb-1.5"
                    onKeyDown={e => e.stopPropagation()}
                  />

                  <DropdownMenuItem
                    onClick={() => {
                      setAssigneeId("");
                      setAssigneeDropdownOpen(false);
                    }}
                    className="flex cursor-pointer items-center justify-between text-[13px]"
                  >
                    <span className="text-ink-3">Unassigned</span>
                    {!assigneeId && <Check aria-hidden="true" className="h-4 w-4 text-blue-400" />}
                  </DropdownMenuItem>

                  <DropdownMenuSeparator />

                  {teamMembers
                    .filter(m => {
                      const name = (m.name || m.display_name || m.email || "").toLowerCase();
                      return name.includes(assigneeSearch.toLowerCase());
                    })
                    .map(m => {
                      const id = m.id || m.uid;
                      const isSelected = assigneeId === id;
                      const initial = (m.name || m.display_name || m.email || "U")[0].toUpperCase();
                      return (
                        <DropdownMenuItem
                          key={id}
                          onClick={() => {
                            setAssigneeId(id);
                            setAssigneeDropdownOpen(false);
                          }}
                          className="flex cursor-pointer items-center justify-between gap-2 text-[13px]"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-4 text-[11px] font-medium text-ink-2">
                              {initial}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-ink">{m.name || m.display_name || m.email}</span>
                              {m.email && m.name && <span className="block truncate text-[12px] text-ink-3">{m.email}</span>}
                            </span>
                          </span>
                          {isSelected && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-400" />}
                        </DropdownMenuItem>
                      );
                    })}
                </DropdownMenuContent>
              </DropdownMenu>
            </Field>

            {/* Associated records */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12.5px] font-medium text-ink-2">Associated Records</span>
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button type="button" aria-label="About associated records" className="grid h-5 w-5 place-items-center rounded text-ink-4 transition-colors hover:text-ink-2">
                          <Info aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className="text-[12px]">
                        Link this task to contacts, opportunities, or companies.
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-[12px]">
                      <Plus aria-hidden="true" /> Link Record <ChevronDown aria-hidden="true" className="text-ink-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuLabel className="text-[12px] font-medium text-ink-3">Record Type</DropdownMenuLabel>
                    <DropdownMenuItem onClick={() => setActiveAssociateType("contacts")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <User aria-hidden="true" className="h-4 w-4 text-ink-3" />
                      <span>Contacts</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setActiveAssociateType("opportunities")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <Briefcase aria-hidden="true" className="h-4 w-4 text-ink-3" />
                      <span>Opportunities</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setActiveAssociateType("companies")} className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <Building2 aria-hidden="true" className="h-4 w-4 text-ink-3" />
                      <span>Companies</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Record picker */}
              {activeAssociateType && (
                <div className="overflow-hidden rounded-xl border border-line-2 bg-surface-2">
                  <div className="flex items-center gap-2 border-b border-line p-2">
                    <SearchInput
                      value={objectSearch}
                      onChange={setObjectSearch}
                      placeholder={`Search ${activeAssociateType}…`}
                      className="flex-1"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Close record picker"
                      onClick={() => { setActiveAssociateType(null); setObjectSearch(""); }}
                      className="h-8 w-8"
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>

                  <ul className="max-h-44 divide-y divide-line overflow-y-auto">
                    {activeAssociateType === "contacts" && contactPicker.options.length === 0 && (contactPicker.loading || contactPicker.searching) && (
                      <li role="status" className="px-3 py-2 text-[12.5px] text-ink-3">{contactPicker.loading ? "Loading contacts…" : "Searching…"}</li>
                    )}
                    {activeAssociateType === "contacts" && !contactPicker.complete && !contactPicker.loading && !objectSearch.trim() && (
                      <li className="px-3 py-1.5 text-[12px] text-ink-4">Newest of {totalLabel(contactPicker)} contacts. Search to find anyone else.</li>
                    )}
                    {activeAssociateType === "contacts" && (
                      contactPicker.options
                        .map(c => (
                          <li key={c.id}>
                            <button type="button" onClick={() => handleAddAssociation("contact", c)} className={pickerRow}>
                              <span className="truncate text-ink">{c.first_name || c.name || "Contact"} {c.last_name || ""}</span>
                              <span className="truncate text-[12px] text-ink-3">{c.email || c.phone || ""}</span>
                            </button>
                          </li>
                        ))
                    )}

                    {activeAssociateType === "opportunities" && (
                      opportunitiesList
                        .filter(o => (o.name || o.title || "").toLowerCase().includes(objectSearch.toLowerCase()))
                        .slice(0, 20)
                        .map(o => (
                          <li key={o.id}>
                            <button type="button" onClick={() => handleAddAssociation("opportunity", o)} className={pickerRow}>
                              <span className="truncate text-ink">{o.name || o.title || "Deal"}</span>
                              <span className="text-[12px] tabular-nums text-ink-3">{(o.value ?? o.monetary_value) ? formatMoney(o.value ?? o.monetary_value, o.currency || defaultCurrency()) : ""}</span>
                            </button>
                          </li>
                        ))
                    )}

                    {activeAssociateType === "companies" && (
                      companiesList
                        .filter(co => (co.name || "").toLowerCase().includes(objectSearch.toLowerCase()))
                        .slice(0, 20)
                        .map(co => (
                          <li key={co.id}>
                            <button type="button" onClick={() => handleAddAssociation("company", co)} className={pickerRow}>
                              <span className="truncate text-ink">{co.name}</span>
                              <span className="truncate text-[12px] text-ink-3">{co.industry || co.phone || ""}</span>
                            </button>
                          </li>
                        ))
                    )}
                  </ul>
                </div>
              )}

              {associatedObjects.length > 0 ? (
                <ul className="divide-y divide-line rounded-xl border border-line">
                  {associatedObjects.map(obj => (
                    <li
                      key={`${obj.type}-${obj.id}`}
                      className="flex h-10 items-center gap-2.5 px-3"
                    >
                      {obj.type === "contact" && <User aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />}
                      {obj.type === "opportunity" && <Briefcase aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />}
                      {obj.type === "company" && <Building2 aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />}
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{obj.name}</span>
                      <span className="text-[12px] capitalize text-ink-4">{obj.type}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${obj.name}`}
                        onClick={() => handleRemoveAssociation(obj.type, obj.id)}
                        className="h-7 w-7 text-ink-4 hover:text-ink"
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] text-ink-4">No linked records yet. Use Link Record to add a contact, opportunity or company.</p>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <div className="mr-auto" />
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isSaving}
          >
            Cancel
          </Button>
          {!taskToEdit && (
            <Button
              type="button"
              variant="outline"
              onClick={() => handleSubmit(true)}
              disabled={isSaving}
            >
              Save and Add Another
            </Button>
          )}
          <Button
            type="button"
            onClick={() => handleSubmit(false)}
            disabled={isSaving}
          >
            {isSaving ? <><Loader2 aria-hidden="true" className="animate-spin" /> Saving…</> : "Save Task"}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
