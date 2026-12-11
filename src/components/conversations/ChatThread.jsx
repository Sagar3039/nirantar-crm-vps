import React, { useRef, useEffect, useLayoutEffect, useState, useMemo } from "react";
import { ACTIVITY_KINDS, ThreadActivityRow, mergeThreadActivities, useThreadActivities } from "@/components/conversations/ThreadActivities";
import {
  MessageSquare,
  Phone,
  Star,
  Mail,
  MailOpen,
  Trash2,
  MessageCircle,
  Send,
  X,
  Paperclip,
  ExternalLink,
  FileText,
  StickyNote,
  PanelRightOpen,
  PanelRightClose,
  Building2,
  ChevronDown,
  Smile,
  DollarSign,
  Delete,
  Minus,
  Expand,
  Search,
  Plus,
  Sparkles,
  Loader2,
  MessagesSquare,
  Facebook,
  Instagram,
  ArrowLeft,
  MoreVertical,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { contactHeaderSubline } from "@/lib/contactHeaderModel";
import { insertMention, memberName, mentionQuery, mentionSuggestions, mentionedUids } from "@/lib/noteMentions";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import MergeFieldPicker from "@/components/bulk/MergeFieldPicker";
import EmailFromPicker from "@/components/conversations/EmailFromPicker";
import EmailRichEditor from "@/components/conversations/EmailRichEditor";
import { fromPayload, parseEmailList, MAX_COPIES } from "@/lib/emailComposerModel";
import QuickLinks from "@/components/conversations/QuickLinks";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, isAgencyOwnerHere } from "@/lib/permissions";
import { useAiSpellcheck } from "@/components/ai/AiSpellcheck";
import AiConversationTools from "@/components/ai/AiConversationTools";
import { toast } from "sonner";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { useWorkspaceEmail } from "@/hooks/useWorkspaceEmail";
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
import { auth } from "@/lib/firebase";
import { uploadConversationAttachment, formatBytes, MAX_ATTACHMENT_BYTES } from "@/lib/conversationMessaging";
import MediaPicker from "@/components/marketing/MediaPicker";
import ScheduledMessages, { ScheduleDialog } from "@/components/conversations/ScheduledMessages";
import PaymentLinkPicker from "@/components/conversations/PaymentLinkPicker";
import AiSuggestions from "@/components/conversations/AiSuggestions";
import { storeAdd, storeWatch } from "@/lib/accountStore";
import { renderTemplate } from "@/lib/templateRender";
import CreateTextSnippetModal from "@/components/snippets/CreateTextSnippetModal";
import ConversationBubble, { formatSessionDateHeader, BubbleAvatar } from "@/components/conversations/ConversationBubble";
import { COMPOSER_CHANNEL_TYPE, MAX_CHANNEL_TEXT, composerChannelFor, isChatComposerChannel, isChatChannel as isChatType, channelSendErrorMessage } from "@/lib/conversationChannels";
import { MessageMenu, MessageInfoSheet, copyToClipboard } from "@/components/conversations/MessageInfo";
import { messageMenuItems, messageSource, messageTimeMs, replyChannelFor, replySubject, resendPlan, copyTextOf, resolvedOriginLink } from "@/lib/messageInfoModel";
import { loadMessageExtras, resendMessage } from "@/lib/messageInfo";
import { friendlySendError } from "@/lib/errorMessage";
import { useNavigate, useOutletContext } from "react-router-dom";
import DltAssist from "@/components/sms/DltAssist";
import WhatsAppComposerBar from "@/components/whatsapp/WhatsAppComposerBar";
import { useWhatsAppStatus } from "@/components/whatsapp/useWhatsApp";
import { whatsappWindow } from "@/lib/whatsappModel";
import { senderNoteFor, sameNumber } from "@/lib/conversationNumber";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate, formatNumber } from "@/i18n/format";

function formatDayLabel(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const today = new Date();
  const yest = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return tr("conversations:thread.today");
  if (d.toDateString() === yest.toDateString()) return tr("conversations:thread.yesterday");
  return formatDate(d, { month: "short", day: "numeric", year: "numeric" });
}

// Composer channels; the button label is thread.composer.channels.<id> (the ids are what the page compares).
const CHANNELS = [
  { id: "SMS", icon: MessageCircle, color: "text-blue-400 bg-blue-500/10 dark:bg-blue-950 dark:text-blue-400", needs: "phone" },
  { id: "WhatsApp", icon: MessageSquare, color: "text-emerald-400 bg-emerald-500/10 dark:bg-emerald-950 dark:text-emerald-400", needs: "phone" },
  { id: "Email", icon: Mail, color: "text-blue-400 bg-blue-500/10 dark:bg-blue-950 dark:text-blue-400", needs: "email" },
  { id: "Chat", icon: MessagesSquare, color: "text-violet-400 bg-violet-500/10", needs: "chat" },
  { id: "Facebook", icon: Facebook, color: "text-blue-400 bg-blue-500/10", needs: "chat" },
  { id: "Instagram", icon: Instagram, color: "text-pink-400 bg-pink-500/10", needs: "chat" },
  { id: "Note", icon: StickyNote, color: "text-amber-400 bg-amber-500/10 dark:bg-amber-950 dark:text-amber-400", needs: null },
];

/** "From" / "To" of the composer on website chat, Facebook and Instagram (thread.composer.chat_from.<channel>). */
const CHAT_FROM = new Set(["Chat", "Facebook", "Instagram"]);
function chatRecipient(channel, contact, name) {
  if (channel === "Instagram" && contact?.instagram_username) return `@${String(contact.instagram_username).replace(/^@/, "")}`;
  if (channel === "Chat") return tr("conversations:thread.composer.website_visitor", { name });
  return name;
}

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

// [from us, size of the bubble]
const SKELETON_MESSAGES = [
  [false, "h-10 w-[38%]"], [true, "h-14 w-[46%]"], [false, "h-10 w-[30%]"], [false, "h-14 w-[50%]"],
  [true, "h-10 w-[34%]"], [false, "h-10 w-[42%]"], [true, "h-14 w-[40%]"],
];

/** The messages that are on their way, shaped like ConversationBubble, the newest one at the bottom. Never scrolls. */
function ThreadSkeleton({ label }) {
  return (
    <SkeletonGroup label={label} className="flex h-full flex-col justify-end gap-4">
      {SKELETON_MESSAGES.map(([own, size], i) => (
        <div key={i} className={cn("flex shrink-0 flex-col", own ? "items-end" : "items-start")}>
          <div className={cn("mb-1.5 flex items-center gap-2", own && "flex-row-reverse")}>
            <Skeleton className="h-6 w-6 shrink-0 rounded-full" />
            <Skeleton className="h-2.5 w-24 opacity-60" />
          </div>
          <Skeleton className={cn("rounded-xl", own ? "mr-8 rounded-tr-md" : "ml-8 rounded-tl-md", size)} />
        </div>
      ))}
    </SkeletonGroup>
  );
}

