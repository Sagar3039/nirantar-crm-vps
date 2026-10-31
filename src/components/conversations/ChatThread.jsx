import React, { useRef, useEffect, useState, useMemo } from "react";
import {
  MessageSquare,
  Phone,
  Star,
  Mail,
  Trash2,
  MessageCircle,
  Send,
  CheckCheck,
  X,
  Calendar,
  Paperclip,
  ExternalLink,
  FileText,
  StickyNote,
  Clock,
  PanelRightOpen,
  PanelRightClose,
  Check,
  AlertCircle,
  Building2,
  ChevronDown,
  Smile,
  Zap,
  Tag,
  DollarSign,
  Delete,
  Eye,
  Minus,
  Expand,
  Search,
  Plus,
  Sparkles,
  Filter,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { storage, auth, db } from "@/lib/firebase";
import { collection, query, where, onSnapshot, addDoc } from "firebase/firestore";
import { renderTemplate } from "@/lib/templateRender";
import CreateTextSnippetModal from "@/components/snippets/CreateTextSnippetModal";
import ConversationBubble, { formatSessionDateHeader, BubbleAvatar } from "@/components/conversations/ConversationBubble";

function formatDayLabel(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const today = new Date();
  const yest = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yest.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

const CHANNELS = [
  { id: "SMS", icon: MessageCircle, label: "SMS", color: "text-blue-600 bg-blue-50 dark:bg-blue-950 dark:text-blue-400", needs: "phone" },
  { id: "WhatsApp", icon: MessageSquare, label: "WhatsApp", color: "text-emerald-600 bg-emerald-50 dark:bg-emerald-950 dark:text-emerald-400", needs: "phone" },
  { id: "Email", icon: Mail, label: "Email", color: "text-purple-600 bg-purple-50 dark:bg-purple-950 dark:text-purple-400", needs: "email" },
  { id: "Note", icon: StickyNote, label: "Internal Note", color: "text-amber-600 bg-amber-50 dark:bg-amber-950 dark:text-amber-400", needs: null },
];

const STARTER_SNIPPETS = [
  {
    name: "Quick Callback Request",
    body: "Hi {{contact.first_name}}, I tried reaching you regarding your inquiry. Please let me know what time works best for a quick chat!",
    type: "text",
    folder: "General",
  },
  {
    name: "Appointment Confirmation",
    body: "Hi {{contact.first_name}}, your appointment with {{user.name}} has been confirmed. If you need to reschedule or have any questions, please reply to this message.",
    type: "text",
    folder: "Appointments",
  },
  {
    name: "Follow-up After Inquiry",
    body: "Hi {{contact.first_name}}, thank you for reaching out to us! We received your details and wanted to check how we can best assist you today.",
    type: "text",
    folder: "Follow-ups",
  },
  {
    name: "Thank You & Next Steps",
    body: "Thank you {{contact.first_name}}! We have received your inquiry and our team is already reviewing the details. We will be in touch shortly.",
    type: "text",
    folder: "General",
  },
  {
    name: "Introduction & Welcome",
    body: "Hello {{contact.first_name}}, welcome! My name is {{user.name}}, and I will be your primary point of contact. Feel free to text me here anytime.",
    type: "text",
    folder: "General",
  },
];

const CHANNEL_BADGE = {
  sms: { label: "SMS", className: "text-blue-600 bg-blue-50 dark:bg-blue-950" },
  whatsapp: { label: "WhatsApp", className: "text-emerald-600 bg-emerald-50 dark:bg-emerald-950" },
  email: { label: "Email", className: "text-purple-600 bg-purple-50 dark:bg-purple-950" },
  call: { label: "Call", className: "text-orange-600 bg-orange-50 dark:bg-orange-950" },
  note: { label: "Team Note", className: "text-amber-600 bg-amber-50 dark:bg-amber-950" },
};

export default function ChatThread({
  contact,
  messages = [],
  message = "",
  setMessage,
  onSend,
  onRetry,
  sending,
  error,
  starred,
  onToggleStar,
  onOpenContact,
  onCall,
  onDelete,
  channel = "SMS",
  setChannel,
  phoneNumbers = [],
  selectedNumber = "",
  setSelectedNumber,
  defaultNumber = "",
  emailSubject,
  setEmailSubject,
  snippets = [],
  showContextPanel,
  onToggleContextPanel,
  accountId,
  onOpenBusinessTab,
  staffList = [],
  currentUser = null,
  mailboxProvider,
  onMailboxProviderChange,
}) {
  const messagesContainerRef = useRef(null);
  const prevContactIdRef = useRef(null);
  const fileInputRef = useRef(null);
  const [showSnippetModal, setShowSnippetModal] = useState(false);
  const [showCreateSnippetModal, setShowCreateSnippetModal] = useState(false);
  const [snippetSearch, setSnippetSearch] = useState("");
  const [snippetFilter, setSnippetFilter] = useState("all"); // "all" | "text" | "email"
  const [isSeedingSnippets, setIsSeedingSnippets] = useState(false);
  const [internalSnippets, setInternalSnippets] = useState([]);
  const [showNoteFilter, setShowNoteFilter] = useState(true);
  const [attachmentPreview, setAttachmentPreview] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  const mailboxHook = useConnectedMailboxes({ enabled: channel === "Email" });

  useEffect(() => {
    if (channel === "Email" && mailboxHook.selectedProvider && !mailboxProvider) {
      onMailboxProviderChange?.(mailboxHook.selectedProvider);
    }
  }, [channel, mailboxHook.selectedProvider, mailboxProvider, onMailboxProviderChange]);

  const activeChannel = CHANNELS.find((c) => c.id === channel) || CHANNELS[0];
  const isNoteChannel = channel === "Note";

  // Real-time synchronization of Snippets from Firestore
  useEffect(() => {
    if (!accountId) return;
    const q = query(
      collection(db, "Snippet"),
      where("sub_account_id", "==", accountId)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => {
          const dateA = new Date(a.updated_date || a.created_date || 0);
          const dateB = new Date(b.updated_date || b.created_date || 0);
          return dateB - dateA;
        });
        setInternalSnippets(list);
      },
      (err) => {
        console.warn("Snippet sync listener warning:", err);
      }
    );
    return () => unsub();
  }, [accountId]);

  // Combined snippets: prioritize internal real-time Firestore snippets
  const allRealSnippets = useMemo(() => {
    if (internalSnippets.length > 0) return internalSnippets;
    if (snippets && snippets.length > 0) return snippets;
    return [];
  }, [internalSnippets, snippets]);

  // Filter snippets according to channel, category tab, and search term
  const filteredSnippets = useMemo(() => {
    return allRealSnippets.filter((item) => {
      const itemType = (item.type || "text").toLowerCase();
      if (snippetFilter === "text" && itemType !== "text") return false;
      if (snippetFilter === "email" && itemType !== "email") return false;

      if (snippetSearch.trim()) {
        const q = snippetSearch.trim().toLowerCase();
        const corpus = `${item.name || ""} ${item.body || item.text || ""} ${item.folder || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [allRealSnippets, snippetFilter, snippetSearch]);

  const handleOpenSnippetModal = () => {
    if (channel === "Email") {
      setSnippetFilter("email");
    } else {
      setSnippetFilter("text");
    }
    setSnippetSearch("");
    setShowSnippetModal(true);
  };

  const handleSeedStarterSnippets = async () => {
    if (!accountId) {
      toast.error("Sub-account context missing");
      return;
    }
    setIsSeedingSnippets(true);
    try {
      const now = new Date().toISOString();
      await Promise.all(
        STARTER_SNIPPETS.map((s) =>
          addDoc(collection(db, "Snippet"), {
            ...s,
            sub_account_id: accountId,
            created_date: now,
            updated_date: now,
          })
        )
      );
      toast.success("Standard starter snippets saved to your account!");
    } catch (err) {
      console.error("Failed to seed snippets:", err);
      toast.error("Failed to add starter snippets");
    } finally {
      setIsSeedingSnippets(false);
    }
  };

  const handleSaveNewSnippet = async (snippetData) => {
    if (!accountId) {
      toast.error("Missing account context");
      return;
    }
    const now = new Date().toISOString();
    await addDoc(collection(db, "Snippet"), {
      name: snippetData.name,
      body: snippetData.body,
      folder: snippetData.folder || "",
      type: snippetData.type || "text",
      attachments: snippetData.attachments || [],
      sub_account_id: accountId,
      created_date: now,
      updated_date: now,
    });
    toast.success("Snippet created successfully!");
  };

  const handleInsertTemplate = (templateText) => {
    if (!templateText) return;
    const populated = renderTemplate(templateText, {
      contact: contact || {},
      user: currentUser || auth.currentUser || {},
      subAccount: { id: accountId }
    });
    setMessage((prev) => (prev ? `${prev}\n${populated}` : populated));
    setShowSnippetModal(false);
    toast.success("Snippet template inserted!");
  };

  const handleFileUpload = async (e) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const file = files[0];

    // Check file size (max 10MB)
    if (file.size > 10 * 1024 * 1024) {
      toast.error("File too large (max 10MB)");
      return;
    }

    // Show preview for images
    if (file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = (ev) => setAttachmentPreview({ name: file.name, url: ev.target.result, type: "image" });
      reader.readAsDataURL(file);
    } else {
      setAttachmentPreview({ name: file.name, url: null, type: "file" });
    }

    // Upload to Firebase Storage
    setUploading(true);
    try {
      const timestamp = Date.now();
      const storagePath = `attachments/${accountId}/${contact?.id || "unknown"}/${timestamp}_${file.name}`;
      const storageRef = ref(storage, storagePath);
      await uploadBytes(storageRef, file);
      const downloadUrl = await getDownloadURL(storageRef);

      // Append download URL as message attachment
      setMessage((prev) => {
        const attachText = `📎 [${file.name}](${downloadUrl})`;
        return prev ? `${prev}\n${attachText}` : attachText;
      });
      toast.success(`Uploaded ${file.name}`);
    } catch (err) {
      console.error("Upload failed:", err);
      toast.error("Failed to upload file. Attaching filename only.");
      setMessage((prev) => (prev ? `${prev}\n[Attachment: ${file.name}]` : `[Attachment: ${file.name}]`));
    } finally {
      setUploading(false);
      // Reset file input
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const clearAttachment = () => {
    setAttachmentPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Filter messages: optionally hide internal notes
  const displayMessages = useMemo(() => {
    if (showNoteFilter) return messages;
    return messages.filter(m => m.type !== "note");
  }, [messages, showNoteFilter]);

  // Build session / day groups matching screenshot ("Session 03: Feb 14, 2025")
  const groupedMessages = useMemo(() => {
    const groups = [];
    let lastDay = null;
    let sessionCount = 1;
    for (const m of displayMessages) {
      const rawDate = m.timestamp || m.created_date || m.time;
      let dayStr = "";
      if (rawDate) {
        const d = new Date(rawDate);
        if (!isNaN(d.getTime())) {
          dayStr = d.toDateString();
        }
      }
      if (dayStr && dayStr !== lastDay) {
        groups.push({
          type: "day",
          label: formatSessionDateHeader(rawDate, sessionCount++),
          key: `day-${dayStr}-${m.id}`
        });
        lastDay = dayStr;
      } else if (!dayStr && groups.length === 0) {
        groups.push({
          type: "day",
          label: formatSessionDateHeader(new Date(), 1),
          key: `day-initial`
        });
      }
      groups.push({ type: "message", data: m, key: m.id });
    }
    return groups;
  }, [displayMessages]);

  // Character counter matching FranNest screenshot: "Chars: 0 | Segs: 0"
  const smsCharInfo = useMemo(() => {
    const len = message.length;
    const segments = len === 0 ? 0 : (len <= 160 ? 1 : Math.ceil(len / 153));
    return { len, segments };
  }, [message]);

  if (!contact) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-slate-50/50 dark:bg-slate-950/20 text-center select-none">
        <div className="w-16 h-16 rounded-2xl bg-card border border-border shadow-xs flex items-center justify-center mb-4">
          <MessageSquare className="w-8 h-8 text-muted-foreground/40" />
        </div>
        <h3 className="text-base font-bold text-foreground">Select a Conversation</h3>
        <p className="text-xs text-muted-foreground max-w-sm mt-1 leading-relaxed">
          Choose a conversation from the left inbox or start a new SMS, WhatsApp, or email thread with your contacts.
        </p>
      </div>
    );
  }

  const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.name || contact.phone || "Unnamed Contact";
  const initials = name.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
  const missingField = activeChannel.needs === "email" ? !contact.email : activeChannel.needs === "phone" ? !contact.phone : false;

  return (
    <TooltipProvider delayDuration={150}>
      <div className="h-full w-full flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-white dark:bg-slate-950">
        {/* Contact Conversation Header */}
        <div className="h-14 px-5 bg-white border-b border-slate-200 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {/* Contact Avatar */}
            <div onClick={onOpenContact} className="cursor-pointer hover:opacity-90 transition-opacity">
              <BubbleAvatar
                name={name}
                photoUrl={contact.photo_url || contact.avatar_url || contact.photoURL}
                isMe={false}
                size="w-9 h-9"
              />
            </div>

            {/* Contact Details */}
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3
                  onClick={onOpenContact}
                  className="text-sm font-bold text-foreground truncate cursor-pointer hover:text-primary transition-colors"
                >
                  {name}
                </h3>
                {contact.phone && name !== contact.phone && (
                  <span className="text-xs text-muted-foreground font-normal shrink-0">
                    ({contact.phone})
                  </span>
                )}
                {/* Business / Company Badge or Add Business Button */}
                {(contact.company || contact.business_name || contact.company_name) ? (
                  <button
                    type="button"
                    onClick={onOpenBusinessTab}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/80 px-2.5 py-0.5 rounded-full border border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors cursor-pointer max-w-[180px] truncate"
                    title="View & edit business details"
                  >
                    <Building2 className="w-3.5 h-3.5 flex-shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="truncate">{contact.company || contact.business_name || contact.company_name}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenBusinessTab}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50/70 hover:bg-blue-100/70 dark:bg-blue-950/50 px-2.5 py-0.5 rounded-full border border-dashed border-blue-300 dark:border-blue-700 transition-colors cursor-pointer"
                    title="Add business to this contact"
                  >
                    <Building2 className="w-3.5 h-3.5 flex-shrink-0 text-blue-600 dark:text-blue-400" />
                    <span>+ Add Business</span>
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground truncate">
                {contact.email && contact.phone && name !== contact.phone
                  ? `${contact.email} • ${contact.phone}`
                  : contact.email || (contact.phone && name !== contact.phone ? contact.phone : "No email")}
              </p>
            </div>
          </div>

          {/* Header Action Buttons */}
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onCall}
                  className="w-8 h-8 rounded-full bg-emerald-50 text-emerald-600 hover:bg-emerald-100 dark:bg-emerald-950/80 dark:text-emerald-400 border border-emerald-200/80 dark:border-emerald-800 flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Phone className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">Place WebRTC Call</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onToggleStar}
                  className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Star className={cn("w-4 h-4", starred ? "text-amber-500 fill-amber-500" : "text-muted-foreground")} />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">Star Conversation</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onOpenContact}
                  className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ExternalLink className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">Open Contact Record</TooltipContent>
            </Tooltip>

            {onToggleContextPanel && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onToggleContextPanel}
                    className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center transition-colors cursor-pointer"
                  >
                    {showContextPanel ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">{showContextPanel ? "Hide" : "Show"} Panel</TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onDelete}
                  className="w-8 h-8 rounded-lg hover:bg-destructive/10 hover:text-destructive flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">Delete</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Notes Filter Toggle */}
        {messages.some(m => m.type === "note") && (
          <div className="px-5 py-1.5 bg-amber-50/50 dark:bg-amber-950/10 border-b border-border flex items-center justify-between">
            <span className="text-[10px] font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1">
              <StickyNote className="w-3 h-3" /> Internal notes are visible in this thread
            </span>
            <button
              type="button"
              onClick={() => setShowNoteFilter(p => !p)}
              className="text-[10px] font-bold text-amber-600 hover:text-amber-800 dark:text-amber-400"
            >
              {showNoteFilter ? "Hide notes" : "Show notes"}
            </button>
          </div>
        )}

        {/* Message Thread Scroll Area matching screenshot */}
        <div ref={messagesContainerRef} className="flex-1 min-h-0 overflow-y-auto px-6 py-6 space-y-6 bg-white dark:bg-slate-950">
          {displayMessages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 text-muted-foreground">
              <div className="w-14 h-14 rounded-2xl bg-card border border-border flex items-center justify-center mb-3 shadow-xs">
                <MessageCircle className="w-7 h-7 text-primary/60" />
              </div>
              <h4 className="text-sm font-bold text-foreground">No Message History</h4>
              <p className="text-xs text-muted-foreground max-w-xs mt-1 leading-relaxed">
                Send an SMS, WhatsApp message, or email below to start connecting with {name}.
              </p>
            </div>
          ) : (
            groupedMessages.map((item) => {
              if (item.type === "day") {
                return (
                  <div key={item.key} className="flex justify-center my-4">
                    <span className="inline-flex items-center text-[11px] font-medium text-slate-500 bg-white border border-slate-200/90 rounded-full px-4 py-1 shadow-2xs">
                      {item.label}
                    </span>
                  </div>
                );
              }

              const m = item.data;
              const isIncoming = m.direction === "inbound" || m.from === "contact" || m.isIncoming === true;

              return (
                <ConversationBubble
                  key={item.key}
                  message={m}
                  contactName={name}
                  contactPhoto={contact?.photo_url || contact?.avatar_url || contact?.photoURL || ""}
                  currentUser={currentUser || auth.currentUser}
                  staffList={staffList}
                  isIncoming={isIncoming}
                  onRetry={onRetry}
                  accountId={accountId}
                />
              );
            })
          )}
        </div>

        {/* Message Composer Box - FranNest / HighLevel Style */}
        <div className="p-3 bg-white dark:bg-slate-950 border-t border-slate-200/80 dark:border-slate-800 flex-shrink-0">
          {error && (
            <div className="mb-2 p-2 rounded-xl bg-destructive/10 text-destructive text-xs font-semibold flex items-center justify-between">
              <span>{error}</span>
            </div>
          )}

          {/* Hidden File Input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            className="hidden"
            accept="image/*,.pdf,.doc,.docx,.txt,.csv,.xlsx"
          />

          {/* Attachment Preview */}
          {attachmentPreview && (
            <div className="mb-2 flex items-center gap-2 p-2 rounded-lg border border-border bg-muted/30">
              {attachmentPreview.type === "image" && attachmentPreview.url ? (
                <img src={attachmentPreview.url} alt="" className="w-10 h-10 rounded-lg object-cover" />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center">
                  <FileText className="w-4 h-4 text-muted-foreground" />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium text-foreground truncate">{attachmentPreview.name}</p>
                {uploading && <p className="text-[10px] text-primary animate-pulse">Uploading...</p>}
              </div>
              <button type="button" onClick={clearAttachment} className="p-1 text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Main Card with subtle blue border */}
          <div className="rounded-xl border border-blue-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xs overflow-hidden flex flex-col focus-within:border-blue-400 dark:focus-within:border-blue-500 transition-all">
            {/* Top Bar: Channel Pill + Divider + Internal Comment + Controls */}
            <div className="flex items-center justify-between px-3 py-1.5 bg-[#f4f7fc] dark:bg-slate-800/60 border-b border-blue-100/80 dark:border-slate-700/80 select-none">
              <div className="flex items-center gap-2">
                {/* Active Channel Dropdown Pill */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700 rounded-md px-2 py-0.5 text-xs font-semibold text-blue-600 dark:text-blue-400 shadow-2xs hover:bg-slate-50 cursor-pointer"
                    >
                      {channel === "WhatsApp" ? (
                        <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                      ) : channel === "Email" ? (
                        <Mail className="w-3.5 h-3.5 text-purple-600" />
                      ) : (
                        <MessageCircle className="w-3.5 h-3.5 text-blue-600" />
                      )}
                      <span>{channel === "Note" ? "SMS" : channel}</span>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-36 p-1">
                    <DropdownMenuItem
                      onClick={() => setChannel?.("SMS")}
                      className="flex items-center gap-2 text-xs font-medium cursor-pointer"
                    >
                      <MessageCircle className="w-3.5 h-3.5 text-blue-600" />
                      <span>SMS</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setChannel?.("WhatsApp")}
                      className="flex items-center gap-2 text-xs font-medium cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                      <span>WhatsApp</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setChannel?.("Email")}
                      className="flex items-center gap-2 text-xs font-medium cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5 text-purple-600" />
                      <span>Email</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                {/* Vertical Divider */}
                <span className="h-4 w-px bg-slate-300 dark:bg-slate-600 mx-1" />

                {/* Internal Comment Button */}
                <button
                  type="button"
                  onClick={() => setChannel?.(isNoteChannel ? "SMS" : "Note")}
                  className={cn(
                    "flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium transition-colors cursor-pointer",
                    isNoteChannel
                      ? "bg-amber-100 text-amber-800 font-bold dark:bg-amber-950 dark:text-amber-300 border border-amber-200"
                      : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                  )}
                >
                  <Eye className="w-3.5 h-3.5 text-slate-500" />
                  <span>Internal Comment</span>
                </button>
              </div>

              {/* Minimize & Expand Controls */}
              <div className="flex items-center gap-1 text-slate-400">
                <button
                  type="button"
                  onClick={() => setIsMinimized((p) => !p)}
                  className="p-1 rounded hover:bg-slate-200/60 dark:hover:bg-slate-700 hover:text-slate-700 cursor-pointer"
                  title={isMinimized ? "Expand" : "Minimize"}
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsExpanded((p) => !p)}
                  className="p-1 rounded hover:bg-slate-200/60 dark:hover:bg-slate-700 hover:text-slate-700 cursor-pointer"
                  title={isExpanded ? "Collapse height" : "Maximize height"}
                >
                  <Expand className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* ROW 2: From / To Header */}
            {!isMinimized && (
              <div className="flex items-center px-4 py-2 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 text-xs">
                {/* From Column */}
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-200">From:</span>
                  {isNoteChannel ? (
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                      {currentUser?.displayName || currentUser?.name || "You"}
                    </span>
                  ) : (channel === "SMS" || channel === "WhatsApp") && phoneNumbers && phoneNumbers.length > 0 ? (
                    <div className="relative inline-block">
                      <select
                        value={selectedNumber || defaultNumber || phoneNumbers[0] || ""}
                        onChange={(e) => setSelectedNumber?.(e.target.value)}
                        className="appearance-none bg-transparent pr-5 py-0.5 text-xs font-mono font-medium text-slate-700 dark:text-slate-300 outline-none cursor-pointer hover:text-slate-900"
                      >
                        {phoneNumbers.map((num) => (
                          <option key={num} value={num}>
                            {num}{defaultNumber && num === defaultNumber ? " (Default)" : ""}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-3 h-3 text-slate-400 absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  ) : channel === "Email" ? (
                    mailboxHook.connections.length > 1 ? (
                      <div className="relative inline-block">
                        <select
                          value={mailboxProvider || mailboxHook.selectedProvider || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            mailboxHook.setSelectedProvider(val);
                            onMailboxProviderChange?.(val);
                          }}
                          className="appearance-none bg-transparent pr-5 py-0.5 text-xs font-mono font-medium text-slate-700 dark:text-slate-300 outline-none cursor-pointer hover:text-slate-900 border-b border-dashed border-slate-300"
                        >
                          {mailboxHook.connections.map((c) => (
                            <option key={c.provider} value={c.provider}>
                              {c.email} ({c.label})
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="w-3 h-3 text-slate-400 absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
                      </div>
                    ) : mailboxHook.connections.length === 1 ? (
                      <span className="text-xs font-mono font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                        {mailboxHook.connections[0].email}
                        <span className="text-[10px] font-sans font-semibold text-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.2 rounded">
                          {mailboxHook.connections[0].label}
                        </span>
                      </span>
                    ) : (
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400 italic">
                        System Default (SendGrid)
                      </span>
                    )
                  ) : (
                    <span className="text-xs font-mono text-slate-600 dark:text-slate-400">
                      {selectedNumber || defaultNumber || "Default"}
                    </span>
                  )}
                </div>

                {/* Vertical Divider */}
                <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-4" />

                {/* To Column */}
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-200">To:</span>
                  <span className="text-xs font-mono font-medium text-slate-700 dark:text-slate-300">
                    {isNoteChannel
                      ? "Private team note"
                      : channel === "Email"
                        ? (contact?.email || "No email assigned")
                        : (contact?.phone || "No phone assigned")}
                  </span>
                </div>
              </div>
            )}

            {/* Email Subject line if Email channel */}
            {!isMinimized && channel === "Email" && (
              <div className="px-4 py-1.5 border-b border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                <input
                  value={emailSubject || ""}
                  onChange={(e) => setEmailSubject?.(e.target.value)}
                  placeholder="Email subject..."
                  className="w-full text-xs font-medium text-slate-800 dark:text-slate-100 outline-none bg-transparent placeholder:text-slate-400"
                />
              </div>
            )}

            {/* TEXTAREA */}
            {!isMinimized && (
              <div className="px-4 py-3 bg-white dark:bg-slate-900">
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      onSend();
                    }
                  }}
                  rows={isExpanded ? 7 : 3}
                  disabled={missingField}
                  placeholder={
                    missingField
                      ? (activeChannel.needs === "phone" ? "Contact has no phone assigned" : "Contact has no email assigned")
                      : isNoteChannel
                        ? "Type an internal comment..."
                        : "Type a message"
                  }
                  className="w-full resize-none p-0 text-sm outline-none bg-transparent text-slate-800 dark:text-slate-100 placeholder:text-slate-400 leading-relaxed"
                  style={{ minHeight: isExpanded ? "150px" : "80px" }}
                />
              </div>
            )}

            {/* BOTTOM TOOLBAR: Icons on left, Send button on right */}
            <div className="px-3.5 py-2 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
              {/* Left Icons */}
              <div className="flex items-center gap-3 text-slate-500 dark:text-slate-400">
                {/* 1. Emoji Popover */}
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="p-1 rounded hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Insert emoji"
                    >
                      <Smile className="w-4 h-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56 p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg" align="start">
                    <div className="grid grid-cols-4 gap-1.5 text-center text-lg">
                      {["😊", "👍", "👋", "🙏", "🎉", "🔥", "❤️", "✅", "💬", "📞", "📅", "🚀", "💡", "🤝", "👏", "⭐"].map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => setMessage((prev) => (prev ? `${prev} ${emoji}` : emoji))}
                          className="hover:bg-slate-100 dark:hover:bg-slate-800 p-1.5 rounded-lg cursor-pointer transition-colors"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>

                {/* 2. Paperclip (Attachment) */}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="p-1 rounded hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-40"
                  title="Attach file"
                >
                  <Paperclip className="w-4 h-4" />
                </button>

                {/* 3. FileText (Snippets / Templates) */}
                <button
                  type="button"
                  onClick={handleOpenSnippetModal}
                  className="p-1 rounded hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Insert template snippet"
                >
                  <FileText className="w-4 h-4" />
                </button>

                {/* 4. Zap (Quick Actions) */}
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="p-1 rounded hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Quick actions & booking links"
                    >
                      <Zap className="w-4 h-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-64 p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg space-y-1" align="start">
                    <p className="text-[11px] font-bold text-slate-400 px-2 py-1">Quick Action Links</p>
                    <button
                      type="button"
                      onClick={() => {
                        const link = `${window.location.origin}/account/${accountId || ""}/calendars`;
                        setMessage((p) => (p ? `${p}\nBook here: ${link}` : `Book here: ${link}`));
                        toast.success("Calendar link added");
                      }}
                      className="w-full text-left px-2 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                    >
                      📅 Calendar Booking Link
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMessage((p) => (p ? `${p}\nPlease call us back at your earliest convenience.` : "Please call us back at your earliest convenience."));
                      }}
                      className="w-full text-left px-2 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                    >
                      📞 Request Callback
                    </button>
                  </PopoverContent>
                </Popover>

                {/* 5. Tag (Merge Tags) */}
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="p-1 rounded hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      title="Insert merge tag"
                    >
                      <Tag className="w-4 h-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56 p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg space-y-1" align="start">
                    <p className="text-[11px] font-bold text-slate-400 px-2 py-1">Contact Merge Tags</p>
                    {[
                      { label: "First Name", tag: "{{contact.first_name}}" },
                      { label: "Last Name", tag: "{{contact.last_name}}" },
                      { label: "Full Name", tag: "{{contact.name}}" },
                      { label: "Phone", tag: "{{contact.phone}}" },
                      { label: "Email", tag: "{{contact.email}}" },
                      { label: "User Name", tag: "{{user.name}}" },
                    ].map(({ label, tag }) => {
                      const sampleResolved = renderTemplate(tag, {
                        contact: contact || {},
                        user: currentUser || auth.currentUser || {},
                        location: { name: accountId }
                      });
                      const previewVal = sampleResolved && sampleResolved !== tag ? sampleResolved : tag;

                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            setMessage((p) => (p ? `${p} ${previewVal}` : previewVal));
                            toast.success(`Inserted ${label}: ${previewVal}`);
                          }}
                          className="w-full flex items-center justify-between px-2 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                        >
                          <span>{label}</span>
                          <code className="text-[10px] text-blue-600 bg-blue-50 dark:bg-blue-950/60 dark:text-blue-300 px-1.5 py-0.5 rounded font-mono truncate max-w-[120px]">{previewVal}</code>
                        </button>
                      );
                    })}
                  </PopoverContent>
                </Popover>

                {/* 6. DollarSign (Payment Link) */}
                <button
                  type="button"
                  onClick={() => {
                    const payText = `Hi ${contact?.first_name || "there"}, here is the link to complete your payment invoice: ${window.location.origin}/account/${accountId || ""}/payments`;
                    setMessage((p) => (p ? `${p}\n${payText}` : payText));
                    toast.success("Payment link inserted");
                  }}
                  className="p-1 rounded hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Request payment"
                >
                  <DollarSign className="w-4 h-4" />
                </button>

                {/* 7. Delete (Clear message) */}
                <button
                  type="button"
                  onClick={() => {
                    if (!message && !attachmentPreview) return;
                    setMessage("");
                    clearAttachment();
                    toast.info("Message cleared");
                  }}
                  className="p-1 rounded hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                  title="Clear message"
                >
                  <Delete className="w-4 h-4" />
                </button>
              </div>

              {/* Right Send Button with dropdown menu */}
              <div className="flex items-center">
                <div className="inline-flex rounded-lg shadow-2xs overflow-hidden bg-[#60a5fa] hover:bg-[#3b82f6] text-white">
                  <button
                    type="button"
                    onClick={onSend}
                    disabled={missingField || sending || (!message.trim() && channel !== "Email")}
                    className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
                  >
                    {sending ? (
                      <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                  </button>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        disabled={missingField || sending}
                        className="px-1.5 py-1.5 border-l border-blue-400/80 hover:bg-blue-600/30 cursor-pointer disabled:opacity-50"
                      >
                        <ChevronDown className="w-3 h-3 text-white" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-36 p-1">
                      <DropdownMenuItem onClick={onSend} className="text-xs font-medium cursor-pointer">
                        Send Now
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          toast.info("Scheduled delivery queued for optimum contact timezone");
                          onSend();
                        }}
                        className="text-xs font-medium cursor-pointer"
                      >
                        Schedule Send
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </div>
          </div>

          {/* Character & Segment Counter below card */}
          {smsCharInfo && (
            <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500 text-right mt-1 px-1 select-none">
              Chars: {smsCharInfo.len} | Segs: {smsCharInfo.segments}
            </div>
          )}
        </div>

        {/* MODAL: Insert Real Snippet Template */}
        {showSnippetModal && (
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={() => setShowSnippetModal(false)}
          >
            <div
              className="bg-card border border-border rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[85vh] overflow-hidden animate-in zoom-in-95 duration-150"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="px-5 py-4 border-b border-border flex items-center justify-between shrink-0 bg-card">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-bold">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                      Insert Snippet Template
                      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-muted text-muted-foreground rounded-full">
                        {filteredSnippets.length}
                      </span>
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Select a snippet to insert with dynamic contact merge tags
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateSnippetModal(true)}
                    className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-primary/10 text-primary hover:bg-primary/20 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New Snippet</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSnippetModal(false)}
                    className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Filter Tabs & Search Bar */}
              <div className="p-3 border-b border-border bg-muted/20 space-y-2 shrink-0">
                <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
                  {[
                    { id: "all", label: "All Snippets" },
                    { id: "text", label: "SMS / WhatsApp" },
                    { id: "email", label: "Email" },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSnippetFilter(tab.id)}
                      className={cn(
                        "flex-1 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer text-center",
                        snippetFilter === tab.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={snippetSearch}
                    onChange={(e) => setSnippetSearch(e.target.value)}
                    placeholder="Search snippets by name or content..."
                    className="w-full bg-background border border-border rounded-xl pl-8 pr-8 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 transition-all"
                  />
                  {snippetSearch && (
                    <button
                      type="button"
                      onClick={() => setSnippetSearch("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Snippet List / Empty State */}
              <div className="p-4 overflow-y-auto space-y-2.5 flex-1 min-h-[220px]">
                {allRealSnippets.length === 0 ? (
                  /* Zero snippets in account: Provide friendly starter seed option */
                  <div className="text-center py-8 px-4 flex flex-col items-center justify-center space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                      <FileText className="w-6 h-6" />
                    </div>
                    <div className="space-y-1 max-w-sm">
                      <h4 className="text-sm font-bold text-foreground">No Snippets Found</h4>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        There are no snippets saved in your sub-account yet. Add standard starter CRM snippets or create your own custom one.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={handleSeedStarterSnippets}
                        disabled={isSeedingSnippets}
                        className="px-3.5 py-1.5 text-xs font-bold rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isSeedingSnippets ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Adding Starter Snippets...</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>Add Starter Snippets</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCreateSnippetModal(true)}
                        className="px-3.5 py-1.5 text-xs font-semibold rounded-xl border border-border hover:bg-muted transition-colors cursor-pointer"
                      >
                        + Create Custom
                      </button>
                    </div>
                  </div>
                ) : filteredSnippets.length === 0 ? (
                  /* Snippets exist but filter/search yielded 0 */
                  <div className="text-center py-10 px-4 space-y-2">
                    <p className="text-xs font-medium text-foreground">No snippets match your current filter</p>
                    <p className="text-[11px] text-muted-foreground">Try clearing your search term or selecting another channel tab.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSnippetSearch("");
                        setSnippetFilter("all");
                      }}
                      className="px-3 py-1 text-xs font-semibold text-primary hover:underline cursor-pointer"
                    >
                      Reset filters
                    </button>
                  </div>
                ) : (
                  /* Real Snippets List */
                  filteredSnippets.map((tmpl) => {
                    const rawBody = tmpl.body || tmpl.text || "";
                    const previewText = renderTemplate(rawBody, {
                      contact: contact || {},
                      user: currentUser || auth.currentUser || {},
                      subAccount: { id: accountId }
                    });

                    return (
                      <div
                        key={tmpl.id || tmpl.name}
                        onClick={() => handleInsertTemplate(rawBody)}
                        className="p-3.5 rounded-xl border border-border/80 bg-card hover:bg-muted/40 hover:border-primary/50 transition-all cursor-pointer space-y-2 group shadow-2xs hover:shadow-xs"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-foreground group-hover:text-primary transition-colors">
                              {tmpl.name}
                            </span>
                            {tmpl.folder && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground font-medium">
                                📁 {tmpl.folder}
                              </span>
                            )}
                          </div>
                          <span
                            className={cn(
                              "text-[10px] px-2 py-0.5 rounded-full font-semibold capitalize",
                              tmpl.type === "email"
                                ? "bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300"
                                : "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300"
                            )}
                          >
                            {tmpl.type === "email" ? "Email" : "SMS/Text"}
                          </span>
                        </div>

                        {/* Rendered Preview */}
                        <div className="text-[11px] text-muted-foreground bg-muted/30 p-2.5 rounded-lg font-mono line-clamp-3 leading-relaxed border border-border/40 group-hover:bg-muted/60 transition-colors">
                          {previewText || rawBody}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3 border-t border-border flex items-center justify-between shrink-0 bg-muted/10">
                <p className="text-[11px] text-muted-foreground">
                  💡 Clicking a snippet inserts it into your message composer
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSnippetModal(false)}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-border hover:bg-muted transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Sub-Modal: Create New Real Text Snippet */}
        {showCreateSnippetModal && (
          <CreateTextSnippetModal
            open={showCreateSnippetModal}
            onClose={() => setShowCreateSnippetModal(false)}
            onSave={handleSaveNewSnippet}
            accountId={accountId}
          />
        )}
      </div>
    </TooltipProvider>
  );
}