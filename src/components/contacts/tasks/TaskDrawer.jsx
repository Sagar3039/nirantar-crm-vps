import React, { useState, useEffect, useRef } from "react";
import {
  X, Plus, MinusCircle, PlusCircle, Calendar, Clock,
  ChevronDown, Search, Info, Link as LinkIcon, List, ListOrdered,
  Undo2, Redo2, Check, User, Briefcase, Building2,
  AlertCircle
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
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
  { label: "Purple", value: "#9333ea" }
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

export default function TaskDrawer({
  isOpen,
  onClose,
  onSave,
  taskToEdit = null,
  teamMembers = [],
  contactsList = [],
  opportunitiesList = [],
  companiesList = [],
  timezone = "EDT"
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

  const handleAddLink = () => {
    const url = prompt("Enter URL:", "https://");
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

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-black/40 backdrop-blur-[1px] animate-in fade-in duration-200">
      <div className="absolute inset-0" onClick={onClose} />

      {/* Slide-over panel */}
      <div
        className="absolute inset-y-0 right-0 max-w-full flex pl-10"
        role="dialog"
        aria-modal="true"
        onClick={e => e.stopPropagation()}
      >
        <div className="w-screen max-w-[500px] bg-white shadow-2xl flex flex-col h-full border-l border-slate-200 animate-in slide-in-from-right duration-300">
          
          {/* 1. Header */}
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white flex-shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-full bg-blue-50 border border-blue-200 text-[#188bf6] flex items-center justify-center font-bold text-sm shadow-xs">
                <Plus className="w-4 h-4" />
              </div>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                {taskToEdit ? "Edit task" : "New task"}
              </h2>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* 2. Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
            
            {/* Title field */}
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Title <span className="text-red-500 font-bold">*</span>
              </label>
              <Input
                ref={titleInputRef}
                value={title}
                onChange={e => {
                  setTitle(e.target.value);
                  if (errors.title) setErrors(prev => ({ ...prev, title: null }));
                }}
                placeholder="Enter"
                className={cn(
                  "h-10 border-slate-200 text-sm focus-visible:ring-1 focus-visible:ring-[#188bf6] focus-visible:border-[#188bf6] bg-white",
                  errors.title && "border-red-400 focus-visible:ring-red-400"
                )}
              />
              {errors.title && (
                <p className="text-xs text-red-500 flex items-center gap-1 mt-1">
                  <AlertCircle className="w-3.5 h-3.5" /> {errors.title}
                </p>
              )}
            </div>

            {/* Description field */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setHasDescription(!hasDescription)}
                  className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors"
                >
                  {hasDescription ? (
                    <>
                      <MinusCircle className="w-4 h-4 text-slate-500" />
                      <span>Remove description</span>
                    </>
                  ) : (
                    <>
                      <PlusCircle className="w-4 h-4 text-[#188bf6]" />
                      <span className="text-[#188bf6]">Add description</span>
                    </>
                  )}
                </button>
              </div>

              {hasDescription && (
                <div className="border border-slate-200 rounded-lg overflow-hidden focus-within:border-[#188bf6] focus-within:ring-1 focus-within:ring-[#188bf6] transition-all bg-white">
                  {/* Toolbar */}
                  <div className="flex flex-wrap items-center gap-0.5 px-2.5 py-1.5 bg-slate-50 border-b border-slate-200 text-slate-600 select-none">
                    <button
                      type="button"
                      title="Bold"
                      onClick={() => wrapSelection("**")}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 font-bold text-xs w-6 h-6 flex items-center justify-center"
                    >
                      B
                    </button>
                    <button
                      type="button"
                      title="Underline"
                      onClick={() => wrapSelection("<u>", "</u>")}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 text-xs w-6 h-6 flex items-center justify-center underline decoration-slate-700"
                    >
                      U
                    </button>
                    <button
                      type="button"
                      title="Italic"
                      onClick={() => wrapSelection("*")}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 italic text-xs w-6 h-6 flex items-center justify-center"
                    >
                      I
                    </button>
                    <button
                      type="button"
                      title="Strikethrough"
                      onClick={() => wrapSelection("~~")}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 line-through text-xs w-6 h-6 flex items-center justify-center"
                    >
                      S
                    </button>

                    <div className="h-4 w-[1px] bg-slate-300 mx-1" />

                    {/* Font Color dropdown */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          title="Text color"
                          className="p-1 hover:bg-slate-200/80 rounded text-slate-700 text-xs flex flex-col items-center justify-center w-6 h-6 relative"
                        >
                          <span className="font-bold text-[11px] leading-none">A</span>
                          <span className="w-3.5 h-[2px] bg-red-500 rounded-full mt-0.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-36 p-1.5 bg-white">
                        <div className="text-[11px] font-semibold text-slate-400 px-2 py-1 uppercase">Colors</div>
                        {TEXT_COLORS.map(c => (
                          <DropdownMenuItem
                            key={c.label}
                            onClick={() => {
                              if (c.value) wrapSelection(`<span style="color:${c.value}">`, `</span>`);
                            }}
                            className="flex items-center gap-2 text-xs py-1.5 cursor-pointer"
                          >
                            <span className="w-3.5 h-3.5 rounded-full border border-slate-200" style={{ backgroundColor: c.value || "#334155" }} />
                            <span>{c.label}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <button
                      type="button"
                      title="Insert Link"
                      onClick={handleAddLink}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 text-xs w-6 h-6 flex items-center justify-center"
                    >
                      <LinkIcon className="w-3.5 h-3.5" />
                    </button>

                    <div className="h-4 w-[1px] bg-slate-300 mx-1" />

                    <button
                      type="button"
                      title="Bulleted list"
                      onClick={() => insertPrefixToLine("• ")}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 text-xs w-6 h-6 flex items-center justify-center"
                    >
                      <List className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Numbered list"
                      onClick={() => insertPrefixToLine("1. ")}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 text-xs w-6 h-6 flex items-center justify-center"
                    >
                      <ListOrdered className="w-3.5 h-3.5" />
                    </button>

                    <div className="h-4 w-[1px] bg-slate-300 mx-1" />

                    <button
                      type="button"
                      title="Undo"
                      onClick={handleUndo}
                      disabled={historyIndex <= 0}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 disabled:opacity-40 text-xs w-6 h-6 flex items-center justify-center"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Redo"
                      onClick={handleRedo}
                      disabled={historyIndex >= descHistory.length - 1}
                      className="p-1 hover:bg-slate-200/80 rounded text-slate-700 disabled:opacity-40 text-xs w-6 h-6 flex items-center justify-center"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Textarea */}
                  <textarea
                    ref={textareaRef}
                    rows={4}
                    value={description}
                    onChange={e => handleDescChange(e.target.value)}
                    placeholder="Enter task description"
                    className="w-full p-3 text-sm text-slate-800 placeholder:text-slate-400 outline-none resize-y min-h-[110px]"
                  />

                  {/* Character counter */}
                  <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-100 flex justify-end">
                    <span className={cn(
                      "text-[11px] font-medium",
                      description.length >= 1950 ? "text-red-500 font-bold" : "text-slate-400"
                    )}>
                      {description.length} / 2000 characters
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Due date and time */}
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Due date and time ({timezone})
              </label>
              <div className="grid grid-cols-2 gap-3">
                {/* Date Picker */}
                <div className="relative">
                  <Input
                    type="date"
                    value={dueDate}
                    onChange={e => setDueDate(e.target.value)}
                    className="h-10 border-slate-200 text-sm focus-visible:ring-1 focus-visible:ring-[#188bf6] focus-visible:border-[#188bf6] bg-white pr-9"
                  />
                  <Calendar className="w-4 h-4 text-slate-400 absolute right-3 top-3 pointer-events-none" />
                </div>

                {/* Time Picker */}
                <div className="relative">
                  <select
                    value={dueTime}
                    onChange={e => setDueTime(e.target.value)}
                    className="w-full h-10 border border-slate-200 rounded-md text-sm text-slate-800 px-3 pr-8 focus:ring-1 focus:ring-[#188bf6] focus:border-[#188bf6] outline-none bg-white appearance-none cursor-pointer"
                  >
                    {TIME_OPTIONS.map(time => (
                      <option key={time} value={time}>{time}</option>
                    ))}
                  </select>
                  <Clock className="w-4 h-4 text-slate-400 absolute right-3 top-3 pointer-events-none" />
                </div>
              </div>
            </div>

            {/* Setup recurring tasks toggle */}
            <div className="border border-slate-100 rounded-lg p-3.5 bg-slate-50/60 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">
                  Setup recurring tasks
                </span>
                <Switch
                  checked={isRecurring}
                  onCheckedChange={setIsRecurring}
                  className="data-[state=checked]:bg-[#188bf6]"
                />
              </div>

              {isRecurring && (
                <div className="pt-2 border-t border-slate-200/70 space-y-3.5 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-600 font-medium">Repeat every</span>
                    <input
                      type="number"
                      min="1"
                      max="99"
                      value={repeatInterval}
                      onChange={e => setRepeatInterval(Math.max(1, parseInt(e.target.value) || 1))}
                      className="w-14 h-8 border border-slate-200 rounded px-2 text-xs font-semibold text-center outline-none focus:border-[#188bf6]"
                    />
                    <select
                      value={repeatUnit}
                      onChange={e => setRepeatUnit(e.target.value)}
                      className="h-8 border border-slate-200 rounded px-2 text-xs font-medium text-slate-700 outline-none focus:border-[#188bf6] bg-white"
                    >
                      <option value="days">Day(s)</option>
                      <option value="weeks">Week(s)</option>
                      <option value="months">Month(s)</option>
                      <option value="years">Year(s)</option>
                    </select>
                  </div>

                  {repeatUnit === "weeks" && (
                    <div className="space-y-1.5">
                      <span className="text-[11px] font-semibold text-slate-500 uppercase">Repeat on</span>
                      <div className="flex items-center gap-1.5">
                        {WEEK_DAYS.map(day => {
                          const active = repeatDays.includes(day.key);
                          return (
                            <button
                              key={day.key}
                              type="button"
                              onClick={() => toggleRepeatDay(day.key)}
                              className={cn(
                                "w-7 h-7 rounded-full text-xs font-bold transition-all border",
                                active
                                  ? "bg-[#188bf6] text-white border-[#188bf6]"
                                  : "bg-white text-slate-600 border-slate-200 hover:border-slate-300"
                              )}
                              title={day.label}
                            >
                              {day.display || day.key}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <span className="text-[11px] font-semibold text-slate-500 uppercase">Ends</span>
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="radio"
                          name="recurringEnds"
                          checked={recurringEnds === "never"}
                          onChange={() => setRecurringEnds("never")}
                          className="text-[#188bf6] focus:ring-[#188bf6]"
                        />
                        <span>Never</span>
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="radio"
                          name="recurringEnds"
                          checked={recurringEnds === "date"}
                          onChange={() => setRecurringEnds("date")}
                          className="text-[#188bf6] focus:ring-[#188bf6]"
                        />
                        <span>On date</span>
                        {recurringEnds === "date" && (
                          <input
                            type="date"
                            value={recurringEndsDate}
                            onChange={e => setRecurringEndsDate(e.target.value)}
                            className="h-7 border border-slate-200 rounded px-2 text-xs ml-2 outline-none focus:border-[#188bf6]"
                          />
                        )}
                      </label>
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="radio"
                          name="recurringEnds"
                          checked={recurringEnds === "count"}
                          onChange={() => setRecurringEnds("count")}
                          className="text-[#188bf6] focus:ring-[#188bf6]"
                        />
                        <span>After</span>
                        {recurringEnds === "count" && (
                          <div className="flex items-center gap-1.5 ml-2">
                            <input
                              type="number"
                              min="1"
                              max="999"
                              value={recurringEndsCount}
                              onChange={e => setRecurringEndsCount(Math.max(1, parseInt(e.target.value) || 1))}
                              className="w-12 h-7 border border-slate-200 rounded px-2 text-xs text-center outline-none focus:border-[#188bf6]"
                            />
                            <span className="text-xs text-slate-500">occurrences</span>
                          </div>
                        )}
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Assign to field */}
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Assign to
              </label>
              
              <DropdownMenu open={assigneeDropdownOpen} onOpenChange={setAssigneeDropdownOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="w-full h-10 border border-slate-200 rounded-md px-3 text-sm flex items-center justify-between bg-white hover:border-slate-300 transition-colors text-left focus:ring-1 focus:ring-[#188bf6]"
                  >
                    <span className={selectedAssignee ? "text-slate-800 font-medium" : "text-slate-400"}>
                      {selectedAssignee ? (
                        <div className="flex items-center gap-2">
                          <div className="w-5 h-5 rounded-full bg-blue-100 text-[#188bf6] text-[10px] font-bold flex items-center justify-center">
                            {(selectedAssignee.name || selectedAssignee.email || "U")[0].toUpperCase()}
                          </div>
                          <span>{selectedAssignee.name || selectedAssignee.display_name || selectedAssignee.email}</span>
                        </div>
                      ) : (
                        "Select assignee"
                      )}
                    </span>
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  </button>
                </DropdownMenuTrigger>
                
                <DropdownMenuContent align="start" className="w-[450px] p-2 bg-white max-h-[300px] overflow-y-auto">
                  {/* Search assignees */}
                  <div className="relative mb-2">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Search assignee..."
                      value={assigneeSearch}
                      onChange={e => setAssigneeSearch(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded outline-none focus:border-[#188bf6]"
                    />
                  </div>

                  <DropdownMenuItem
                    onClick={() => {
                      setAssigneeId("");
                      setAssigneeDropdownOpen(false);
                    }}
                    className="flex items-center justify-between text-xs py-2 px-2.5 rounded cursor-pointer"
                  >
                    <span className="text-slate-500 font-medium">Unassigned</span>
                    {!assigneeId && <Check className="w-4 h-4 text-[#188bf6]" />}
                  </DropdownMenuItem>

                  <DropdownMenuSeparator className="my-1" />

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
                          className="flex items-center justify-between text-xs py-2 px-2.5 rounded cursor-pointer hover:bg-slate-50"
                        >
                          <div className="flex items-center gap-2">
                            <div className="w-6 h-6 rounded-full bg-blue-50 border border-blue-200 text-[#188bf6] text-xs font-bold flex items-center justify-center">
                              {initial}
                            </div>
                            <div>
                              <p className="font-semibold text-slate-800">{m.name || m.display_name || m.email}</p>
                              {m.email && m.name && <p className="text-[10px] text-slate-400">{m.email}</p>}
                            </div>
                          </div>
                          {isSelected && <Check className="w-4 h-4 text-[#188bf6]" />}
                        </DropdownMenuItem>
                      );
                    })}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {/* Associated objects */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-700">Associated objects</span>
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Info className="w-3.5 h-3.5 text-slate-400 cursor-pointer" />
                      </TooltipTrigger>
                      <TooltipContent className="text-xs bg-slate-900 text-white">
                        Link this task to contacts, opportunities, or companies.
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>

                {/* Associate to dropdown */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="text-xs font-semibold text-[#188bf6] hover:text-blue-700 flex items-center gap-1 transition-colors"
                    >
                      Associate to <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48 p-1 bg-white">
                    <DropdownMenuLabel className="text-[11px] font-semibold text-slate-400 uppercase px-2 py-1">
                      Other objects
                    </DropdownMenuLabel>
                    <DropdownMenuItem
                      onClick={() => setActiveAssociateType("contacts")}
                      className="flex items-center gap-2 text-xs py-2 px-2.5 cursor-pointer"
                    >
                      <User className="w-4 h-4 text-slate-500" />
                      <span>Contacts</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setActiveAssociateType("opportunities")}
                      className="flex items-center gap-2 text-xs py-2 px-2.5 cursor-pointer"
                    >
                      <Briefcase className="w-4 h-4 text-slate-500" />
                      <span>Opportunities</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setActiveAssociateType("companies")}
                      className="flex items-center gap-2 text-xs py-2 px-2.5 cursor-pointer"
                    >
                      <Building2 className="w-4 h-4 text-slate-500" />
                      <span>Companies</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Selector Popover when user selects object type */}
              {activeAssociateType && (
                <div className="p-3 border border-blue-200 rounded-lg bg-blue-50/50 space-y-2 animate-in fade-in duration-150">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800 capitalize">
                      Select {activeAssociateType}
                    </span>
                    <button
                      type="button"
                      onClick={() => { setActiveAssociateType(null); setObjectSearch(""); }}
                      className="text-slate-400 hover:text-slate-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                    <input
                      type="text"
                      placeholder={`Search ${activeAssociateType}...`}
                      value={objectSearch}
                      onChange={e => setObjectSearch(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded bg-white outline-none focus:border-[#188bf6]"
                    />
                  </div>

                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 bg-white rounded border border-slate-200">
                    {activeAssociateType === "contacts" && (
                      contactsList
                        .filter(c => {
                          const fullName = `${c.first_name || ""} ${c.last_name || ""} ${c.name || ""}`.toLowerCase();
                          return fullName.includes(objectSearch.toLowerCase()) || (c.email || "").toLowerCase().includes(objectSearch.toLowerCase());
                        })
                        .slice(0, 20)
                        .map(c => (
                          <div
                            key={c.id}
                            onClick={() => handleAddAssociation("contact", c)}
                            className="px-3 py-2 text-xs flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                          >
                            <span className="font-semibold text-slate-800">{c.first_name || c.name || "Contact"} {c.last_name || ""}</span>
                            <span className="text-[11px] text-slate-400">{c.email || c.phone || ""}</span>
                          </div>
                        ))
                    )}

                    {activeAssociateType === "opportunities" && (
                      opportunitiesList
                        .filter(o => (o.name || o.title || "").toLowerCase().includes(objectSearch.toLowerCase()))
                        .slice(0, 20)
                        .map(o => (
                          <div
                            key={o.id}
                            onClick={() => handleAddAssociation("opportunity", o)}
                            className="px-3 py-2 text-xs flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                          >
                            <span className="font-semibold text-slate-800">{o.name || o.title || "Deal"}</span>
                            <span className="text-[11px] text-slate-400">{o.monetary_value ? `$${o.monetary_value}` : ""}</span>
                          </div>
                        ))
                    )}

                    {activeAssociateType === "companies" && (
                      companiesList
                        .filter(co => (co.name || "").toLowerCase().includes(objectSearch.toLowerCase()))
                        .slice(0, 20)
                        .map(co => (
                          <div
                            key={co.id}
                            onClick={() => handleAddAssociation("company", co)}
                            className="px-3 py-2 text-xs flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                          >
                            <span className="font-semibold text-slate-800">{co.name}</span>
                            <span className="text-[11px] text-slate-400">{co.industry || co.phone || ""}</span>
                          </div>
                        ))
                    )}
                  </div>
                </div>
              )}

              {/* Render associated objects badges */}
              {associatedObjects.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {associatedObjects.map(obj => (
                    <div
                      key={`${obj.type}-${obj.id}`}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200"
                    >
                      {obj.type === "contact" && <User className="w-3.5 h-3.5 text-blue-500" />}
                      {obj.type === "opportunity" && <Briefcase className="w-3.5 h-3.5 text-emerald-500" />}
                      {obj.type === "company" && <Building2 className="w-3.5 h-3.5 text-purple-500" />}
                      <span className="truncate max-w-[200px]">{obj.name}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveAssociation(obj.type, obj.id)}
                        className="text-slate-400 hover:text-slate-600 ml-0.5"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-400 italic">No associated objects yet</p>
              )}
            </div>

          </div>

          {/* 3. Sticky Footer */}
          <div className="px-6 py-4 border-t border-slate-200 bg-white flex items-center justify-between flex-shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isSaving}
              className="h-9 px-4 text-xs font-semibold text-slate-700 border-slate-200 hover:bg-slate-50"
            >
              Cancel
            </Button>

            <div className="flex items-center gap-2">
              {!taskToEdit && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleSubmit(true)}
                  disabled={isSaving}
                  className="h-9 px-3.5 text-xs font-semibold text-slate-700 border-slate-200 hover:bg-slate-50"
                >
                  Save and add another
                </Button>
              )}
              <Button
                type="button"
                onClick={() => handleSubmit(false)}
                disabled={isSaving}
                className="h-9 px-5 text-xs font-semibold bg-[#188bf6] hover:bg-blue-600 text-white shadow-xs"
              >
                {isSaving ? "Saving..." : "Save"}
              </Button>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