export default function ChatThread({
  contact,
  messages = [],
  loadingMessages = false, // the conversation's history is on its way
  hasOlder = false, // there are older messages than the loaded ones
  onLoadOlder,
  message = "",
  setMessage,
  onSend,
  onSchedule,
  onRetry,
  attachments = [],
  setAttachments,
  focusKey = 0,
  sending,
  error,
  starred,
  onToggleStar,
  isUnread = false,
  onToggleRead,
  onOpenContact,
  openContactLabel = "",
  onCall,
  onDelete,
  channel = "SMS",
  setChannel,
  chatChannels = [], // "live_chat" | "facebook" | "instagram" the contact can be answered on
  phoneNumbers = [],
  selectedNumber = "",
  setSelectedNumber,
  defaultNumber = "",
  conversationNumber = "", // the number this contact last talked with (src/lib/conversationNumber.js)
  smsOff = false, // this sub-account can't text yet (src/hooks/useTextingSetup.js)
  phoneOff = false, // ... and has no phone number at all (WhatsApp through Twilio needs one)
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
  onViewActivity, // (message) => show the message's contact Activity timeline; no "View in Activity" item without it
  compact = false, // phone layout (Conversations.jsx): a Back button, fewer header buttons, 40px tap targets
  onBack, // phone layout: back to the conversation list
}) {
  const { t } = useTranslation("conversations");
  const channelText = (id) => t(`thread.composer.channels.${String(id).toLowerCase()}`);
  const navigate = useNavigate();
  const messagesContainerRef = useRef(null);
  const shownRef = useRef({ contactId: null, newestId: null, oldestId: null, height: 0 });

  // New messages scroll to the end; older ones added above keep the reader where they are (at the end, while the
  // conversation is only being opened).
  const oldestId = messages[0]?.id ?? null;
  const newestId = messages[messages.length - 1]?.id ?? null;
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const was = shownRef.current;
    const isNewContact = was.contactId !== contact?.id;
    if (!isNewContact && was.newestId === newestId && was.oldestId !== oldestId) {
      const atEnd = was.height - el.scrollTop - el.clientHeight < 80;
      el.scrollTop = atEnd ? el.scrollHeight : el.scrollTop + (el.scrollHeight - was.height);
    } else if (isNewContact || was.newestId !== newestId || was.count !== messages.length) {
      el.scrollTo({ top: el.scrollHeight, behavior: isNewContact ? "auto" : "smooth" });
    }
    shownRef.current = { contactId: contact?.id, newestId, oldestId, height: el.scrollHeight, count: messages.length };
  }, [contact?.id, newestId, oldestId, messages.length]);
  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);
  // Internal comment @mentions (lib/noteMentions.js): where the caret is, and an "@" whose list was closed with Esc.
  const [caret, setCaret] = useState(0);
  const [mentionClosedAt, setMentionClosedAt] = useState(-1);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [showSnippetModal, setShowSnippetModal] = useState(false);
  const [showCreateSnippetModal, setShowCreateSnippetModal] = useState(false);
  const [snippetSearch, setSnippetSearch] = useState("");
  const [snippetFilter, setSnippetFilter] = useState("all"); // "all" | "text" | "email"
  const [isSeedingSnippets, setIsSeedingSnippets] = useState(false);
  const [internalSnippets, setInternalSnippets] = useState([]);
  const [showNoteFilter, setShowNoteFilter] = useState(true);
  const [threadChannelFilter, setThreadChannelFilter] = useState("all"); // "all" | "sms" | "email" | "whatsapp" | "notes" | "call" | "activities"
  const [threadActivityKind, setThreadActivityKind] = useState("all"); // with "activities": all | appointment | opportunity | payment | invoice | ai_log
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [emailCc, setEmailCc] = useState("");
  // Email: the chosen From ({ kind, email, provider?, name }) and the rich-text body (`message` keeps its plain text)
  const [emailFrom, setEmailFrom] = useState(null);
  const [emailHtml, setEmailHtml] = useState("");
  const subjectRef = useRef(null);
  const [emailBcc, setEmailBcc] = useState("");
  const [uploading, setUploading] = useState(0); // files still uploading
  const [isMinimized, setIsMinimized] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [infoId, setInfoId] = useState(null); // the message whose "Message Info" drawer is open
  const [menuBusy, setMenuBusy] = useState({ id: null, key: "" }); // a resend / link lookup in flight

  const mailboxHook = useConnectedMailboxes({ enabled: channel === "Email" });
  // No connected mailbox: email goes out as the workspace.
  const workspaceEmail = useWorkspaceEmail(accountId, { enabled: channel === "Email" && !mailboxHook.loading && mailboxHook.connections.length === 0 });
  // WhatsApp provider (Twilio or the WhatsApp Business Platform) decides the sender and the 24-hour window rule.
  const { status: waStatus, loading: waLoading } = useWhatsAppStatus(accountId);
  const waMeta = waStatus?.provider === "meta";
  // No phone number yet: texts (and WhatsApp through Twilio) can't go out, so the composer says what to do instead.
  const needsNumber = (channel === "SMS" && smsOff) || (channel === "WhatsApp" && phoneOff && !waMeta && !waLoading);
  const { user: signedIn } = useAuth() || {};
  const outlet = useOutletContext();
  const scoped = getScopedUser(signedIn, accountId);
  const canConnectNumber = Boolean(outlet?.subAccountAccess?.isAdmin || scoped?.isPlatformAdmin || scoped?.isSubAccountAdmin || isAgencyOwnerHere(scoped));
  // On Meta, free text outside the 24-hour window is refused (by the server too): only "Send template" works then.
  const waFreeTextBlocked = channel === "WhatsApp" && waMeta && !whatsappWindow(messages).open;

  useEffect(() => {
    if (channel === "Email" && mailboxHook.selectedProvider && !mailboxProvider) {
      onMailboxProviderChange?.(mailboxHook.selectedProvider);
    }
  }, [channel, mailboxHook.selectedProvider, mailboxProvider, onMailboxProviderChange]);

  // CC / BCC belong to one conversation: another contact never gets them by accident.
  const contactIdRef = useRef(null);
  const clearCopies = () => { setEmailCc(""); setEmailBcc(""); setShowCcBcc(false); };
  useEffect(() => { contactIdRef.current = contact?.id || null; clearCopies(); }, [contact?.id]);

  /** What an email carries besides its text and subject, or null (and the reason shown) when CC / BCC need fixing. */
  const emailOptions = () => {
    const cc = parseEmailList(emailCc);
    const bcc = parseEmailList(emailBcc);
    const bad = cc.bad[0] || bcc.bad[0];
    if (bad) { setShowCcBcc(true); toast.error(t("thread.composer.copy_invalid", { email: bad })); return null; }
    if (cc.emails.length > MAX_COPIES || bcc.emails.length > MAX_COPIES) { setShowCcBcc(true); toast.error(t("thread.composer.copy_limit", { max: MAX_COPIES })); return null; }
    return {
      ...(cc.emails.length ? { cc: cc.emails } : {}),
      ...(bcc.emails.length ? { bcc: bcc.emails } : {}),
      // the rich text (the server cleans it and keeps `message` as the plain-text alternative) and the chosen From
      ...(emailHtml ? { html: emailHtml } : {}),
      ...fromPayload(emailFrom),
    };
  };
  // Sent (or scheduled): the next email starts without the copies; a failed one keeps them for the retry.
  const copiesDone = (ok, sentTo) => { if (ok === true && contactIdRef.current === sentTo) clearCopies(); };

  const handleSend = async () => {
    if (needsNumber) return;
    if (channel === "Email") {
      const options = emailOptions();
      if (!options) return;
      const sentTo = contact?.id || null;
      copiesDone(await onSend(options), sentTo);
    } else if (channel === "Note") {
      onSend({ mentions: mentionedUids(message, staffList) });
    } else {
      onSend();
    }
  };

  // Context panel "Email" / "SMS" (and Retry) ask for the composer: open it and put the cursor in the message box.
  useEffect(() => {
    if (!focusKey) return;
    setIsMinimized(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [focusKey]);

  const activeChannel = CHANNELS.find((c) => c.id === channel) || CHANNELS[0];
  const isNoteChannel = channel === "Note";
  const mention = isNoteChannel ? mentionQuery(message, caret) : null;
  const mentionList = mention && mention.start !== mentionClosedAt ? mentionSuggestions(staffList, mention.query) : [];
  const pickMention = (member) => {
    const next = insertMention(message, mention.start, caret, member);
    setMessage(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) { el.focus(); try { el.setSelectionRange(next.caret, next.caret); } catch { /* jsdom */ } }
    });
  };
  const isChatChannel = isChatComposerChannel(channel);

  // Real-time synchronization of Snippets from Firestore
  useEffect(() => {
    if (!accountId) return;
    // Firestore, or the VPS (account records) for a sub-account on the VPS
    const unsub = storeWatch("Snippet", accountId, {},
      (docs) => {
        const list = [...docs];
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
      toast.error(t("thread.snippets.no_account"));
      return;
    }
    setIsSeedingSnippets(true);
    try {
      const now = new Date().toISOString();
      await Promise.all(
        STARTER_SNIPPETS.map((s) =>
          storeAdd("Snippet", accountId, {
            ...s,
            sub_account_id: accountId,
            created_date: now,
            updated_date: now,
          })
        )
      );
      toast.success(t("thread.snippets.starters_saved"));
    } catch (err) {
      console.error("Failed to seed snippets:", err);
      toast.error(t("thread.snippets.starters_failed"));
    } finally {
      setIsSeedingSnippets(false);
    }
  };

  const handleSaveNewSnippet = async (snippetData) => {
    if (!accountId) {
      toast.error(t("thread.snippets.no_account_short"));
      return;
    }
    const now = new Date().toISOString();
    await storeAdd("Snippet", accountId, {
      name: snippetData.name,
      body: snippetData.body,
      folder: snippetData.folder || "",
      type: snippetData.type || "text",
      attachments: snippetData.attachments || [],
      sub_account_id: accountId,
      created_date: now,
      updated_date: now,
    });
    toast.success(t("thread.snippets.created"));
  };

  const handleInsertTemplate = (templateText, snippetAttachments = []) => {
    const list = Array.isArray(snippetAttachments) ? snippetAttachments : [];
    // Files saved with the snippet are attached to the message; links added "through URL" go into the text.
    const files = list.filter((att) => att?.path && att?.url && String(att.path).startsWith(`accounts/${accountId}/conversations/`));
    const links = list.filter((att) => !att?.path && att?.url && !String(att.url).startsWith("data:")).map((att) => att.url);
    const text = [templateText || "", ...links].filter(Boolean).join("\n");
    if (!text && !files.length) return;
    if (text) {
      const populated = renderTemplate(text, {
        contact: contact || {},
        user: currentUser || auth.currentUser || {},
        subAccount: { id: accountId }
      });
      setMessage((prev) => (prev ? `${prev}\n${populated}` : populated));
    }
    if (files.length) {
      setAttachments((prev) => {
        const have = new Set(prev.map((x) => x.path));
        const added = files
          .filter((att) => !have.has(att.path))
          .map((att, i) => {
            const contentType = att.content_type || att.type || "application/octet-stream";
            return {
              tempId: `snippet_${Date.now()}_${i}`,
              path: att.path,
              url: att.url,
              name: att.name || String(att.path).split("/").pop(),
              size: Number(att.size) || 0,
              content_type: contentType,
              preview: contentType.startsWith("image/") ? att.url : null,
            };
          });
        return [...prev, ...added].slice(0, 10);
      });
    }
    setShowSnippetModal(false);
    toast.success(files.length ? t("thread.snippets.inserted_files", { count: files.length }) : t("thread.snippets.inserted"));
  };

  // Real attachments: each file is uploaded to accounts/{accountId}/conversations/{contactId}/ and sent with the
  // message - as MMS / WhatsApp media for texts, as a real attachment for email.
  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (!files.length || !accountId) return;
    const used = attachments.reduce((n, a) => n + (Number(a.size) || 0), 0);
    let budget = MAX_ATTACHMENT_BYTES - used;
    for (const file of files) {
      if (attachments.length >= 10) { toast.error(t("thread.attach.max_files", { max: 10 })); break; }
      if (file.size > budget) { toast.error(t("thread.attach.too_large", { name: file.name })); continue; }
      budget -= file.size;
      const localPreview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
      const tempId = `${Date.now()}_${file.name}`;
      setAttachments((prev) => [...prev, { tempId, name: file.name, size: file.size, content_type: file.type, preview: localPreview, uploading: true }]);
      setUploading((n) => n + 1);
      try {
        const uploaded = await uploadConversationAttachment(accountId, contact?.id, file);
        setAttachments((prev) => prev.map((a) => (a.tempId === tempId ? { ...uploaded, tempId, preview: localPreview } : a)));
      } catch (err) {
        console.error("Upload failed:", err);
        toast.error(t("thread.attach.upload_failed", { name: file.name }));
        setAttachments((prev) => prev.filter((a) => a.tempId !== tempId));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  // Files chosen from Media Storage are sent as they are (the server accepts this sub-account's library paths).
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const attachFromMedia = (picked) => {
    const list = Array.isArray(picked) ? picked : [picked];
    let used = attachments.reduce((n, a) => n + (Number(a.size) || 0), 0);
    let count = attachments.length;
    const add = [];
    for (const f of list) {
      if (!f?.storage_path) { toast.error(f?.name ? t("thread.attach.not_attachable", { name: f.name }) : t("thread.attach.not_attachable_unnamed")); continue; }
      if (attachments.some((a) => a.path === f.storage_path)) continue;
      if (count >= 10) { toast.error(t("thread.attach.max_files", { max: 10 })); break; }
      if (used + (Number(f.size) || 0) > MAX_ATTACHMENT_BYTES) { toast.error(t("thread.attach.too_large", { name: f.name })); continue; }
      used += Number(f.size) || 0;
      count += 1;
      const ct = f.content_type || "application/octet-stream";
      add.push({ tempId: `media_${f.id}_${Date.now()}`, path: f.storage_path, url: f.url, name: f.name, size: Number(f.size) || 0, content_type: ct, preview: ct.startsWith("image/") ? f.url : null });
    }
    if (add.length) setAttachments((prev) => [...prev, ...add]);
  };

  const removeAttachment = (tempId) => setAttachments((prev) => prev.filter((a) => a.tempId !== tempId));
  const clearAttachment = () => setAttachments([]);

  /* ── "⋮" message menu ─────────────────────────── */

  // The drawer follows the live message (a delivery update while it is open shows up in it).
  const infoMessage = useMemo(() => (infoId === null ? null : messages.find((m) => m.id === infoId) || null), [infoId, messages]);
  useEffect(() => { setInfoId(null); }, [contact?.id]);

  const resendStored = async (m) => {
    if (menuBusy.id) return;
    setMenuBusy({ id: m.id, key: "resend" });
    try {
      const res = await resendMessage({
        message: m, contact, accountId, thread: messages, chatChannels,
        fromNumber: selectedNumber || defaultNumber || phoneNumbers[0] || undefined,
        mailboxProvider: mailboxProvider || undefined,
        user: currentUser || auth.currentUser,
      });
      toast.success(res?.queued ? (res.notice || t("thread.send.promo_queued")) : t("thread.send.sent_again"));
    } catch (err) {
      const type = messageSource(m).type;
      toast.error(isChatType(type)
        ? channelSendErrorMessage(err, type)
        : friendlySendError(err, type === "email" ? "email" : type === "whatsapp" ? "whatsapp" : "sms").message);
    } finally {
      setMenuBusy({ id: null, key: "" });
    }
  };

  /**
   * What "Retry" / "Resend" does for a failed message, or null when nothing can send it again from here: a stand-in
   * the server never stored goes back to the page (composer / in-place resend, as before); a stored one is sent again
   * through the send callables when that is safe (messageInfoModel.resendPlan).
   */
  const retryActionFor = (m) => {
    const status = String(m?.status || "").toLowerCase();
    if (status !== "failed" && status !== "undelivered") return null;
    if (typeof m.id !== "string") return onRetry ? () => onRetry(m) : null;
    return resendPlan(m, { contact, chatChannels }) ? () => resendStored(m) : null;
  };

  /** "Reply": the composer switches to the message's channel (email: "Re:" subject) and takes the cursor. */
  const replyTo = (m, channelId) => {
    setChannel?.(channelId);
    if (channelId === "Email" && setEmailSubject && !String(emailSubject || "").trim()) setEmailSubject(replySubject(m.title));
    setIsMinimized(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const menuItemsFor = (m) => {
    if (m.status === "sending") return [];
    return messageMenuItems(m, {
      accountId,
      canReply: Boolean(setChannel && replyChannelFor(m, { contact, chatChannels })),
      canResend: Boolean(retryActionFor(m)),
      canViewActivity: Boolean(onViewActivity),
    });
  };

  const onMenuSelect = async (m, item) => {
    if (item.key === "info") setInfoId(m.id);
    else if (item.key === "copy") copyToClipboard(copyTextOf(m), t("thread.schedule.message"));
    else if (item.key === "reply") {
      const ch = replyChannelFor(m, { contact, chatChannels });
      if (ch) replyTo(m, ch);
    } else if (item.key === "resend") retryActionFor(m)?.();
    else if (item.key === "activity") onViewActivity?.(m);
    else if (item.key === "origin" && item.resolve) {
      // campaign_id is a marketing campaign or (bulk email) a bulk action: look it up, then open the right page.
      setMenuBusy({ id: m.id, key: "origin" });
      try {
        const src = messageSource(m);
        const { origin } = await loadMessageExtras(src, accountId);
        navigate(resolvedOriginLink(src, accountId, origin)?.href || item.href);
      } finally {
        setMenuBusy({ id: null, key: "" });
      }
    }
  };

  // Appointments, opportunities, payments, invoices and AI replies of the contact, inline (src/components/conversations/ThreadActivities.jsx).
  const threadActivities = useThreadActivities(accountId, contact?.id);
  // Filter messages: optionally hide internal notes or filter by channel
  const displayMessages = useMemo(() => {
    if (threadChannelFilter === "activities") return mergeThreadActivities([], threadActivities, threadActivityKind);
    const shown = messages.filter((m) => {
      if (!showNoteFilter && m.type === "note") return false;
      if (threadChannelFilter === "all") return true;
      if (threadChannelFilter === "notes") return m.type === "note";
      if (threadChannelFilter === "sms") return m.channel === "sms" || m.type === "sms";
      if (threadChannelFilter === "email") return m.channel === "email" || m.type === "email";
      if (threadChannelFilter === "whatsapp") return m.channel === "whatsapp" || m.type === "whatsapp";
      if (threadChannelFilter === "call") return m.type === "call" || Boolean(m.call_status);
      return true;
    });
    return threadChannelFilter === "all" ? mergeThreadActivities(shown, threadActivities) : shown;
  }, [messages, showNoteFilter, threadChannelFilter, threadActivities, threadActivityKind]);

  // Build session / day groups matching screenshot ("Session 03: Feb 14, 2025")
  const groupedMessages = useMemo(() => {
    const groups = [];
    let lastDay = null;
    let sessionCount = 1;
    for (const m of displayMessages) {
      const rawDate = messageTimeMs(m);
      const dayStr = rawDate ? new Date(rawDate).toDateString() : "";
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

  // The CRM's AI spell check in the reply box (underlines + its button beside the AI menu); the browser's when off.
  // Before the early return below (a hook); a box with nothing to send to (no phone / email) has no text to check.
  const spell = useAiSpellcheck({ accountId, targetRef: textareaRef, value: message || "", onChange: setMessage, disabled: !contact });

  if (!contact) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-canvas p-8 select-none">
        <EmptyState
          icon={MessageSquare}
          title={t("thread.empty.title")}
          body={t("thread.empty.body")}
        />
      </div>
    );
  }

  const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.name || contact.phone || t("inbox.unnamed_contact");
  const initials = name.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
  const headerSub = contactHeaderSubline(contact);
  const missingField = activeChannel.needs === "email" ? !contact.email
    : activeChannel.needs === "phone" ? !contact.phone
      : activeChannel.needs === "chat" ? !chatChannels.includes(COMPOSER_CHANNEL_TYPE[channel])
        : false;
  const missingHint = activeChannel.needs === "phone" ? t("thread.composer.missing_phone")
    : activeChannel.needs === "email" ? t("thread.composer.missing_email")
      : activeChannel.id === "Chat" ? t("thread.composer.missing_chat") : t("thread.composer.missing_channel", { channel: channelText(activeChannel.id) });
  // Composer channel buttons: SMS / WhatsApp / Email always, Chat / Facebook / Instagram when the contact can be
  // reached there (or is selected - e.g. after a Retry), Internal Note last.
  const reachableComposer = chatChannels.map(composerChannelFor);
  const channelButtons = [
    { key: "SMS", label: channelText("SMS"), icon: MessageCircle },
    { key: "WhatsApp", label: channelText("WhatsApp"), icon: MessageSquare },
    { key: "Email", label: channelText("Email"), icon: Mail },
    ...CHANNELS.filter((c) => c.needs === "chat" && (reachableComposer.includes(c.id) || channel === c.id))
      .map((c) => ({ key: c.id, label: channelText(c.id), icon: c.icon })),
    { key: "Note", label: channelText("Note"), icon: StickyNote },
  ];
  const composerIcon = "grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-surface-3 hover:text-ink";
  // Merge fields go in at the cursor (the server fills them in when the message is sent).
  const insertAtCursor = (text) => {
    const el = textareaRef.current;
    const cur = String(message || "");
    const start = el && typeof el.selectionStart === "number" ? el.selectionStart : cur.length;
    const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : cur.length;
    setMessage(`${cur.slice(0, start)}${text}${cur.slice(end)}`);
    if (el) requestAnimationFrame(() => { try { el.focus(); el.setSelectionRange(start + text.length, start + text.length); } catch { /* gone */ } });
  };
  const insertInSubject = (text) => {
    const el = subjectRef.current;
    const cur = String(emailSubject || "");
    const start = el && typeof el.selectionStart === "number" ? el.selectionStart : cur.length;
    const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : cur.length;
    setEmailSubject?.(`${cur.slice(0, start)}${text}${cur.slice(end)}`);
  };
  // What each field would say for this contact (empty values show nothing, never the raw tag).
  const mergePreview = { contact: contact || {}, user: currentUser || auth.currentUser || {}, location: { id: accountId } };

  return (
    <TooltipProvider delayDuration={150}>
      <div className="h-full w-full flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-canvas">
        {/* Thread header: who, how to reach them, actions */}
        <div className={cn("h-14 border-b border-line flex items-center justify-between flex-shrink-0", compact ? "conv-touch gap-1 px-1.5" : "gap-3 px-4")}>
          <div className={cn("flex min-w-0 flex-1 items-center", compact ? "gap-1.5" : "gap-3")}>
            {compact && onBack ? (
              <button type="button" onClick={onBack} aria-label={t("thread.header.back")} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">
                <ArrowLeft aria-hidden="true" className="h-5 w-5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={onOpenContact}
              aria-label={t("thread.header.open_contact_named", { name })}
              className="shrink-0 rounded-full transition-opacity hover:opacity-90"
            >
              <BubbleAvatar
                name={name}
                photoUrl={contact.photo_url || contact.avatar_url || contact.photoURL}
                isMe={false}
                size="w-8 h-8"
              />
            </button>

            {/* Who: the full name, and under it the company (and job title). No phone / email here - they are in the
                contact panel; two lines that each truncate never overlap, at any width (src/lib/contactHeaderModel.js). */}
            {compact ? (
              // Phone: one 40px tap target (opens the contact) holding both lines, so the second line never pushes
              // the first out of the 56px header.
              <div className="min-w-0 flex-1" data-contact-header="">
                <h2 className="min-w-0 text-[14px] font-semibold leading-5 text-ink">
                  <button type="button" onClick={onOpenContact} className="block w-full min-w-0 text-left" title={headerSub ? `${name} - ${headerSub}` : name}>
                    <span className="block truncate">{name}</span>
                    {headerSub && <span data-contact-company="" className="block truncate text-[12px] font-normal leading-4 text-ink-3">{headerSub}</span>}
                  </button>
                </h2>
              </div>
            ) : (
            <div className="min-w-0 flex-1" data-contact-header="">
              <h2 className="min-w-0 truncate text-[14px] font-semibold leading-5 text-ink">
                <button type="button" onClick={onOpenContact} className="block max-w-full truncate text-left hover:text-blue-300 transition-colors" title={name}>
                  {name}
                </button>
              </h2>
              {headerSub ? (
                <button
                  type="button"
                  onClick={onOpenBusinessTab}
                  data-contact-company=""
                  className="flex max-w-full items-center gap-1 text-left text-[12px] leading-4 text-ink-3 transition-colors hover:text-ink"
                  title={onOpenBusinessTab ? t("thread.header.business_hint", { business: headerSub }) : headerSub}
                >
                  <Building2 aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
                  <span className="truncate">{headerSub}</span>
                </button>
              ) : !compact && onOpenBusinessTab ? (
                <button
                  type="button"
                  onClick={onOpenBusinessTab}
                  className="inline-flex items-center gap-1 text-[12px] leading-4 text-ink-4 transition-colors hover:text-ink"
                  title={t("thread.header.add_business_hint")}
                >
                  <Plus aria-hidden="true" className="h-3 w-3" />
                  {t("thread.header.add_business")}
                </button>
              ) : null}
            </div>
            )}
          </div>

          {/* Header actions (phone: call, star, details and a "more" menu) */}
          {compact ? (
            <div className="flex shrink-0 items-center text-ink-3">
              <button type="button" onClick={onCall} aria-label={t("thread.header.call")} className="grid h-10 w-10 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink">
                <Phone aria-hidden="true" className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onToggleStar}
                aria-label={starred ? t("inbox.row.unstar") : t("inbox.row.star")}
                aria-pressed={Boolean(starred)}
                className="grid h-10 w-10 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink"
              >
                <Star aria-hidden="true" className={cn("h-4 w-4", starred && "fill-amber-400 text-amber-400")} />
              </button>
              {onToggleContextPanel && (
                <button type="button" onClick={onToggleContextPanel} aria-label={t("thread.header.show_details")} className="grid h-10 w-10 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink">
                  <PanelRightOpen aria-hidden="true" className="h-4 w-4" />
                </button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={t("thread.header.more_actions")} className="grid h-10 w-10 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink">
                    <MoreVertical aria-hidden="true" className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  {onToggleRead && (
                    <DropdownMenuItem className="min-h-10" data-read-toggle={isUnread ? "read" : "unread"} onSelect={onToggleRead}>
                      {isUnread ? <MailOpen aria-hidden="true" className="mr-2 h-4 w-4" /> : <Mail aria-hidden="true" className="mr-2 h-4 w-4" />}
                      {isUnread ? t("inbox.row.mark_read") : t("inbox.row.mark_unread")}
                    </DropdownMenuItem>
                  )}
                  {onOpenBusinessTab && (
                    <DropdownMenuItem className="min-h-10" onSelect={onOpenBusinessTab}>
                      <Building2 aria-hidden="true" className="mr-2 h-4 w-4" />
                      {(contact.company || contact.business_name || contact.company_name) ? t("thread.header.business_details") : t("thread.header.add_business")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem className="min-h-10" onSelect={onOpenContact}>
                    <ExternalLink aria-hidden="true" className="mr-2 h-4 w-4" />{openContactLabel || t("thread.header.open_contact")}
                  </DropdownMenuItem>
                  <DropdownMenuItem className="min-h-10 text-red-300 focus:text-red-200" onSelect={onDelete}>
                    <Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />{t("thread.header.delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
          <div className="flex shrink-0 items-center gap-0.5 text-ink-3">
            {/* Opening a conversation does not read it: while it is unread this is the main action here. */}
            {onToggleRead && isUnread && (
              <Button
                size="sm"
                onClick={onToggleRead}
                aria-label={t("inbox.row.mark_read")}
                aria-keyshortcuts="Shift+I"
                title={t("thread.header.mark_read_shortcut")}
                data-read-toggle="read"
                className="mr-1"
              >
                <MailOpen aria-hidden="true" />
                {t("inbox.row.mark_read")}
              </Button>
            )}

            <Button size="sm" variant="outline" onClick={onCall} className="mr-1">
              <Phone aria-hidden="true" />
              {t("thread.header.call")}
            </Button>

            {onToggleRead && !isUnread && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onToggleRead}
                    aria-label={t("inbox.row.mark_unread")}
                    aria-keyshortcuts="Shift+U"
                    data-read-toggle="unread"
                    className="grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <Mail aria-hidden="true" className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="text-xs">{t("thread.header.mark_unread_shortcut")}</TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={starred ? t("inbox.row.unstar") : t("inbox.row.star")}
                  aria-pressed={Boolean(starred)}
                  type="button"
                  onClick={onToggleStar}
                  className="grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink"
                >
                  <Star aria-hidden="true" className={cn("h-4 w-4", starred && "fill-amber-400 text-amber-400")} />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">{starred ? t("thread.header.unstar_tip") : t("thread.header.star_tip")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={openContactLabel || t("thread.header.open_contact")}
                  type="button"
                  onClick={onOpenContact}
                  className="grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink"
                >
                  <ExternalLink aria-hidden="true" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">{openContactLabel || t("thread.header.open_contact_tip")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  aria-label={t("thread.header.delete")}
                  type="button"
                  onClick={onDelete}
                  className="grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-red-500/10 hover:text-red-300"
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="text-xs">{t("thread.header.delete")}</TooltipContent>
            </Tooltip>

            {onToggleContextPanel && (
              <>
                <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={onToggleContextPanel}
                      aria-label={showContextPanel ? t("thread.header.hide_panel") : t("thread.header.show_panel")}
                      aria-pressed={Boolean(showContextPanel)}
                      className={cn(
                        "grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-surface-3 hover:text-ink",
                        showContextPanel && "bg-surface-3 text-ink"
                      )}
                    >
                      {showContextPanel ? <PanelRightClose aria-hidden="true" className="h-4 w-4" /> : <PanelRightOpen aria-hidden="true" className="h-4 w-4" />}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="text-xs">{showContextPanel ? t("thread.header.hide_details_tip") : t("thread.header.show_details_tip")}</TooltipContent>
                </Tooltip>
              </>
            )}
          </div>
          )}
        </div>

        {/* Message filter toolbar matching HighLevel */}
        <div className={cn("flex items-center justify-between border-b border-line bg-surface-1 py-1 text-[12px]", compact ? "px-3" : "px-4")}>
          <div className="flex items-center gap-1 overflow-x-auto py-0.5" role="group" aria-label={t("thread.filter.label")}>
            <span className="text-[11.5px] font-medium text-ink-4 mr-1">{t("thread.filter.prefix")}</span>
            {["all", "sms", "email", "whatsapp", "notes", "call", "activities"].map((id) => ({ id, label: t(`thread.filter.options.${id}`) })).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setThreadChannelFilter(f.id)}
                className={cn(
                  "px-2 py-0.5 rounded text-[11.5px] font-medium transition-colors",
                  threadChannelFilter === f.id
                    ? "bg-surface-3 text-ink font-semibold"
                    : "text-ink-3 hover:text-ink hover:bg-surface-2"
                )}
              >
                {f.label}
              </button>
            ))}
            {threadChannelFilter === "activities" && (
              <select
                aria-label={t("thread.activities.kind_label")}
                value={threadActivityKind}
                onChange={(e) => setThreadActivityKind(e.target.value)}
                className="ml-1 h-6 rounded border border-line-2 bg-surface-2 px-1 text-[11.5px] text-ink-2"
              >
                <option value="all">{t("thread.activities.kinds.all")}</option>
                {ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{t(`thread.activities.kinds.${k}`)}</option>)}
              </select>
            )}
          </div>

          {messages.some((m) => m.type === "note") && (
            <button
              type="button"
              onClick={() => setShowNoteFilter((p) => !p)}
              className="flex items-center gap-1 text-[11.5px] text-ink-3 hover:text-ink shrink-0 ml-2"
            >
              <StickyNote aria-hidden="true" className="h-3 w-3 text-amber-400" />
              <span>{showNoteFilter ? t("thread.filter.hide_notes") : t("thread.filter.show_notes")}</span>
            </button>
          )}
        </div>

        {/* Messages */}
        <div ref={messagesContainerRef} data-chat-messages="" className={cn("flex-1 min-h-0 overflow-y-auto space-y-4", compact ? "px-3 py-4" : "px-6 py-5")}>
          {hasOlder && messages.length > 0 && (
            <div className="text-center">
              <button
                type="button"
                data-load-older-messages=""
                onClick={onLoadOlder}
                disabled={loadingMessages}
                className="rounded-md px-3 py-1 text-[12.5px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-60"
              >
                {loadingMessages ? t("common:status.loading") : t("thread.load_older")}
              </button>
            </div>
          )}
          {displayMessages.length === 0 && loadingMessages ? (
            // A box of its own around the placeholder: the messages take its place at once, not faded in one after the other.
            <div className="h-full"><ThreadSkeleton label={t("thread.loading")} /></div>
          ) : displayMessages.length === 0 ? (
            <EmptyState
              className="h-full"
              icon={MessageCircle}
              title={t("thread.no_messages_title")}
              body={t("thread.no_messages_body", { name })}
            />
          ) : (
            groupedMessages.map((item) => {
              if (item.type === "day") {
                return (
                  <div key={item.key} className="flex items-center gap-3 py-1" role="separator" aria-label={item.label}>
                    <span aria-hidden="true" className="h-px flex-1 bg-line" />
                    <span className="text-[11.5px] font-medium text-ink-4">{item.label}</span>
                    <span aria-hidden="true" className="h-px flex-1 bg-line" />
                  </div>
                );
              }

              if (item.data?._activity) return <ThreadActivityRow key={item.key} activity={item.data._activity} />;
              const m = item.data;
              const isIncoming = m.direction === "inbound" || m.from === "contact" || m.isIncoming === true;
              const retry = retryActionFor(m);
              const menuItems = menuItemsFor(m);

              return (
                <ConversationBubble
                  key={item.key}
                  message={m}
                  contactName={name}
                  contactPhoto={contact?.photo_url || contact?.avatar_url || contact?.photoURL || ""}
                  currentUser={currentUser || auth.currentUser}
                  staffList={staffList}
                  isIncoming={isIncoming}
                  onRetry={retry ? () => retry() : undefined}
                  canRetry={Boolean(retry) && menuBusy.id !== m.id}
                  accountId={accountId}
                  menu={menuItems.length ? (
                    <MessageMenu
                      items={menuItems}
                      align={isIncoming ? "start" : "end"}
                      busyKey={menuBusy.id === m.id ? menuBusy.key : ""}
                      onSelect={(it) => onMenuSelect(m, it)}
                    />
                  ) : null}
                />
              );
            })
          )}
          <ScheduledMessages accountId={accountId} contactId={contact?.id} />
          <AiSuggestions accountId={accountId} contactId={contact?.id} />
        </div>

        {/* Composer */}
        <div data-chat-composer="" className={cn("flex-shrink-0 border-t border-line bg-canvas", compact ? "conv-touch px-2 pb-2 pt-2" : "px-4 pb-3 pt-3")}>
          {!isMinimized && <AiConversationTools accountId={accountId} contact={contact} messages={messages} channel={channel} message={message} setMessage={setMessage} onUsed={() => textareaRef.current?.focus()} />}
          {error && (
            <div role="alert" className="mb-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
              {error}
            </div>
          )}

          {/* Hidden File Input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            className="hidden"
            multiple
            accept="image/*,video/mp4,audio/*,.pdf,.doc,.docx,.txt,.csv,.xlsx,.vcf"
          />

          {/* Attachments waiting to be sent */}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2" data-composer-attachments>
              {attachments.map((a) => (
                <div key={a.tempId || a.path} className="flex max-w-[260px] items-center gap-2 rounded-lg border border-line bg-surface-1 p-1.5 pr-1">
                  {a.preview ? (
                    <img src={a.preview} alt="" className="h-8 w-8 rounded-md object-cover" />
                  ) : (
                    <div className="grid h-8 w-8 place-items-center rounded-md bg-surface-3">
                      <FileText aria-hidden="true" className="h-4 w-4 text-ink-3" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-medium text-ink">{a.name}</p>
                    <p className="text-[11.5px] text-ink-3 tabular-nums">{a.uploading ? t("thread.composer.uploading") : formatBytes(a.size)}</p>
                  </div>
                  <button aria-label={t("thread.composer.remove_file", { name: a.name })} type="button" onClick={() => removeAttachment(a.tempId)} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div
            className={cn(
              "flex flex-col overflow-hidden rounded-xl border bg-surface-1 transition-colors",
              isNoteChannel ? "border-amber-500/30 focus-within:border-amber-500/50" : "border-line-2 focus-within:border-primary/50"
            )}
          >
            {/* Channel switch + window controls */}
            <div className="flex items-center justify-between gap-2 border-b border-line px-2 py-1.5 select-none">
              <div role="radiogroup" aria-label={t("thread.composer.send_as")} className={cn("flex min-w-0 items-center gap-0.5", compact ? "flex-nowrap overflow-x-auto" : "flex-wrap")}>
                {channelButtons.map(({ key, label, icon: Icon }) => {
                  const active = key === "Note" ? isNoteChannel : !isNoteChannel && channel === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setChannel?.(key === "Note" && isNoteChannel ? "SMS" : key)}
                      className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium transition-colors",
                        active
                          ? key === "Note"
                            ? "bg-amber-500/10 text-amber-300"
                            : "bg-surface-4 text-ink"
                          : "text-ink-3 hover:bg-surface-3 hover:text-ink"
                      )}
                    >
                      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-0.5 text-ink-4">
                <button
                  aria-label={isMinimized ? t("thread.composer.expand_label") : t("thread.composer.minimize_label")}
                  type="button"
                  onClick={() => setIsMinimized((p) => !p)}
                  className="grid h-6 w-6 place-items-center rounded-md hover:bg-surface-3 hover:text-ink"
                  title={isMinimized ? t("thread.composer.expand") : t("thread.composer.minimize")}
                >
                  <Minus aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  aria-label={isExpanded && !isMinimized ? t("thread.composer.collapse_height") : t("thread.composer.maximize_height")}
                  type="button"
                  onClick={() => { if (isMinimized) { setIsMinimized(false); setIsExpanded(true); } else setIsExpanded((p) => !p); }}
                  className="grid h-6 w-6 place-items-center rounded-md hover:bg-surface-3 hover:text-ink"
                  title={isExpanded && !isMinimized ? t("thread.composer.collapse_height") : t("thread.composer.maximize_height")}
                >
                  <Expand aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* From / To */}
            {!isMinimized && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-line px-3 py-1.5 text-[12px]">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="text-ink-4">{t("thread.composer.from")}</span>
                  {isNoteChannel ? (
                    <span className="text-ink-2">{currentUser?.displayName || currentUser?.name || t("thread.composer.you")}</span>
                  ) : isChatChannel ? (
                    <span className="text-ink-2">{CHAT_FROM.has(channel) ? t(`thread.composer.chat_from.${channel.toLowerCase()}`) : null}</span>
                  ) : channel === "WhatsApp" && waMeta ? (
                    <span className="text-ink-2 tabular-nums">{waStatus?.connection?.display_phone_number || "WhatsApp Business" /* i18n-ignore: product name */} <span className="text-ink-4">{t("thread.composer.wa_platform")}</span></span>
                  ) : (channel === "SMS" || channel === "WhatsApp") && phoneNumbers && phoneNumbers.length > 0 ? (
                    <div className="relative inline-block">
                      <select
                        aria-label={t("thread.composer.from_number")}
                        value={selectedNumber || defaultNumber || phoneNumbers[0] || ""}
                        onChange={(e) => setSelectedNumber?.(e.target.value)}
                        className="cursor-pointer appearance-none rounded bg-transparent py-0.5 pr-5 text-[12px] text-ink-2 tabular-nums hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                      >
                        {phoneNumbers.map((num) => {
                          const note = senderNoteFor(num, { conversation: conversationNumber, defaultNumber });
                          return (
                            <option key={num} value={num}>
                              {num}{note ? ` (${note})` : ""}
                            </option>
                          );
                        })}
                      </select>
                      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-0 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-4" />
                    </div>
                  ) : channel === "Email" ? (
                    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                      {/* Gmail / Outlook, the sub-account's verified senders, or the default; plus the From name */}
                      <EmailFromPicker
                        accountId={accountId}
                        uid={currentUser?.uid || auth.currentUser?.uid || ""}
                        mailboxes={mailboxHook.connections}
                        defaultProvider={mailboxProvider || mailboxHook.selectedProvider || null}
                        value={emailFrom}
                        onChange={(c) => {
                          setEmailFrom(c);
                          if (c?.kind === "mailbox" && c.provider) {
                            mailboxHook.setSelectedProvider(c.provider);
                            onMailboxProviderChange?.(c.provider);
                          }
                        }}
                      />
                      {workspaceEmail?.problem && emailFrom?.kind !== "mailbox" && <span className="text-amber-300">{workspaceEmail.problem}</span>}
                    </span>
                  ) : (
                    <span className="text-ink-2 tabular-nums">{needsNumber ? t("thread.composer.no_number") : selectedNumber || defaultNumber || t("thread.composer.default_number")}</span>
                  )}
                  {channel === "SMS" && conversationNumber && phoneNumbers?.length > 0
                    && sameNumber(selectedNumber || defaultNumber || phoneNumbers[0], conversationNumber) && (
                    <span className="text-[11.5px] text-ink-4" title={t("thread.composer.last_used_hint")}>
                      {t("thread.composer.last_used")}
                    </span>
                  )}
                </div>

                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="text-ink-4">{t("thread.composer.to")}</span>
                  <span className={cn("truncate tabular-nums", missingField ? "text-amber-300" : "text-ink-2")}>
                    {isNoteChannel
                      ? t("thread.composer.team_only")
                      : isChatChannel
                        ? (missingField ? t("thread.composer.not_reachable", { channel: channelText(activeChannel.id) }) : chatRecipient(channel, contact, name))
                        : channel === "Email"
                          ? (contact?.email || t("thread.composer.no_email"))
                          : (contact?.phone || t("thread.composer.no_phone"))}
                  </span>
                </div>
              </div>
            )}

            {/* No phone number connected yet: one calm line and the way to fix it */}
            {!isMinimized && needsNumber && (
              <div role="status" data-needs-number="" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 text-[12.5px] text-ink-2">
                <Phone aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
                {canConnectNumber ? (
                  <>
                    <span>{channel === "WhatsApp" ? t("thread.composer.connect_whatsapp") : t("thread.composer.connect_texts")}</span>
                    <Button size="sm" variant="outline" className="h-7" onClick={() => navigate(`/account/${accountId}/settings-account?tab=phone`)}>
                      {t("thread.composer.connect_number")}
                    </Button>
                  </>
                ) : (
                  <span>{t("thread.composer.ask_admin_number")}</span>
                )}
              </div>
            )}

            {/* WhatsApp: 24-hour reply window + approved templates */}
            {!isMinimized && channel === "WhatsApp" && !needsNumber && (
              <WhatsAppComposerBar accountId={accountId} contact={contact} messages={messages} status={waStatus} />
            )}

            {/* Email subject and CC/BCC */}
            {!isMinimized && channel === "Email" && (
              <div className="border-b border-line px-3 py-1.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <input
                    ref={subjectRef}
                    aria-label={t("thread.composer.subject_label")}
                    value={emailSubject || ""}
                    onChange={(e) => setEmailSubject?.(e.target.value)}
                    placeholder={t("thread.schedule.subject")}
                    className="w-full bg-transparent text-[13px] font-medium text-ink placeholder:text-ink-4 focus-visible:outline-none"
                  />
                  <MergeFieldPicker accountId={accountId} onInsert={insertInSubject} label={t("thread.composer.subject_merge")} preview={mergePreview} side="bottom" align="end" />
                  <AiAssistMenu accountId={accountId} value={emailSubject || ""} onChange={(v) => setEmailSubject?.(v)} surface="conversations" channel="email" field="subject" subjectSource={message} resetKey={contact?.id || ""} />
                  <button
                    type="button"
                    onClick={() => setShowCcBcc((p) => !p)}
                    className="shrink-0 rounded border border-line-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                  >
                    {showCcBcc ? t("thread.composer.hide_cc_bcc") : t("thread.composer.cc_bcc")}
                  </button>
                </div>
                {showCcBcc && (
                  <div className="grid grid-cols-2 gap-2 border-t border-line/60 pt-1 text-[12px]">
                    <div className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-right font-medium text-ink-4">{t("thread.composer.cc")}</span>
                      <input
                        type="text"
                        inputMode="email"
                        autoComplete="off"
                        aria-label={t("thread.composer.cc")}
                        value={emailCc}
                        onChange={(e) => setEmailCc(e.target.value)}
                        placeholder={t("thread.composer.copy_placeholder")}
                        className="w-full rounded border border-line-2 bg-surface-2 px-2 py-0.5 text-ink placeholder:text-ink-4 focus:outline-none focus:ring-1 focus:ring-primary/40"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-8 shrink-0 text-right font-medium text-ink-4">{t("thread.composer.bcc")}</span>
                      <input
                        type="text"
                        inputMode="email"
                        autoComplete="off"
                        aria-label={t("thread.composer.bcc")}
                        value={emailBcc}
                        onChange={(e) => setEmailBcc(e.target.value)}
                        placeholder={t("thread.composer.copy_placeholder")}
                        className="w-full rounded border border-line-2 bg-surface-2 px-2 py-0.5 text-ink placeholder:text-ink-4 focus:outline-none focus:ring-1 focus:ring-primary/40"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Message */}
            {!isMinimized && (
              <div className="relative px-3 py-2.5">
                {mentionList.length > 0 && (
                  <div role="listbox" aria-label={t("thread.composer.mention")} data-mention-list="" className="absolute bottom-full left-3 z-20 mb-1 w-64 overflow-hidden rounded-lg border border-line-2 bg-surface-1 py-1 shadow-xl">
                    {mentionList.map((m, i) => (
                      <button
                        key={m.uid || m.id}
                        type="button"
                        role="option"
                        aria-selected={i === 0}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickMention(m)}
                        className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink hover:bg-surface-3", i === 0 && "bg-surface-2")}
                      >
                        <span className="truncate font-medium">{memberName(m)}</span>
                        {m.email && memberName(m) !== m.email && <span className="truncate text-ink-4">{m.email}</span>}
                      </button>
                    ))}
                  </div>
                )}
                {channel === "Email" ? (
                  <EmailRichEditor
                    value={message}
                    html={emailHtml}
                    onChange={({ html, text }) => { setEmailHtml(html); if (text !== message) setMessage(text); }}
                    accountId={accountId}
                    contactId={contact?.id}
                    disabled={missingField}
                    placeholder={missingField ? missingHint : t("thread.composer.placeholder", { name })}
                    minHeight={isExpanded ? 150 : 72}
                    preview={mergePreview}
                  />
                ) : (
                  <textarea
                    ref={textareaRef}
                    aria-label={isNoteChannel ? t("thread.composer.note_label") : t("thread.schedule.message")}
                    value={message}
                    onChange={(e) => { setMessage(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
                    onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? message.length)}
                    onKeyDown={(e) => {
                      if (mentionList.length && (e.key === "Enter" || e.key === "Tab")) {
                        e.preventDefault();
                        pickMention(mentionList[0]);
                        return;
                      }
                      if (mentionList.length && e.key === "Escape") {
                        e.preventDefault();
                        setMentionClosedAt(mention.start);
                        return;
                      }
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        if (!uploading) handleSend();
                      }
                    }}
                    rows={isExpanded ? 7 : 3}
                    disabled={missingField}
                    placeholder={
                      missingField
                        ? missingHint
                        : isNoteChannel
                          ? t("thread.composer.note_placeholder")
                          : t("thread.composer.placeholder", { name })
                    }
                    className="w-full resize-none bg-transparent p-0 text-[13.5px] leading-relaxed text-ink placeholder:text-ink-4 focus-visible:outline-none disabled:cursor-not-allowed"
                    style={{ minHeight: isExpanded ? "150px" : "64px" }}
                  />
                )}
                {spell.layer}
                {/* India DLT (sub-accounts that send SMS through MSG91): which approved template this text matches */}
                {channel === "SMS" && !missingField && <DltAssist accountId={accountId} text={message} onUseTemplate={setMessage} className="mt-1.5" />}
              </div>
            )}

            {/* Tools + send */}
            <div className={cn("flex justify-between gap-2 px-2 pb-2", compact ? "items-end" : "items-center")}>
              <div className={cn("flex items-center gap-0.5 text-ink-3", compact && "min-w-0 flex-wrap")}>
                <Popover>
                  <PopoverTrigger asChild>
                    <button aria-label={t("thread.composer.emoji")} type="button" className={composerIcon} title={t("thread.composer.emoji")}>
                      <Smile aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56 p-2" align="start">
                    <div className="grid grid-cols-4 gap-1 text-center text-lg">
                      {["😊", "👍", "👋", "🙏", "🎉", "🔥", "❤️", "✅", "💬", "📞", "📅", "🚀", "💡", "🤝", "👏", "⭐"].map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          aria-label={t("thread.composer.insert_named", { name: emoji })}
                          onClick={() => setMessage((prev) => (prev ? `${prev} ${emoji}` : emoji))}
                          className="rounded-lg p-1.5 transition-colors hover:bg-surface-3"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      aria-label={t("thread.composer.attach")}
                      type="button"
                      disabled={isNoteChannel}
                      className={cn(composerIcon, "disabled:opacity-40")}
                      title={t("thread.composer.attach")}
                    >
                      <Paperclip aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>{t("thread.composer.upload_computer")}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setMediaPickerOpen(true)} disabled={!accountId}>{t("thread.composer.from_media", { defaultValue: "Choose from Media Storage" })}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                {mediaPickerOpen ? (
                  <MediaPicker open={mediaPickerOpen} onOpenChange={setMediaPickerOpen} accountId={accountId} accept="any" multiple onSelect={attachFromMedia} />
                ) : null}

                <AiAssistMenu
                  accountId={accountId}
                  value={message}
                  onChange={setMessage}
                  surface="conversations"
                  channel={channel}
                  side="top"
                  align="start"
                  resetKey={`${contact?.id || ""}|${channel}`}
                />
                {spell.control}
                <button aria-label={t("thread.composer.snippet")} type="button" onClick={handleOpenSnippetModal} className={composerIcon} title={t("thread.composer.snippet")}>
                  <FileText aria-hidden="true" className="h-4 w-4" />
                </button>

                <QuickLinks accountId={accountId} triggerClassName={composerIcon} onInsert={(text) => setMessage((p) => (p ? `${p}\n${text}` : text))} />

                {/* GHL "Custom values": every merge field, searchable; the token goes in at the cursor and the server
                    fills it in when the message is sent ({{contact.first_name|there}} for a fallback). */}
                <MergeFieldPicker
                  accountId={accountId}
                  onInsert={insertAtCursor}
                  label={t("thread.composer.merge_field")}
                  triggerClassName={composerIcon}
                  preview={mergePreview}
                  side="top"
                  align="start"
                />

                <button
                  aria-label={t("thread.composer.payment_link")}
                  type="button"
                  onClick={() => setPaymentOpen(true)}
                  className={composerIcon}
                  title={t("thread.composer.payment_link")}
                >
                  <DollarSign aria-hidden="true" className="h-4 w-4" />
                </button>

                <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />

                <button
                  aria-label={t("thread.composer.clear")}
                  type="button"
                  onClick={() => {
                    if (!message && !attachments.length) return;
                    setMessage("");
                    clearAttachment();
                  }}
                  className={cn(composerIcon, "hover:bg-red-500/10 hover:text-red-300")}
                  title={t("thread.composer.clear")}
                >
                  <Delete aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>

              <div className="flex items-center gap-3">
                {isChatChannel ? (
                  <span className={cn("hidden text-[11.5px] tabular-nums select-none sm:inline", smsCharInfo.len > MAX_CHANNEL_TEXT ? "text-red-300" : "text-ink-4")}>
                    {smsCharInfo.len} / {formatNumber(MAX_CHANNEL_TEXT)}
                  </span>
                ) : smsCharInfo && !isNoteChannel && channel !== "Email" && (
                  <span className="hidden text-[11.5px] text-ink-4 tabular-nums select-none sm:inline">
                    {t("thread.composer.chars", { chars: smsCharInfo.len, segments: t("thread.composer.segments", { count: smsCharInfo.segments }) })}
                  </span>
                )}
                <div className={cn("inline-flex shrink-0 overflow-hidden rounded-lg bg-primary text-white", compact ? "h-10" : "h-8")}>
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={missingField || needsNumber || sending || uploading > 0 || waFreeTextBlocked || (!message.trim() && !(attachments.length && !isNoteChannel))}
                    title={waFreeTextBlocked ? t("thread.composer.wa_window_closed") : undefined}
                    className="flex items-center gap-1.5 px-3 text-[13px] font-medium transition-colors hover:bg-[#3b76f6] disabled:opacity-50"
                  >
                    {sending ? (
                      <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                    {sending ? t("common:status.sending") : uploading > 0 ? t("thread.composer.uploading") : isNoteChannel ? t("thread.composer.add_note") : t("thread.composer.send")}
                  </button>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        aria-label={t("thread.composer.more_send")}
                        type="button"
                        disabled={missingField || needsNumber || sending || uploading > 0 || isNoteChannel}
                        className="grid w-7 min-w-0 place-items-center border-l border-white/20 transition-colors hover:bg-[#3b76f6] disabled:opacity-50"
                      >
                        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className={isChatChannel ? "w-64" : "w-40"}>
                      <DropdownMenuItem onClick={handleSend} disabled={waFreeTextBlocked}>{t("thread.composer.send_now")}</DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!onSchedule || isChatChannel}
                        onClick={() => {
                          if (!message.trim()) {
                            toast.error(t("thread.composer.write_first"));
                            return;
                          }
                          if (channel === "Email" && !String(emailSubject || "").trim()) {
                            toast.error(t("thread.send.errors.no_subject"));
                            return;
                          }
                          setScheduleOpen(true);
                        }}
                      >
                        {isChatChannel ? t("thread.composer.schedule_limited") : t("thread.composer.schedule")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* MODAL: Insert Real Snippet Template */}
        {showSnippetModal && (
          <div
            className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4"
            onClick={() => setShowSnippetModal(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="insert-snippet-title"
              className="bg-surface-1 border border-line-2 rounded-xl w-full max-w-lg shadow-2xl flex flex-col max-h-[85vh] overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="px-5 py-4 border-b border-line flex items-center justify-between gap-3 shrink-0">
                <div>
                  <h3 id="insert-snippet-title" className="text-[15px] font-semibold text-ink">
                    {t("thread.snippets.insert_title")}
                    <span className="ml-1.5 font-normal text-ink-4 tabular-nums">{filteredSnippets.length}</span>
                  </h3>
                  <p className="text-[12.5px] text-ink-3">
                    {t("thread.snippets.insert_description")}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateSnippetModal(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 px-2.5 text-[13px] font-medium text-ink hover:bg-surface-3 transition-colors"
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>{t("thread.snippets.create")}</span>
                  </button>
                  <button aria-label={t("common:actions.close")}
                    type="button"
                    onClick={() => setShowSnippetModal(false)}
                    className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 hover:text-ink hover:bg-surface-3 transition-colors"
                  >
                    <X aria-hidden="true" className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Filter Tabs & Search Bar */}
              <div className="p-3 border-b border-line space-y-2 shrink-0">
                <div role="radiogroup" aria-label={t("thread.snippets.type_label")} className="flex h-8 items-center gap-0.5 rounded-lg border border-line bg-surface-1 p-0.5">
                  {["all", "text", "email"].map((id) => ({ id, label: t(`thread.snippets.types.${id}`) })).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="radio"
                      aria-checked={snippetFilter === tab.id}
                      onClick={() => setSnippetFilter(tab.id)}
                      className={cn(
                        "flex-1 h-full rounded-md text-[12.5px] font-medium transition-colors text-center",
                        snippetFilter === tab.id
                          ? "bg-surface-4 text-ink"
                          : "text-ink-3 hover:text-ink"
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search aria-hidden="true" className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={snippetSearch}
                    onChange={(e) => setSnippetSearch(e.target.value)}
                    placeholder={t("thread.snippets.search_placeholder")}
                    aria-label={t("thread.snippets.search_label")}
                    className="h-8 w-full bg-surface-2 border border-line-2 rounded-lg pl-8 pr-8 text-[13px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 transition-colors"
                  />
                  {snippetSearch && (
                    <button aria-label={t("inbox.list.clear_search")}
                      type="button"
                      onClick={() => setSnippetSearch("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X aria-hidden="true" className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Snippet List / Empty State */}
              <div className="p-4 overflow-y-auto space-y-2.5 flex-1 min-h-[220px]">
                {allRealSnippets.length === 0 ? (
                  /* Zero snippets in account: Provide friendly starter seed option */
                  <div className="text-center py-8 px-4 flex flex-col items-center justify-center space-y-3">
                    <div className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
                      <FileText aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
                    </div>
                    <div className="space-y-1 max-w-sm">
                      <h4 className="text-[14px] font-semibold text-ink">{t("thread.snippets.empty_title")}</h4>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {t("thread.snippets.empty_body")}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={handleSeedStarterSnippets}
                        disabled={isSeedingSnippets}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-white hover:bg-[#3b76f6] transition-colors disabled:opacity-50"
                      >
                        {isSeedingSnippets ? (
                          <>
                            <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
                            <span>{t("thread.snippets.adding_starters")}</span>
                          </>
                        ) : (
                          <>
                            <Sparkles aria-hidden="true" className="w-3.5 h-3.5" />
                            <span>{t("thread.snippets.add_starters")}</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCreateSnippetModal(true)}
                        className="inline-flex h-8 items-center rounded-lg border border-line-2 px-3 text-[13px] font-medium text-ink hover:bg-surface-3 transition-colors"
                      >
                        {t("thread.snippets.create")}
                      </button>
                    </div>
                  </div>
                ) : filteredSnippets.length === 0 ? (
                  /* Snippets exist but filter/search yielded 0 */
                  <div className="text-center py-10 px-4 space-y-2">
                    <p className="text-[14px] font-semibold text-ink">{t("thread.snippets.no_match_title")}</p>
                    <p className="text-[13px] text-ink-3">{t("thread.snippets.no_match_body")}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSnippetSearch("");
                        setSnippetFilter("all");
                      }}
                      className="mt-2 inline-flex h-8 items-center rounded-lg border border-line-2 px-3 text-[13px] font-medium text-ink hover:bg-surface-3 transition-colors"
                    >
                      {t("thread.snippets.reset")}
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
                      <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                        key={tmpl.id || tmpl.name}
                        onClick={() => handleInsertTemplate(rawBody, tmpl.attachments)}
                        className="p-3 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 hover:border-line-2 transition-colors cursor-pointer space-y-2 group"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] font-medium text-ink">
                              {tmpl.name}
                            </span>
                            {tmpl.folder && (
                              <span className="text-[11.5px] text-ink-4">
                                {tmpl.folder}
                              </span>
                            )}
                          </div>
                          <span className="text-[11.5px] text-ink-3">
                            {tmpl.type === "email" ? t("thread.snippets.types.email") : t("thread.snippets.types.text")}
                          </span>
                        </div>

                        {/* Rendered Preview */}
                        <div className="text-[12.5px] text-ink-3 line-clamp-3 leading-relaxed">
                          {previewText || rawBody}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3 border-t border-line flex items-center justify-between shrink-0">
                <p className="text-[12px] text-ink-4">
                  {t("thread.snippets.footer")}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSnippetModal(false)}
                    className="inline-flex h-8 items-center rounded-lg border border-line-2 px-3 text-[13px] font-medium text-ink hover:bg-surface-3 transition-colors"
                  >
                    {t("common:actions.close")}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <ScheduleDialog
          open={scheduleOpen}
          onOpenChange={setScheduleOpen}
          description={t(`thread.schedule.dialog_${channel === "Email" ? "email" : channel === "WhatsApp" ? "whatsapp" : "sms"}`, { name })}
          onSubmit={async ({ sendAtIso }) => {
            const options = channel === "Email" ? emailOptions() : {};
            if (!options) return false;
            const sentTo = contact?.id || null;
            const ok = await onSchedule?.(sendAtIso, options);
            copiesDone(ok, sentTo);
            return ok;
          }}
        />

        <PaymentLinkPicker
          open={paymentOpen}
          onOpenChange={setPaymentOpen}
          accountId={accountId}
          contact={contact}
          onInsert={(text) => setMessage((p) => (p ? `${p}\n${text}` : text))}
        />

        <MessageInfoSheet message={infoMessage} contactName={name} accountId={accountId} onClose={() => setInfoId(null)} />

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