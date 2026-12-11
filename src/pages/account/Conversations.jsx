import React, { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import {
  MessageSquare,
  Zap,
  FileText,
  Link2,
  BarChart3,
  Settings,
  Users,
  X,
  Plus,
  Building2,
  PhoneCall
} from "lucide-react";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import useTextingSetup from "@/hooks/useTextingSetup";
import useConversationSender from "@/hooks/useConversationSender";
import { toast } from "sonner";
import {
  TooltipProvider,
} from "@/components/ui/tooltip";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PageTabs } from "@/components/app/kit";
import InboxList from "@/components/conversations/InboxList";
import { loadManualSeen, loadManualUnread, loadReadReceipts, manualSeenKey, manualUnreadKey, readReceiptsKey, saveManualSeen, saveManualUnread, saveReadReceipts, writeActivityPatches } from "@/lib/conversationReadStore";
import ConversationFiltersDrawer from "@/components/conversations/ConversationFiltersDrawer";
import useFilteredConversations from "@/components/conversations/useFilteredConversations";
import useAccountTags from "@/hooks/useAccountTags";
import { initialInboxTab, loadInboxTab, parseInboxTab, saveInboxTab } from "@/lib/conversationInboxTab";
import { contactFilterChips, countContactFilters, emptyContactFilters, hasContactFilters, matchesContactFilters } from "@/lib/conversationContactFilters";
import ChatThread from "@/components/conversations/ChatThread";
import ConversationRail from "@/components/conversations/ConversationRail";
import ConversationContextPanel from "@/components/conversations/ConversationContextPanel";
import RightRail from "@/components/contactWorkspace/RightRail";
import useRailView, { useNarrowLayout } from "@/components/contactWorkspace/useRailView";
import NewConversationModal from "@/components/conversations/NewConversationModal";
import BulkWorkflowModal from "@/components/conversations/BulkWorkflowModal";
import SimilarMessagesModal from "@/components/conversations/SimilarMessagesModal";
import BulkSmsModal from "@/components/contacts/BulkSmsModal";
import BulkEmailModal from "@/components/contacts/BulkEmailModal";
import { selectionToContacts, planMarkUnread, groupSimilarMessages } from "@/lib/conversationBulkModel";
import { activityIsInbound, messageRole, conversationReadState, buildMarkReadWrites, countUnreadConversations, receiptAfterReading, manualFlagSeen, readShortcut, withKeys, withoutKeys, nextUnreadRow } from "@/lib/conversationReadModel";
import { formatCallDuration } from "@/lib/callUtils";
import { activityRecordingSid, stripRecordingUrls } from "@/lib/recordingPlayback";
import { pickMessageMeta } from "@/lib/messageInfoModel";
import ManualActionsView from "@/components/conversations/ManualActionsView";
import SnippetsView from "@/components/conversations/SnippetsView";
import TriggerLinksView from "@/components/conversations/TriggerLinksView";
import ConversationsAnalyticsView from "@/components/conversations/ConversationsAnalyticsView";
import ConversationSettingsView from "@/components/conversations/ConversationSettingsView";
import ConversationsBusinessView from "@/components/conversations/ConversationsBusinessView";
import TeamChatView from "@/components/conversations/chat/TeamChatView";
import GroupMessagesView from "@/components/conversations/chat/GroupMessagesView";
import useGroupSms from "@/components/conversations/chat/useGroupSms";
import useTeamChats from "@/components/conversations/chat/useTeamChats";
import { exportContactsToCsv, downloadCsvFile } from "@/utils/csvHelper";
import { requestDialer } from "@/lib/dialerStore";
import { sendConversationEmail, sendConversationSms, scheduleConversationMessage, sendChannelMessage } from "@/lib/conversationMessaging";
import { friendlySendError } from "@/lib/errorMessage";
import {
  COMPOSER_CHANNEL_TYPE, CHANNEL_LABELS, MAX_CHANNEL_TEXT, MAX_CHANNEL_ATTACHMENTS,
  isChatComposerChannel, reachableChatChannels, defaultComposerChannel, channelContactId, isChannelDnd,
  channelSendErrorMessage, threadMatchesChannelFilter, mergeChannelFields,
} from "@/lib/conversationChannels";
import { useConversationStates, useConversationPrefs, saveConversationPrefs, writeConversationRead, writeConversationUnread, writeConversationStar } from "@/lib/useConversationState";
import { effectiveReceipt, starredIds } from "@/lib/conversationStateModel";
import { renderTemplate } from "@/lib/templateRender";
import { dialCodes, getContactsByIds } from "@/lib/contactsData";
import { updateContact } from "@/lib/contactsWrite";
import { messagesFrom, threadTarget } from "@/lib/inboxWindow";
import { phoneLookupVariants } from "@/components/pipeline/modal/opportunityForm";
import useInboxMessages, { useThreadMessages } from "@/components/conversations/useInboxMessages";
import { followBulkAction, startConversationDeleteJob } from "@/lib/bulkActions";
import useInboxContacts from "@/components/conversations/useInboxContacts";
import useContactSearch from "@/components/conversations/useContactSearch";
import BulkTagModal from "@/components/contacts/BulkTagModal";
import { auth } from "@/lib/firebase";
import { addNote as pgAddNote } from "@/lib/conversationsApi";
import { confirmAction } from "@/components/app/confirm";
import { storeWatch } from "@/lib/accountStore";
import { listAssignees } from "@/lib/crmApi";
import { assigneeLabel, isAssignedTo } from "@/lib/assignees";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { useInboxSummaries, useInboxViews, InboxViewsMenu, FOLLOWED_VIEW_FILTERS } from "@/components/conversations/InboxSla";
import { slaCompare, SLA_SORTS } from "@/lib/inboxSla";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/* ── Activity → Message mapper ─────────────────── */

function activityToMessage(a) {
  const isIncoming = activityIsInbound(a);
  // Call / voicemail descriptions may hold a Twilio recording link (older voicemails): never show it.
  let text = a.type === "call" || a.type === "voicemail" ? stripRecordingUrls(a.description) : a.description;
  if (a.type === "call") {
    const rawDur = a.duration_seconds ?? a.duration;
    if ((!text || text.includes("0m 0s") || text.includes("00 Min 00 Sec")) && rawDur != null && rawDur > 0) {
      text = tr("conversations:thread.call.duration_status", { duration: formatCallDuration(rawDur), status: a.status || "completed" });
    } else if (!text && rawDur != null) {
      text = tr("conversations:thread.call.duration_status", { duration: formatCallDuration(rawDur), status: a.status || "completed" });
    } else if (!text) {
      text = tr("conversations:thread.call.voice_call", { status: a.status || "completed" });
    }
  }

  // Extract disposition & notes from description for call activities
  let disposition = a.type === "call" && typeof a.disposition === "string" ? a.disposition : "";
  let callNotes = a.type === "call" && typeof a.notes === "string" ? a.notes : "";
  if (a.type === "call" && a.description && !disposition && !callNotes) {
    const dispMatch = a.description.match(/Disposition:\s*([^.]+)/i);
    if (dispMatch) disposition = dispMatch[1].trim();
    const notesMatch = a.description.match(/Notes:\s*(.+)/i);
    if (notesMatch) callNotes = notesMatch[1].trim();
  }

  // Recording SID only (from the SID fields or an old description). Audio is fetched by SID through the
  // authenticated proxy; stored URLs are never passed on.
  const recordingSid = activityRecordingSid(a);
  const callSid = a.call_sid || a.provider_sid || (typeof a.id === "string" && a.id.startsWith("call_") ? a.id.replace("call_", "") : null);

  return {
    id: a.id,
    contact_id: a.contact_id || null,
    text,
    content: text,
    title: a.title,
    type: a.type,
    direction: a.direction || (isIncoming ? "inbound" : "outbound"),
    isIncoming,
    from: a.type === "note" ? "team" : isIncoming ? "contact" : "me",
    read: Boolean(a.read === true || a.status === "read"),
    manual_unread_at: Number(a.manual_unread_at) || 0,
    automated: a.automated === true,
    mentions: Array.isArray(a.mentions) ? a.mentions : [], // internal comment @mentions (lib/noteMentions.js)
    contact_name: a.contact_name || "",
    contact_email: a.contact_email || a.to_email || a.email || "",
    owner_email: a.owner_email || "",
    owner_name: a.owner_name || "",
    sender_id: a.sender_id || a.user_id || a.created_by || "",
    sender_name: a.sender_name || a.owner_name || "",
    sender_email: a.sender_email || a.owner_email || "",
    sender_photo: a.sender_photo || a.owner_photo || a.photo_url || "",
    from_number: a.from_number || "",
    to_number: a.to_number || "",
    duration_seconds: a.duration_seconds ?? a.duration ?? null,
    disposition: disposition,
    call_notes: callNotes,
    provider_sid: a.provider_sid || callSid || "",
    call_sid: callSid,
    has_recording: Boolean(a.has_recording || recordingSid),
    recording_sid: recordingSid,
    last_recording_sid: recordingSid,
    sub_account_id: a.sub_account_id || null,
    time: new Date(a.created_date || a.timestamp || Date.now()).toLocaleString(),
    rawDate: a.created_date || a.timestamp,
    status: a.status || "delivered",
    queued_until: a.queued_until || null, // promotional SMS through MSG91 waiting for 10:00 IST
    error_message: a.error_message || "", // why WhatsApp (Meta) didn't deliver it, in plain words
    // Why a message failed (server: plain words; Twilio status callbacks: error_code), shown under the bubble.
    error: typeof a.error === "string" ? a.error : "",
    error_code: a.error_code || a.delivery_error_code || "",
    timestamp: new Date(a.created_date || a.timestamp || Date.now()).getTime(),
    visibility: a.visibility || "public",
    attachments: Array.isArray(a.attachments) ? a.attachments : [],
    from_email: a.from_email || "",
    sender_verified: a.sender_verified, // false: a received email whose sender could not be verified
    auto_reply: a.auto_reply || "", // a received email written by a machine (out of office, delivery failure)
    scheduled_message_id: a.scheduled_message_id || null,
    channel_thread_id: a.channel_thread_id || null, // website chat session / Facebook / Instagram thread
    meta: pickMessageMeta(a), // the stored fields as they are, for the "⋮" menu's Message Info (read-only)
  };
}

/* ── Normalization helpers ─────────────────────── */

function isPhoneNumber(str) {
  if (!str || typeof str !== "string") return false;
  const cleaned = str.trim().replace(/^whatsapp:/i, "");
  const digitCount = (cleaned.match(/\d/g) || []).length;
  if (digitCount < 7 || digitCount > 16) return false;
  return /^[\d\s+\-().ext]+$/i.test(cleaned);
}

function normalizePhoneKey(phone) {
  if (!phone || typeof phone !== "string") return "";
  const cleaned = phone.trim().toLowerCase().replace(/^whatsapp:/, "");
  const digits = cleaned.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function normalizeEmailKey(email) {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

function isPhoneOnlyName(name, phone) {
  if (!name) return false;
  if (isPhoneNumber(name)) return true;
  if (phone && normalizePhoneKey(name) === normalizePhoneKey(phone)) return true;
  return false;
}

function sanitizeContact(c) {
  if (!c) return c;
  let phone = c.phone || "";
  let firstName = c.first_name || "";
  let lastName = c.last_name || "";
  let email = c.email || "";
  let name = c.name || "";

  if (!phone) {
    if (isPhoneNumber(firstName)) phone = firstName.trim();
    else if (isPhoneNumber(lastName)) phone = lastName.trim();
    else if (isPhoneNumber(name)) phone = name.trim();
  }

  // If firstName contains both phone number / words and lastName is empty
  if (!lastName && firstName && firstName.includes(" ")) {
    const parts = firstName.trim().split(/\s+/);
    if (parts.length > 1) {
      firstName = parts[0];
      lastName = parts.slice(1).join(" ");
      if (!phone && isPhoneNumber(firstName)) {
        phone = firstName;
      }
    }
  }

  // If firstName was set to the phone number and we have a human name in c.name
  if (isPhoneNumber(firstName) && name && !isPhoneNumber(name)) {
    const parts = name.trim().split(/\s+/);
    firstName = parts[0] || firstName;
    if (parts.length > 1 && !lastName) {
      lastName = parts.slice(1).join(" ");
    }
  }

  return {
    ...c,
    phone,
    first_name: firstName,
    last_name: lastName,
    email,
    name: name || `${firstName} ${lastName}`.trim(),
  };
}

/* ── Horizontal nav items ──────────────────────── */

// `key` is the view id the page compares and remembers; the tab label is inbox.views.<id>.
const horizontalNavItems = [
  { key: "Conversations", id: "inbox", icon: MessageSquare },
  { key: "Team Chat", id: "team_chat", icon: Users },
  { key: "Group Messages", id: "group_messages", icon: Users },
  { key: "Business", id: "business", icon: Building2 },
  { key: "Manual Actions", id: "manual_actions", icon: Zap },
  { key: "Power Dialer", id: "power_dialer", icon: PhoneCall }, // a page of its own
  { key: "Snippets", id: "snippets", icon: FileText },
  { key: "Trigger Links", id: "trigger_links", icon: Link2 },
  { key: "Analytics", id: "analytics", icon: BarChart3 },
  { key: "Settings", id: "settings", icon: Settings },
];

/* ── STARRED: shared state lives in Firestore (ConversationState.starred_by, see useConversationState). This
   localStorage copy is only a mirror for pages that still read it (ContactDetail) and the one-time migration source. */

function loadStarred(accountId) {
  try {
    const raw = localStorage.getItem(`nirantar_starred_${accountId}`);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveStarred(accountId, starred) {
  try {
    localStorage.setItem(`nirantar_starred_${accountId}`, JSON.stringify(starred));
  } catch (err) {
    console.warn("Conversations: failed to save starred to localStorage:", err);
  }
}

/* Read receipts, manual unread / seen and the shared read flags: src/lib/conversationReadStore.js (the contact
   page's conversation panel uses the same). */

/* ── CONTEXT PANEL persistence ─────────────────── */

function loadContextPanelVisible() {
  try {
    const raw = localStorage.getItem("nirantar_context_panel");
    return raw !== "false";
  } catch { return true; }
}

/** The conversations "Group by Question" looks at: the newest ones (grouping compares every one with every group). */
const GROUP_ROWS = 600;

/** The phone number / email a conversation that is not a saved contact (yet) is known by. */
const phoneKeyOf = (c) => {
  if (c?.phone) return normalizePhoneKey(c.phone);
  const id = String(c?.id || "");
  return id.startsWith("phone_") ? id.slice(6) : isPhoneNumber(id) ? normalizePhoneKey(id) : "";
};
const emailKeyOf = (c) => normalizeEmailKey(c?.email || (String(c?.id || "").includes("@") ? c.id : ""));

/* ═══════════════════════════════════════════════════
   PHONE LAYOUT (≤ 768px): one pane at a time
   ═══════════════════════════════════════════════════ */

/**
 * Phones and small tablets get one pane at a time: the inbox list, then the open conversation (with a Back button),
 * and the Details panel as a full-height sheet over it. Each step is a browser history entry, so the phone's own
 * Back button walks back the same way. Wider screens keep the resizable three-pane layout.
 */
export const PHONE_LAYOUT_QUERY = "(max-width: 768px)";
const phoneLayoutMatches = () => {
  try { return Boolean(typeof window !== "undefined" && window.matchMedia && window.matchMedia(PHONE_LAYOUT_QUERY).matches); } catch { return false; }
};
function usePhoneLayout() {
  const [phone, setPhone] = useState(phoneLayoutMatches);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia(PHONE_LAYOUT_QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return phone;
}

/* ═══════════════════════════════════════════════════
   MAIN COMPONENT
   ═══════════════════════════════════════════════════ */

export default function Conversations() {
  const { t } = useTranslation("conversations");
  const channelName = (type) => t(`inbox.channels.${type}`, { defaultValue: CHANNEL_LABELS[type] || type });
  const conversationsText = (count) => t("inbox.read.conversation_count", { count });
  const { accountId } = useParams();
  const navigate = useNavigate();
  const numbersState = useTwilioNumbers(accountId);
  const { numbers: phoneNumbers, defaultNumber } = numbersState;
  const { smsOff, phoneOff } = useTextingSetup(accountId, numbersState); // no phone number connected yet

  const location = useLocation();
  // Saved messages: the newest ones live, older ones on request - never all of them (components/conversations/useInboxMessages).
  const inbox = useInboxMessages(accountId, activityToMessage);
  // { contactId: bubbles that are still sending or failed to send }
  const [pending, setPending] = useState({});
  // The sub-account's team (crmListAssignees): who can own a conversation / contact.
  const [assignees, setAssignees] = useState([]);
  const [snippetsList, setSnippetsList] = useState([]);
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState("");
  const [msgSending, setMsgSending] = useState(false);
  const [msgError, setMsgError] = useState("");
  const [channel, setChannel] = useState("SMS");
  const [emailSubject, setEmailSubject] = useState("");
  const [mailboxProvider, setMailboxProvider] = useState(null);

  const [currentView, setCurrentView] = useState("Conversations");
  // Team Chat: the open chat; a bell entry links to it with ?teamChat=<id>.
  const team = useTeamChats(accountId);
  const [teamChatId, setTeamChatId] = useState("");
  useEffect(() => { setTeamChatId(""); }, [accountId]);
  // Group texts with customers: only where an admin turned them on; a bell entry links with ?group=<id>.
  const groups = useGroupSms(accountId);
  const [groupId, setGroupId] = useState("");
  const [showNewGroup, setShowNewGroup] = useState(false);
  useEffect(() => { setGroupId(""); }, [accountId]);
  const linkedGroup = useMemo(() => new URLSearchParams(location.search).get("group") || "", [location.search]);
  useEffect(() => {
    if (!linkedGroup) return;
    setGroupId(linkedGroup);
    setCurrentView("Group Messages");
  }, [linkedGroup, location.key]);
  const linkedTeamChat = useMemo(() => new URLSearchParams(location.search).get("teamChat") || "", [location.search]);
  useEffect(() => {
    if (!linkedTeamChat) return;
    setTeamChatId(linkedTeamChat);
    setCurrentView("Team Chat");
  }, [linkedTeamChat, location.key]);
  // Opens on Unread like GoHighLevel; a link's ?tab= / ?contactId= wins, else the tab picked last this session
  // (src/lib/conversationInboxTab.js). Only a tab the person picks is remembered.
  const [inboxTab, setInboxTabState] = useState(() => initialInboxTab(location.search, loadInboxTab()).tab);
  const setInboxTab = useCallback((tab) => {
    setInboxTabState(tab);
    saveInboxTab(tab);
  }, []);
  // A later link to the open page (?tab=...) switches the tab too.
  const linkedTab = useMemo(() => parseInboxTab(new URLSearchParams(location.search).get("tab")), [location.search]);
  useEffect(() => { if (linkedTab) setInboxTabState(linkedTab); }, [linkedTab, location.key]);
  const [checked, setChecked] = useState([]);
  const stateIds = useMemo(
    () => Object.keys(inbox.messages).map((k) => (isPhoneNumber(k) ? `phone_${normalizePhoneKey(k)}` : k)),
    [inbox.messages]
  );
  const { states: convStates, uid: myUid } = useConversationStates(accountId, stateIds);
  const starred = useMemo(() => starredIds(convStates, myUid), [convStates, myUid]);
  const [attachments, setAttachments] = useState([]); // uploaded files waiting to be sent with the next message
  const [composerFocusKey, setComposerFocusKey] = useState(0); // bump to focus the composer (context panel buttons)
  const [readReceipts, setReadReceipts] = useState(() => loadReadReceipts(accountId));
  const [manualUnreadLocal, setManualUnreadLocal] = useState(() => loadManualUnread(accountId));
  const [manualSeen, setManualSeen] = useState(() => loadManualSeen(accountId));
  // Opening a conversation does not mark it read, unless this person switched on "Mark conversations as read when I
  // open them" (Settings tab; off by default).
  const conversationPrefs = useConversationPrefs(myUid);
  const [railFilter, setRailFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all"); // inbox list: all channels / sms / whatsapp / email / live_chat / facebook / instagram
  const [sortBy, setSortBy] = useState("latest"); // "latest" | "oldest" | "unread_first" | "manual_latest" | "manual_oldest" | "sla_overdue" | "sla_next"
  const [inboxViewId, setInboxViewId] = useState(""); // "" all | "followed" | a saved view (src/components/conversations/InboxSla.jsx)
  // The Filters drawer: contact fields and last message (src/lib/conversationContactFilters.js). For the session only,
  // like GoHighLevel's filters.
  const [contactFilters, setContactFilters] = useState(emptyContactFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [search, setSearch] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [user, setUser] = useState(null);

  // Context panel (right side)
  const [showContextPanel, setShowContextPanel] = useState(loadContextPanelVisible);
  // The right rail's open view (?view=contact|associations|opportunities|...), like GHL.
  const [railView, setRailView] = useRailView();
  // Below this width the panel opens as a drawer over the thread instead of a column beside it.
  const narrowLayout = useNarrowLayout();

  // Phone layout: which pane is showing ("list" | "thread" | "details"); see usePhoneLayout.
  const phone = usePhoneLayout();
  const [phonePane, setPhonePane] = useState("list");
  const phonePaneRef = useRef("list");
  phonePaneRef.current = phonePane;
  const goPhonePane = useCallback((pane) => {
    if (phonePaneRef.current === pane) return;
    setPhonePane(pane);
    try { window.history.pushState({ ...(window.history.state || {}), convPane: pane }, ""); } catch { /* no history (tests) */ }
  }, []);
  const phoneBack = useCallback(() => {
    if (window.history.state?.convPane) window.history.back();
    else setPhonePane((p) => (p === "details" ? "thread" : "list"));
  }, []);
  useEffect(() => {
    const onPop = (e) => setPhonePane(e.state?.convPane || "list");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Bulk action modals
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showTagModal, setShowTagModal] = useState(false);
  // uid of the team member picked in the bulk-assign modal (assigned_to is stored as a uid).
  const [selectedStaffId, setSelectedStaffId] = useState("");
  const [showBulkSms, setShowBulkSms] = useState(false);
  const [showBulkEmail, setShowBulkEmail] = useState(false);
  const [showBulkWorkflow, setShowBulkWorkflow] = useState(false);
  const [showGroups, setShowGroups] = useState(false);

  // A link to one conversation: ?contactId=... - also of a contact whose messages are not among the loaded ones.
  const deepLinkId = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get("contactId") || params.get("contact") || "";
  }, [location.search]);
  const wantedContactIds = useMemo(() => [deepLinkId, ...starred.slice(0, 300)].filter(Boolean), [deepLinkId, starred]);
  const book = useInboxContacts(accountId, inbox.messages, { messagesLoaded: inbox.loaded, wantIds: wantedContactIds });
  const { contacts, setContacts, add: addContacts } = book;
  // A large sub-account's contacts are not all here: the list shows conversations, the search box asks the server.
  const largeList = book.loaded && !book.complete;
  const { results: searchHits, searching } = useContactSearch(accountId, search, { enabled: largeList, max: 30 });
  useEffect(() => { addContacts(searchHits); }, [searchHits, addContacts]);

  // Another sub-account: nothing of the previous one stays open.
  const hasAutoSelected = useRef(false);
  useEffect(() => {
    hasAutoSelected.current = false;
    setSelected(null);
    setPending({});
    setChecked([]);
    setContactFilters(emptyContactFilters());
  }, [accountId]);

  useEffect(() => {
    setUser(auth.currentUser || null);
  }, []);

  // The signed-in user as { uid, email } for owner matching (uid is what assigned_to stores).
  const myself = useMemo(() => {
    const u = user || auth.currentUser;
    return u ? { uid: u.uid || myUid || null, email: u.email || null } : null;
  }, [user, myUid]);

  /* ── Canonical Contact & Message Unification ─── */

  const { canonicalContacts, contactById, aliasToCanonicalMap, phoneToCanonicalMap, emailToCanonicalMap } = useMemo(() => {
    const phoneMap = new Map();
    const emailMap = new Map();
    const aliasMap = new Map();
    const canonicalList = [];

    // By id, whatever order they were loaded in: the same one of several duplicates always stands for the person.
    [...contacts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).forEach((rawC) => {
      const c = sanitizeContact(rawC);
      const pKey = normalizePhoneKey(c.phone);
      const eKey = normalizeEmailKey(c.email);

      let canonical = null;
      if (pKey && phoneMap.has(pKey)) {
        canonical = phoneMap.get(pKey);
      } else if (eKey && emailMap.has(eKey)) {
        canonical = emailMap.get(eKey);
      }

      if (canonical) {
        aliasMap.set(c.id, canonical.id);
        if (!canonical._allIds.includes(c.id)) canonical._allIds.push(c.id);

        const isCanonPhoneOnly = isPhoneNumber(canonical.first_name) || !canonical.first_name;
        const isCRealName = c.first_name && !isPhoneNumber(c.first_name);
        if (isCanonPhoneOnly && isCRealName) {
          canonical.first_name = c.first_name;
          if (c.last_name) canonical.last_name = c.last_name;
        } else if (!canonical.last_name && c.last_name) {
          canonical.last_name = c.last_name;
        }

        if (!canonical.phone && c.phone) {
          canonical.phone = c.phone;
          if (pKey) phoneMap.set(pKey, canonical);
        }
        if (!canonical.email && c.email) {
          canonical.email = c.email;
          if (eKey) emailMap.set(eKey, canonical);
        }
        if (!canonical.source && (c.source || c.contact_source)) {
          canonical.source = c.source || c.contact_source;
        }
        if (!canonical.status && (c.status || c.contact_type)) {
          canonical.status = c.status || c.contact_type;
        }
        if (!canonical.assigned_to && c.assigned_to) {
          canonical.assigned_to = c.assigned_to;
        }
        if (!canonical.company && (c.company || c.business_name)) {
          canonical.company = c.company || c.business_name;
        }
        if (Array.isArray(c.tags) && c.tags.length > 0) {
          const merged = new Set([...(canonical.tags || []), ...c.tags]);
          canonical.tags = Array.from(merged);
        }
        // Website chat / Facebook / Instagram ids of a duplicate: replies go to the contact doc that holds them.
        mergeChannelFields(canonical, c);
        if (pKey) {
          aliasMap.set(`phone_${pKey}`, canonical.id);
          aliasMap.set(pKey, canonical.id);
          if (c.phone) aliasMap.set(c.phone, canonical.id);
        }
        if (eKey) {
          aliasMap.set(eKey, canonical.id);
        }
      } else {
        const canonObj = mergeChannelFields({
          ...c,
          _allIds: [c.id],
        }, null);
        canonicalList.push(canonObj);
        aliasMap.set(c.id, c.id);
        if (pKey) {
          phoneMap.set(pKey, canonObj);
          aliasMap.set(`phone_${pKey}`, c.id);
          aliasMap.set(pKey, c.id);
          if (c.phone) aliasMap.set(c.phone, c.id);
        }
        if (eKey) {
          emailMap.set(eKey, canonObj);
          aliasMap.set(eKey, c.id);
        }
      }
    });

    return {
      canonicalContacts: canonicalList,
      contactById: new Map(canonicalList.map((c) => [c.id, c])),
      aliasToCanonicalMap: aliasMap,
      phoneToCanonicalMap: phoneMap,
      emailToCanonicalMap: emailMap,
    };
  }, [contacts]);

  const canonicalMessages = useMemo(() => {
    const result = {};

    const resolveCanonicalId = (rawId, msg) => {
      // 1. Direct contact_id check from activity record
      if (msg?.contact_id && aliasToCanonicalMap.has(msg.contact_id)) {
        return aliasToCanonicalMap.get(msg.contact_id);
      }

      // 2. Direct rawId check in alias map
      if (aliasToCanonicalMap.has(rawId)) {
        return aliasToCanonicalMap.get(rawId);
      }

      // 3. Resolve phone number for contact (handling inbound vs outbound correctly)
      const isIncoming = msg?.isIncoming || msg?.direction === "inbound";
      const contactPhone = isIncoming
        ? (msg?.from_number || msg?.to_number || (isPhoneNumber(rawId) ? rawId : null))
        : (msg?.to_number || msg?.from_number || (isPhoneNumber(rawId) ? rawId : null));
      const pKey = normalizePhoneKey(contactPhone);
      if (pKey && phoneToCanonicalMap.has(pKey)) {
        return phoneToCanonicalMap.get(pKey).id;
      }

      // 4. Resolve email
      const eKey = normalizeEmailKey(
        msg?.contact_email || msg?.sender_email || msg?.owner_email || (!isPhoneNumber(rawId) && rawId?.includes("@") ? rawId : null)
      );
      if (eKey && emailToCanonicalMap.has(eKey)) {
        return emailToCanonicalMap.get(eKey).id;
      }

      if (pKey) return `phone_${pKey}`;
      return rawId;
    };

    // A conversation's messages are one saved list (already in order) unless duplicates or a number were merged into it.
    const mixed = new Set();
    const collect = (rawId, thread) => {
      for (const msg of thread || []) {
        const canonId = resolveCanonicalId(rawId, msg);
        const list = result[canonId];
        if (!list) result[canonId] = [msg];
        else {
          if (list.length && (list[list.length - 1].timestamp || 0) > (msg.timestamp || 0)) mixed.add(canonId);
          list.push(msg);
        }
      }
    };
    Object.entries(inbox.messages).forEach(([rawId, thread]) => collect(rawId, thread));
    Object.entries(pending).forEach(([rawId, bubbles]) => collect(rawId, bubbles));
    mixed.forEach((cid) => result[cid].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0)));

    return result;
  }, [inbox.messages, pending, aliasToCanonicalMap, phoneToCanonicalMap, emailToCanonicalMap]);

  /** The merged contact someone belongs to (by id, else by phone number, else by email), or null. */
  const findCanonical = useCallback((c) => {
    if (!c) return null;
    const pKey = phoneKeyOf(c);
    const eKey = emailKeyOf(c);
    return contactById.get(aliasToCanonicalMap.get(c.id) || c.id)
      || (pKey && phoneToCanonicalMap.get(pKey))
      || (eKey && emailToCanonicalMap.get(eKey))
      || null;
  }, [contactById, aliasToCanonicalMap, phoneToCanonicalMap, emailToCanonicalMap]);

  const activeSelected = useMemo(() => (selected ? sanitizeContact(findCanonical(selected) || selected) : null), [selected, findCanonical]);
  // From number: picked by hand for this contact, else the number the contact last talked with, else the default.
  const { selectedNumber, setSelectedNumber, fromChosen, conversationNumber } = useConversationSender({
    contactId: activeSelected?.id, contact: activeSelected, numbers: phoneNumbers, defaultNumber,
  });

  const selectedThreadMessages = useMemo(() => {
    if (!activeSelected) return [];
    return canonicalMessages[activeSelected.id] || [];
  }, [activeSelected, canonicalMessages]);

  /** What to read for a conversation's whole history (its contact records, and its number for messages without one). */
  const targetOf = useCallback((c, threadMessages) => threadTarget(c, threadMessages, {
    saved: contactById.has(c?.id),
    phoneVariants: (p) => phoneLookupVariants(p, dialCodes()),
  }), [contactById]);
  // Wait for the list of contacts: a stand-in for a contact that is still loading would be read twice.
  const activeTarget = useMemo(
    () => (activeSelected && book.loaded ? targetOf(activeSelected, selectedThreadMessages) : null),
    [activeSelected, selectedThreadMessages, targetOf, book.loaded]
  );
  const openThread = useThreadMessages(inbox, accountId, activeTarget);

  // The contact records a conversation's messages are saved under.
  const recordIdsOf = useCallback((c) => (
    c?._unsaved ? [...new Set((canonicalMessages[c.id] || []).map((m) => m.contact_id).filter(Boolean))] : c?._allIds || [c?.id]
  ), [canonicalMessages]);
  // What the chat shows: the history without holes (customers' messages can be loaded without the answers to them).
  const { floorOf } = inbox;
  const shownMessages = useMemo(
    () => messagesFrom(selectedThreadMessages, openThread.loading ? floorOf(recordIdsOf(activeSelected)) : openThread.floorMs),
    [selectedThreadMessages, openThread.loading, openThread.floorMs, floorOf, recordIdsOf, activeSelected]
  );

  // Website chat / Facebook / Instagram channels the open conversation can be answered on (composer buttons).
  const chatChannels = useMemo(
    () => (activeSelected ? reachableChatChannels(activeSelected, selectedThreadMessages) : []),
    [activeSelected, selectedThreadMessages]
  );

  // Opening a conversation starts the composer on the channel of the contact's latest message (a Facebook message is
  // answered on Facebook). Decided once per conversation - once its messages have loaded - so it never switches while
  // someone is typing.
  const composerDefaultFor = useRef({ id: null, settled: false });
  useEffect(() => {
    const id = activeSelected?.id || null;
    const prev = composerDefaultFor.current;
    const hasMessages = selectedThreadMessages.some((m) => m.type !== "note");
    if (prev.id === id && (prev.settled || !hasMessages)) return;
    composerDefaultFor.current = { id, settled: hasMessages };
    if (!id) return;
    setChannel((cur) => defaultComposerChannel(activeSelected, selectedThreadMessages, cur, { smsOff }));
  }, [activeSelected, selectedThreadMessages, smsOff]);
  // Learned only after the conversation opened that nothing can text: start on Email, unless a message is being written.
  const canEmailInstead = Boolean(smsOff && activeSelected?.email && !message.trim());
  const emailInstead = useRef(canEmailInstead);
  emailInstead.current = canEmailInstead;
  useEffect(() => {
    if (smsOff && emailInstead.current) setChannel((cur) => (cur === "SMS" ? "Email" : cur));
  }, [smsOff]);
  // A send error belongs to the channel and the conversation it happened in.
  const openIdRef = useRef(null);
  openIdRef.current = activeSelected?.id || null;
  useEffect(() => { setMsgError(""); }, [channel, activeSelected?.id]);
  /** A failed send: the reason over the composer, or a toast when another conversation is open by now. */
  const showSendError = (contactId, text) => {
    if (openIdRef.current === contactId) setMsgError(text);
    else toast.error(text);
  };

  // Open the conversation of a ?contactId= link, once per link (contacts keep arriving; they must not reopen it).
  const deepLinkKey = deepLinkId ? `${location.key}|${accountId}|${deepLinkId}` : "";
  const deepLinkOpened = useRef("");
  useEffect(() => {
    if (!deepLinkKey || deepLinkOpened.current === deepLinkKey) return;
    const match = contactById.get(aliasToCanonicalMap.get(deepLinkId) || deepLinkId);
    if (!match) return;
    deepLinkOpened.current = deepLinkKey;
    setSelected(match);
    if (phoneLayoutMatches()) setPhonePane("thread"); // a link to one conversation opens it, also on a phone
  }, [deepLinkKey, deepLinkId, contactById, aliasToCanonicalMap]);
  const deepLinkWaiting = Boolean(deepLinkKey) && deepLinkOpened.current !== deepLinkKey && !book.missing(deepLinkId);

  // Mirror stars to this browser for pages that still read the old localStorage list (ContactDetail), and move a
  // pre-Firestore starred list into ConversationState once.
  const starMigrationDone = useRef(null);
  useEffect(() => {
    if (!accountId || !myUid || starMigrationDone.current === accountId) return;
    starMigrationDone.current = accountId;
    const flag = `nirantar_starred_migrated_${accountId}_${myUid}`;
    try {
      if (localStorage.getItem(flag)) return;
      const legacy = loadStarred(accountId);
      legacy.forEach((cid) => { if (cid) writeConversationStar(accountId, cid, null, true); });
      localStorage.setItem(flag, "1");
    } catch (err) {
      console.warn("Conversations: star migration skipped:", err);
    }
  }, [accountId, myUid]);

  useEffect(() => {
    if (myUid) saveStarred(accountId, starred);
  }, [starred, accountId, myUid]);

  useEffect(() => {
    setReadReceipts(loadReadReceipts(accountId));
    setManualUnreadLocal(loadManualUnread(accountId));
    setManualSeen(loadManualSeen(accountId));
  }, [accountId]);

  // Two tabs / windows of the same browser stay in step: read here -> read there, straight away.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === readReceiptsKey(accountId)) setReadReceipts(loadReadReceipts(accountId));
      else if (e.key === manualUnreadKey(accountId)) setManualUnreadLocal(loadManualUnread(accountId));
      else if (e.key === manualSeenKey(accountId)) setManualSeen(loadManualSeen(accountId));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [accountId]);

  // Persist context panel preference
  const toggleContextPanel = useCallback(() => {
    setShowContextPanel(prev => {
      const next = !prev;
      localStorage.setItem("nirantar_context_panel", String(next));
      return next;
    });
  }, []);

  // A rail icon: opens the panel on that view; the open view's icon closes the panel. Focus moves into the panel.
  const pickRailView = useCallback((id) => {
    if (showContextPanel && id === railView) { toggleContextPanel(); return; }
    setRailView(id);
    if (!showContextPanel) toggleContextPanel();
    setTimeout(() => document.getElementById("conversation-side-panel")?.focus({ preventScroll: true }), 0);
  }, [showContextPanel, railView, setRailView, toggleContextPanel]);

  /* ── Load staff, snippets ──────────── */

  useEffect(() => {
    let cancelled = false;
    setAssignees([]);
    if (!accountId) return undefined;
    listAssignees(accountId)
      .then((list) => { if (!cancelled) setAssignees(Array.isArray(list) ? list : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [accountId]);

  // Sender names in the thread: the account team plus the signed-in user. (The Users collection is
  // not readable here: rules allow only your own profile, and for platform admins it is every user.)
  const staffList = useMemo(() => {
    const list = assignees.map((m) => ({ ...m, uid: m.id, full_name: m.name, display_name: m.name }));
    const u = auth.currentUser;
    if (u && !list.some((x) => x.id === u.uid || (u.email && x.email === u.email))) {
      const myName = u.displayName || u.email?.split("@")[0] || "Myself";
      list.push({ id: u.uid, uid: u.uid, email: u.email, name: myName, full_name: myName, display_name: myName });
    }
    return list;
  }, [assignees]);

  // Members used to pick and resolve owners: the account team first, then any other known users
  // (so legacy email / name owners still resolve), deduplicated by uid / email.
  const teamMembers = useMemo(() => {
    const seen = new Set();
    const out = [];
    [...assignees, ...staffList].forEach((m) => {
      const id = m?.id || m?.uid;
      const email = (m?.email || "").toLowerCase();
      if ((id && seen.has(`id:${id}`)) || (email && seen.has(`em:${email}`))) return;
      if (!id && !email) return;
      if (id) seen.add(`id:${id}`);
      if (email) seen.add(`em:${email}`);
      out.push(m);
    });
    return out;
  }, [assignees, staffList]);

  // Bulk-assign choices: the account team when available, else the users we could load.
  const assignChoices = useMemo(() => {
    const base = assignees.length > 0 ? assignees : staffList;
    return base.filter((m) => m?.id || m?.uid);
  }, [assignees, staffList]);

  // Real-time listener for Snippets in this sub-account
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
        setSnippetsList(list);
      },
      (err) => {
        console.warn("Snippet onSnapshot error in Conversations:", err);
      }
    );
    return () => unsub();
  }, [accountId]);

  /* ── Send Message ────────────────────────────── */
  // The server (sendSms / sendEmail) writes the outbound Activity; the page only shows an optimistic "sending" bubble
  // until the real document arrives through the Activity listener.

  const senderLabel = (u) => u?.displayName || u?.email?.split("@")[0] || "Agent";

  const addOptimistic = (contactId, bubble) =>
    setPending((prev) => ({ ...prev, [contactId]: [...(prev[contactId] || []), bubble] }));
  const dropOptimistic = (contactId, id) =>
    setPending((prev) => ({ ...prev, [contactId]: (prev[contactId] || []).filter((m) => m.id !== id) }));
  const failOptimistic = (contactId, id, error) =>
    setPending((prev) => ({ ...prev, [contactId]: (prev[contactId] || []).map((m) => (m.id === id ? { ...m, status: "failed", error } : m)) }));

  /** What the composer adds to an email: CC / BCC, the rich text and the From it was set to. */
  const emailSendOptions = (extraOpts = {}) => ({
    cc: extraOpts.cc || undefined,
    bcc: extraOpts.bcc || undefined,
    senderName: extraOpts.senderName || extraOpts.fromName || senderLabel(auth.currentUser),
    senderPhoto: auth.currentUser?.photoURL || "",
    // the From chosen in the composer: a workspace address (verified domain, the server checks) or a mailbox
    ...(extraOpts.transport === "workspace" && extraOpts.from
      ? { transport: "workspace", from: extraOpts.from }
      : { mailboxProvider: extraOpts.mailboxProvider || mailboxProvider || undefined }),
    ...(extraOpts.html ? { html: extraOpts.html } : {}),
  });

  /** Everything a send or a schedule needs, validated. Returns null (and shows the error) when something is missing. */
  const buildOutgoing = () => {
    const targetContact = activeSelected;
    if (!targetContact) return null;
    const files = attachments.filter((a) => a.path && a.url);
    if (!message.trim() && !(files.length && channel !== "Note")) return null;
    const u = auth.currentUser;
    const text = renderTemplate(message.trim(), { contact: targetContact, user: u });
    const subject = emailSubject.trim()
      ? renderTemplate(emailSubject.trim(), { contact: targetContact, user: u })
      : "";
    if (channel === "Email") {
      if (!targetContact.email) { setMsgError(t("thread.send.errors.no_email")); return null; }
      if (!subject) { setMsgError(t("thread.send.errors.no_subject")); return null; }
    } else if (isChatComposerChannel(channel)) {
      // Website chat / Facebook / Instagram: no phone or email needed, the channel's own id is.
      const type = COMPOSER_CHANNEL_TYPE[channel];
      const label = channelName(type);
      if (!reachableChatChannels(targetContact, selectedThreadMessages).includes(type)) {
        setMsgError(type === "live_chat" ? t("thread.send.errors.no_chat") : t("thread.send.errors.not_reachable", { channel: label }));
        return null;
      }
      if (isChannelDnd(targetContact, type)) {
        setMsgError(type === "live_chat" ? t("thread.send.errors.dnd_chat") : t("thread.send.errors.dnd_channel", { channel: label }));
        return null;
      }
      if (text.length > MAX_CHANNEL_TEXT) { setMsgError(t("thread.send.errors.too_long", { channel: label, max: formatNumber(MAX_CHANNEL_TEXT) })); return null; }
      if (files.length > MAX_CHANNEL_ATTACHMENTS) { setMsgError(t("thread.send.errors.too_many_files", { channel: label, max: MAX_CHANNEL_ATTACHMENTS })); return null; }
    } else if (channel !== "Note" && !targetContact.phone) {
      setMsgError(t("thread.send.errors.no_phone"));
      return null;
    }
    return { targetContact, u, text, subject, files };
  };

  /** Website chat / Facebook / Instagram reply through sendChannelMessage (the server writes the Activity). */
  const sendChatChannelMessage = async ({ targetContact, u, text, files }) => {
    const type = COMPOSER_CHANNEL_TYPE[channel];
    const label = channelName(type);
    const optimisticId = Date.now();
    setMsgError("");
    setMsgSending(true);
    addOptimistic(targetContact.id, {
      id: optimisticId,
      text,
      content: text,
      from: "me",
      direction: "outbound",
      owner_email: u?.email || "",
      sender_id: u?.uid || "",
      sender_name: u?.displayName || u?.email?.split("@")[0] || "You",
      sender_email: u?.email || "",
      sender_photo: u?.photoURL || "",
      type,
      attachments: files,
      time: new Date().toLocaleString(),
      status: "sending",
      timestamp: Date.now(),
      retry: { channel, text: message, attachments: files },
    });
    setMessage("");
    setAttachments([]);
    try {
      await sendChannelMessage({
        accountId,
        contactId: channelContactId(type, targetContact, selectedThreadMessages),
        channel: type,
        text,
        attachments: files.map(({ url, name, content_type, size }) => ({ url, name, content_type, size })),
      });
      markConversationAsRead(targetContact.id); // replying handles the conversation, like GoHighLevel
      dropOptimistic(targetContact.id, optimisticId);
      toast.success(t("thread.send.channel_sent", { channel: label }));
    } catch (err) {
      const errMsg = channelSendErrorMessage(err, channel);
      showSendError(targetContact.id, errMsg);
      failOptimistic(targetContact.id, optimisticId, errMsg);
    } finally {
      setMsgSending(false);
    }
  };

  const sendMessage = async (extraOpts = {}) => {
    if (msgSending) return;
    const out = buildOutgoing();
    if (!out) return;
    if (isChatComposerChannel(channel)) return sendChatChannelMessage(out);
    const { targetContact, u, text, subject, files } = out;
    const fromNumber = selectedNumber || defaultNumber || phoneNumbers[0];
    const optimisticId = Date.now(); // a number: optimistic bubbles have no Firestore doc (read-model writes skip them)

    setMsgError("");
    setMsgSending(true);

    // INTERNAL COMMENT (team-only note, never sent to the customer)
    if (channel === "Note") {
      try {
        await pgAddNote(accountId, targetContact.id, text, { mentions: extraOpts.mentions || [] });
        setMessage("");
        toast.success(t("thread.send.note_added"));
      } catch (err) {
        showSendError(targetContact.id, err.message || t("thread.send.note_failed"));
      } finally {
        setMsgSending(false);
      }
      return;
    }

    const isEmail = channel === "Email";
    const isWhatsApp = channel === "WhatsApp";
    addOptimistic(targetContact.id, {
      id: optimisticId,
      text,
      content: text,
      title: isEmail ? subject : undefined,
      from: "me",
      direction: "outbound",
      owner_email: u?.email || "",
      sender_id: u?.uid || "",
      sender_name: u?.displayName || u?.email?.split("@")[0] || "You",
      sender_email: u?.email || "",
      sender_photo: u?.photoURL || "",
      type: isEmail ? "email" : isWhatsApp ? "whatsapp" : "sms",
      attachments: files,
      time: new Date().toLocaleString(),
      status: "sending",
      timestamp: Date.now(),
      retry: { channel, text: message, subject: emailSubject, attachments: files },
    });
    setMessage("");
    setAttachments([]);
    if (isEmail) setEmailSubject("");

    try {
      let smsResult = null;
      if (isEmail) {
        await sendConversationEmail({
          to: targetContact.email,
          subject,
          text,
          subAccountId: accountId,
          contactId: targetContact.id,
          ...emailSendOptions(extraOpts),
          ...(files.length ? { attachments: files } : {}),
        });
      } else {
        smsResult = await sendConversationSms({
          accountId,
          to: isWhatsApp ? `whatsapp:${targetContact.phone}` : targetContact.phone,
          // WhatsApp always goes out from the WhatsApp sender configured in Phone Integration.
          ...(isWhatsApp ? {} : { from: fromNumber, ...(fromChosen ? { fromChosen: true } : {}) }),
          message: text,
          contactId: targetContact.id,
          senderName: senderLabel(u),
          senderPhoto: u?.photoURL || "",
          ...(files.length ? { attachments: files } : {}),
        });
      }
      // Replying marks the conversation read, like GoHighLevel (an internal note above does not: it is not a reply).
      markConversationAsRead(targetContact.id);
      // The listener shows the stored Activity (written by the server) - drop the stand-in.
      dropOptimistic(targetContact.id, optimisticId);
      // A promotional SMS through MSG91 outside 10:00-21:00 IST is queued, not sent (India DLT rules).
      if (smsResult?.queued) toast.success(smsResult.notice || t("thread.send.promo_queued"));
      else toast.success(isEmail ? t("thread.send.email_sent", { email: targetContact.email }) : t("thread.send.text_sent", { channel: isWhatsApp ? "WhatsApp" : files.length ? "MMS" : "SMS" }));
      return true;
    } catch (err) {
      // Never show a provider's raw error ("SendGrid: Maximum credits exceeded"): say what happened and who can fix it.
      const { message: errMsg, detail } = friendlySendError(err, isEmail ? "email" : isWhatsApp ? "whatsapp" : "sms");
      if (detail && detail !== errMsg) console.warn("Send failed:", detail);
      showSendError(targetContact.id, errMsg);
      failOptimistic(targetContact.id, optimisticId, errMsg);
      return false;
    } finally {
      setMsgSending(false);
    }
  };

  /** Failed bubble -> "Retry": puts the message back in the composer and removes the failed stand-in. */
  const retryMessage = (m) => {
    if (!m?.retry || !activeSelected) return;
    setChannel(m.retry.channel);
    setMessage(m.retry.text || "");
    if (m.retry.subject) setEmailSubject(m.retry.subject);
    setAttachments(m.retry.attachments || []);
    dropOptimistic(activeSelected.id, m.id);
    setComposerFocusKey((k) => k + 1);
  };

  /** "Schedule Send": stores a ScheduledMessage; the server sends it at `sendAtIso` (every-minute job). */
  const scheduleMessage = async (sendAtIso, extraOpts = {}) => {
    if (channel === "Note") {
      toast.error(t("thread.schedule.note_not_scheduled"));
      return false;
    }
    if (isChatComposerChannel(channel)) {
      toast.error(t("thread.schedule.chat_not_scheduled"));
      return false;
    }
    const out = buildOutgoing();
    if (!out) {
      if (!message.trim()) setMsgError(t("thread.schedule.empty"));
      return false;
    }
    const { targetContact, text, subject, files } = out;
    try {
      await scheduleConversationMessage({
        accountId,
        op: "create",
        contactId: targetContact.id,
        channel: channel === "Email" ? "email" : channel === "WhatsApp" ? "whatsapp" : "sms",
        body: text,
        subject,
        send_at: sendAtIso,
        attachments: files,
        ...(channel === "SMS" ? { from: selectedNumber || defaultNumber || phoneNumbers[0] || undefined } : {}),
        ...(channel === "Email" ? emailSendOptions(extraOpts) : {}),
      });
      setMessage("");
      setAttachments([]);
      if (channel === "Email") setEmailSubject("");
      setMsgError("");
      toast.success(t("thread.schedule.scheduled_for", { when: formatDateTime(sendAtIso) }));
      return true;
    } catch (err) {
      toast.error(err.message || t("thread.schedule.failed")); // the dialog stays open, over the composer's banner
      return false;
    }
  };

  /* ── Delete Conversation ─────────────────────── */

  /**
   * Deletes every message of these conversations, also the ones that are not loaded, as a SERVER job
   * (functions/src/conversations/deleteJob.js): this tab only says which conversations (their contact records and
   * numbers, threadTarget) and follows the job while it stays open; closing it never stops the delete. The Bulk Actions
   * tray shows its progress. Once it is done, what this tab still holds of those conversations is dropped.
   * Resolves once the job started: { actionId, finished } (finished: the final record, null when this tab stopped
   * following it).
   */
  const deleteWatches = useRef(new Set());
  useEffect(() => () => { deleteWatches.current.forEach((w) => w.stop()); deleteWatches.current.clear(); }, []);
  const deleteThreads = async (conversations) => {
    const threads = conversations.map((c) => {
      const thread = canonicalMessages[c.id] || [];
      return { c, ids: thread.map((m) => m.id).filter((id) => typeof id === "string"), target: targetOf(c, thread) };
    });
    const { actionId } = await startConversationDeleteJob({
      accountId,
      conversations: threads.filter((t) => t.target).map((t) => ({ contactIds: t.target.contactIds, numbers: t.target.numbers })),
    });
    threads.forEach(({ c }) => setPending((prev) => withoutKeys(prev, [c.id, ...(c._allIds || [])])));
    const watch = followBulkAction(actionId);
    deleteWatches.current.add(watch);
    const finished = watch.then((final) => {
      deleteWatches.current.delete(watch);
      if (final && final.status !== "cancelled") inbox.forget(threads.flatMap((t) => t.ids));
      return final;
    });
    return { actionId, finished };
  };
  /** `count`: how many conversations a bulk delete covered; null for the open one. */
  const deletedText = (final, count = null) => {
    if (!final) return null;
    const n = Number(final.stats?.deleted) || 0;
    const messages = t("inbox.delete.message_count", { count: n, n: formatNumber(n) });
    if (final.status === "completed") return { ok: true, text: count == null ? t("inbox.delete.done_single", { messages }) : t("inbox.delete.done_bulk", { count, messages }) };
    if (final.status === "cancelled") return { ok: false, text: t("inbox.delete.cancelled", { messages }) };
    return { ok: false, text: final.last_error || t("inbox.delete.partial") };
  };

  const deleteConversation = async () => {
    if (!activeSelected || !(await confirmAction({ title: t("inbox.delete.confirm_title_single"), description: t("inbox.delete.confirm_body_single"), confirmText: t("inbox.delete.confirm_single") }))) return;
    try {
      const job = await deleteThreads([activeSelected]);
      toast.message(t("inbox.delete.deleting_single"), { description: t("inbox.delete.runs_on_server") });
      const out = deletedText(await job.finished);
      if (out) (out.ok ? toast.success : toast.error)(out.text);
    } catch (err) {
      console.error("Delete conversation:", err);
      toast.error(err?.message ? t("inbox.delete.failed_single_reason", { reason: err.message }) : t("inbox.delete.failed_single"));
    }
  };

  /* ── Read / Unread ───────────────────────────── */
  // Rules live in lib/conversationReadModel.js. Shared state is saved on the Activity docs (read, manual_unread_at);
  // this browser also keeps receipts / a manual-unread fallback for instant feedback and for read-only users.
  // Opening a conversation never marks it read: "Mark as read" (header, row, bulk bar, "Mark all as read", Shift+I)
  // and replying from the composer do - plus clicking it when the person turned on "mark read when I open them".

  // Every id one conversation is known by (merged contact docs, phone aliases).
  const idsForConversation = useCallback((contactId) => {
    const canonId = aliasToCanonicalMap.get(contactId) || contactId;
    const c = contactById.get(canonId);
    return { canonId, ids: Array.from(new Set([canonId, contactId, ...(c?._allIds || [])])) };
  }, [aliasToCanonicalMap, contactById]);

  // A conversation's shared / device read state, whichever of its merged contact docs it was saved under.
  const readStateOf = useCallback((c) => {
    const ids = c._allIds?.length ? c._allIds : [c.id];
    const newest = (of) => Math.max(0, ...ids.map((id) => Number(of(id)) || 0));
    const opts = {
      receipt: newest((id) => effectiveReceipt(readReceipts[id], convStates[id], myUid)),
      localManualAt: newest((id) => manualUnreadLocal[id]),
      dismissedManualAt: newest((id) => manualSeen[id]),
    };
    const thread = canonicalMessages[c.id] || [];
    const known = messagesFrom(thread, floorOf(recordIdsOf(c)));
    const state = conversationReadState(known, opts);
    // An older customer message may be unread, or answered by a message that is not loaded: not unread until we know.
    return known === thread || state.unread ? state : { ...state, uncertain: conversationReadState(thread, opts).unread };
  }, [canonicalMessages, readReceipts, convStates, myUid, manualUnreadLocal, manualSeen, floorOf, recordIdsOf]);

  /** Marks conversations read for the team. Resolves to the number of shared updates that could not be saved. */
  const markConversationsAsRead = useCallback(async (contactIds) => {
    const jobs = contactIds.filter(Boolean).map((contactId) => {
      const { canonId, ids } = idsForConversation(contactId);
      const thread = canonicalMessages[canonId];
      return {
        canonId, ids, thread,
        // "I have seen everything up to this message" - a message time, so a wrong computer clock cannot matter.
        seenUpTo: receiptAfterReading(thread, 0),
        // Which manual-unread flag was dismissed, so it stays dismissed here even if the shared clear fails.
        dismissed: manualFlagSeen(thread, manualUnreadLocal[canonId]),
      };
    });
    if (!jobs.length) return 0;

    const stamp = (field) => Object.fromEntries(jobs.filter((j) => j[field] > 0).flatMap((j) => j.ids.map((id) => [id, j[field]])));
    const seen = stamp("seenUpTo");
    if (Object.keys(seen).length) {
      setReadReceipts((prev) => {
        const next = { ...prev, ...seen };
        saveReadReceipts(accountId, next);
        return next;
      });
    }
    const dismissed = stamp("dismissed");
    if (Object.keys(dismissed).length) {
      setManualSeen((prev) => {
        const next = { ...prev, ...dismissed };
        saveManualSeen(accountId, next);
        return next;
      });
    }
    setManualUnreadLocal((prev) => {
      const next = withoutKeys(prev, jobs.flatMap((j) => j.ids));
      if (next !== prev) saveManualUnread(accountId, next);
      return next;
    });

    jobs.forEach((j) => { if (j.seenUpTo > 0) writeConversationRead(accountId, j.canonId, convStates[j.canonId], j.seenUpTo); });
    const nowIso = new Date().toISOString();
    const writes = jobs.flatMap((j) => buildMarkReadWrites(j.thread, nowIso));
    const failed = await writeActivityPatches(accountId, writes);
    if (failed.length) console.warn("Some read updates could not be saved for the team:", failed.length);
    if (failed.length < writes.length) inbox.patch(writes.filter((x) => !failed.includes(x)));
    return failed.length;
  }, [accountId, idsForConversation, canonicalMessages, manualUnreadLocal, convStates, inbox.patch]);
  const markConversationAsRead = useCallback((contactId) => markConversationsAsRead([contactId]), [markConversationsAsRead]);

  /** Applies a planMarkUnread() plan: this device first, then the shared flag. Resolves to failed shared writes. */
  const applyMarkUnread = async (plan, nowMs) => {
    // 1. this device, instantly: forget "opened at" receipts so older receipts cannot hide the flag
    setReadReceipts((prev) => {
      const next = withoutKeys(prev, plan.receiptIds);
      if (next !== prev) saveReadReceipts(accountId, next);
      return next;
    });
    // 2. the team's shared read receipt is cleared too (ConversationState)
    plan.done.forEach((cid) => writeConversationUnread(accountId, cid, convStates[cid]));
    // 3. the shared flag, so teammates and other devices see it
    const failed = await writeActivityPatches(accountId, plan.writes);
    if (failed.length < plan.writes.length) inbox.patch(plan.writes.filter((x) => !failed.includes(x)));
    // 4. anyone who could not save it (read-only access, offline) still gets "unread" on this device
    const failedIds = failed.map((w) => w.conversationId);
    setManualUnreadLocal((prev) => {
      const next = withKeys(withoutKeys(prev, plan.done), failedIds, nowMs);
      saveManualUnread(accountId, next);
      return next;
    });
    return failed.length;
  };

  /** Marks one conversation unread, whoever sent the last message. */
  const markConversationAsUnread = async (contactId) => {
    const { canonId } = idsForConversation(contactId);
    const nowMs = Date.now();
    const plan = planMarkUnread([canonId], canonicalContacts, canonicalMessages, nowMs);
    if (!plan.done.length) {
      toast.info(t("inbox.read.no_messages_single"));
      return;
    }
    const failed = await applyMarkUnread(plan, nowMs);
    if (failed) toast.warning(t("inbox.read.unread_local_single"));
    else toast.success(t("inbox.read.unread_single"));
  };

  /** Opens a conversation the person picked. It stays unread unless they turned on "mark read when I open them". */
  const openConversation = (c) => {
    if (!c) return;
    if (!c._unsaved) addContacts([c]); // found by a search or a picker
    setSelected(c);
    if (conversationPrefs.mark_read_on_open && c.id) markConversationAsRead(c.id);
    if (phone) {
      if (phonePaneRef.current === "list") goPhonePane("thread");
      else if (phonePaneRef.current === "details") phoneBack();
    }
  };

  // Files picked for one conversation are never sent to the next one.
  useEffect(() => {
    setAttachments([]);
  }, [activeSelected?.id]);

  /* ── BULK HANDLERS ───────────────────────────── */

  const handleBulkMarkRead = async () => {
    if (checked.length === 0) return;
    const ids = [...checked];
    const failed = await markConversationsAsRead(ids);
    const label = conversationsText(ids.length);
    if (failed) toast.warning(t("inbox.read.read_partial", { conversations: label, count: failed }));
    else toast.success(t("inbox.read.read_done", { conversations: label }));
    setChecked([]);
  };

  const handleBulkMarkUnread = async () => {
    if (checked.length === 0) return;
    const nowMs = Date.now();
    const plan = planMarkUnread(checked, canonicalContacts, canonicalMessages, nowMs);
    if (plan.done.length === 0) {
      toast.info(t("inbox.read.no_messages_bulk"));
      return;
    }
    const failed = await applyMarkUnread(plan, nowMs);
    const label = conversationsText(plan.done.length);
    if (failed) toast.warning(t("inbox.read.unread_local_bulk", { conversations: label }));
    else toast.success(plan.skipped.length ? t("inbox.read.unread_done_skipped", { conversations: label, count: plan.skipped.length }) : t("inbox.read.unread_done", { conversations: label }));
    setChecked([]);
  };

  const handleBulkStar = async () => {
    if (checked.length === 0) return;
    const allCheckedStarred = checked.every((id) => starredConversations.has(id));
    const results = await Promise.all(checked.map((id) => setStar(id, !allCheckedStarred)));
    const failed = results.filter((ok) => !ok).length;
    const label = conversationsText(checked.length);
    if (failed) toast.error(t("inbox.star.bulk_failed", { failed, conversations: label }));
    else toast.success(allCheckedStarred ? t("inbox.star.bulk_unstarred", { conversations: label }) : t("inbox.star.bulk_starred", { conversations: label }));
    setChecked([]);
  };

  const handleBulkDelete = async () => {
    if (checked.length === 0) return;
    if (!(await confirmAction({ title: t("inbox.delete.confirm_title_bulk", { count: checked.length }), description: t("inbox.delete.confirm_body_bulk"), confirmText: t("inbox.delete.confirm_bulk") }))) return;

    const count = checked.length;
    try {
      const job = await deleteThreads(checked.map((cid) => rowById.get(cid)?.contact || { id: cid, _allIds: [cid] }));
      setChecked([]);
      toast.message(t("inbox.delete.deleting_bulk", { count }), { description: t("inbox.delete.runs_on_server_close") });
      const out = deletedText(await job.finished, count);
      if (out) (out.ok ? toast.success : toast.error)(out.text);
    } catch (err) {
      toast.error(err?.message ? t("inbox.delete.failed_bulk_reason", { reason: err.message }) : t("inbox.delete.failed_bulk"));
    }
  };

  const handleBulkExport = () => {
    if (checked.length === 0) return;
    const targetContacts = checked.map((id) => contactById.get(id)).filter(Boolean);
    if (targetContacts.length === 0) return toast.error(t("inbox.export.no_contacts"));
    downloadCsvFile(exportContactsToCsv(targetContacts), "selected_conversations.csv");
    toast.success(t("inbox.export.contacts_done", { count: targetContacts.length }));
    setChecked([]);
  };

  const executeBulkAssign = async () => {
    if (!selectedStaffId || checked.length === 0) {
      toast.error(t("inbox.assign.pick_member"));
      return;
    }
    try {
      const allTargetDocIds = [];
      checked.forEach((cid) => {
        const c = contactById.get(cid);
        if (c?._allIds?.length) allTargetDocIds.push(...c._allIds);
        else allTargetDocIds.push(cid);
      });

      await Promise.all(
        allTargetDocIds.map((cid) =>
          updateContact(accountId, cid, {
            assigned_to: selectedStaffId,
            updated_at: new Date().toISOString()
          })
        )
      );

      const assigned = new Set(allTargetDocIds);
      setContacts((prev) => prev.map((c) => (assigned.has(c.id) ? { ...c, assigned_to: selectedStaffId } : c)));

      toast.success(t("inbox.assign.done", { count: checked.length, name: assigneeLabel(selectedStaffId, teamMembers, t("inbox.assign.team_member")) }));
      setShowAssignModal(false);
      setSelectedStaffId("");
      setChecked([]);
    } catch (err) {
      toast.error(t("inbox.assign.failed"));
    }
  };

  // Every Firestore doc behind the ticked conversations (one person can have several duplicate contact docs).
  const bulkTagContacts = () => {
    const ids = new Set();
    checked.forEach((cid) => {
      const c = contactById.get(cid);
      (c?._allIds?.length ? c._allIds : [cid]).forEach((id) => ids.add(id));
    });
    return contacts.filter((c) => ids.has(c.id));
  };

  // BulkTagModal writes to Firestore itself; this keeps the open page's copy of the contacts in step.
  /* ── Derived data ────────────────────────────── */

  // Every conversation with its read state - NOT filtered by tab / search, so the unread badge is always the real total.
  const allRows = useMemo(() => {
    const seenKeys = new Set();
    const rows = [];

    // 1. Process all canonical contacts
    canonicalContacts.forEach((c) => {
      const pKey = normalizePhoneKey(c.phone);
      const eKey = normalizeEmailKey(c.email);
      const dedupKey = pKey ? `p_${pKey}` : eKey ? `e_${eKey}` : `id_${c.id}`;

      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);

      const thread = (canonicalMessages[c.id] || []).filter((m) => m.type !== "note");
      const lastMsg = thread[thread.length - 1] || null;

      // Being open on screen does not make it read (the open conversation is no exception).
      const { unread: isUnread, unreadMessages, uncertain } = readStateOf(c);

      rows.push({
        contact: c,
        last: lastMsg,
        count: thread.length,
        isUnread,
        unreadMessages,
        uncertain,
      });
    });

    // 2. Include any messages that didn't match an existing canonical contact (synthetic entries)
    Object.keys(canonicalMessages).forEach((cid) => {
      if (contactById.has(cid)) return;

      const thread = (canonicalMessages[cid] || []).filter((m) => m.type !== "note");
      const lastMsg = thread[thread.length - 1];
      if (!lastMsg) return;

      const isIncoming = lastMsg.isIncoming || lastMsg.direction === "inbound";
      const phone = isIncoming ? (lastMsg.from_number || lastMsg.to_number) : (lastMsg.to_number || lastMsg.from_number);
      const cleanPhone = phone || (isPhoneNumber(cid) ? cid : "");
      const pKey = normalizePhoneKey(cleanPhone);
      const eKey = normalizeEmailKey(lastMsg.contact_email || (!isPhoneNumber(cid) && cid.includes("@") ? cid : ""));
      const dedupKey = pKey ? `p_${pKey}` : eKey ? `e_${eKey}` : `id_${cid}`;

      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);

      // If phone or email already matches an existing canonical contact, skip creating synthetic duplicate
      if (pKey && phoneToCanonicalMap.has(pKey)) return;
      if (eKey && emailToCanonicalMap.has(eKey)) return;

      let fName = lastMsg.contact_name || cleanPhone || "Contact";
      let lName = "";
      if (lastMsg.contact_name && lastMsg.contact_name.includes(" ")) {
        const parts = lastMsg.contact_name.trim().split(/\s+/);
        fName = parts[0] || fName;
        lName = parts.slice(1).join(" ");
      }

      const syntheticContact = sanitizeContact({
        id: cid,
        first_name: fName,
        last_name: lName,
        phone: cleanPhone,
        email: eKey ? (lastMsg.contact_email || cid) : "",
        sub_account_id: accountId,
        _allIds: [cid],
        _unsaved: true, // not a contact (or one that is still being looked up)
      });

      const { unread: isUnread, unreadMessages, uncertain } = readStateOf(syntheticContact);

      rows.push({
        contact: syntheticContact,
        last: lastMsg,
        count: thread.length,
        isUnread,
        unreadMessages,
        uncertain,
      });
    });

    return rows;
  }, [canonicalContacts, contactById, canonicalMessages, accountId, readStateOf, phoneToCanonicalMap, emailToCanonicalMap]);
  const rowById = useMemo(() => new Map(allRows.map((r) => [r.contact.id, r])), [allRows]);

  // Starred conversations (a star saved on a merged duplicate counts for the conversation).
  const starredConversations = useMemo(() => new Set(starred.map((id) => aliasToCanonicalMap.get(id) || id)), [starred, aliasToCanonicalMap]);

  // Not every conversation is loaded: a search may then also list contacts whose messages are not.
  const openEnded = largeList || inbox.hasOlder;
  const searchHitIds = useMemo(() => new Set(searchHits.map((c) => aliasToCanonicalMap.get(c.id) || c.id)), [searchHits, aliasToCanonicalMap]);
  const activeId = activeSelected?.id;

  // Filters: the VPS finds every matching conversation (paged); what it finds joins the inbox (contacts + their last
  // messages), and rows already here are checked by the same rules so live messages are filtered at once.
  const filtersOn = hasContactFilters(contactFilters);
  const filterMatches = useFilteredConversations(accountId, contactFilters, { myUid });
  useEffect(() => {
    if (!filterMatches.contacts.length) return;
    addContacts(filterMatches.contacts.map((c) => ({ sub_account_id: accountId, ...c })));
    inbox.loadTails(filterMatches.contacts.map((c) => c.id));
  }, [filterMatches.contacts, addContacts, accountId, inbox.loadTails]);
  const isMine = useCallback((assignedTo) => isAssignedTo(assignedTo, myself, teamMembers), [myself, teamMembers]);
  const { tags: accountTags } = useAccountTags(accountId);
  const filterTagNames = useMemo(() => (accountTags || []).map((t) => (typeof t === "string" ? t : t?.name)).filter(Boolean), [accountTags]);
  const filterChips = useMemo(() => contactFilterChips(contactFilters, { members: teamMembers }), [contactFilters, teamMembers]);

  // SLA, last manual message and last outbound type of the newest conversations (VPS; nothing otherwise).
  const summaryRows = useMemo(() => allRows.filter((r) => r.last).sort((a, b) => (b.last?.timestamp || 0) - (a.last?.timestamp || 0)).slice(0, 400), [allRows]);
  const inboxSummaries = useInboxSummaries(accountId, summaryRows);
  const inboxViews = useInboxViews(accountId);
  const selectInboxView = useCallback((id, view) => {
    setInboxViewId(id);
    if (id === "followed") { setContactFilters(FOLLOWED_VIEW_FILTERS); return; }
    const c = view?.config || {};
    setContactFilters(c.filters || emptyContactFilters());
    setSortBy(c.sort || "latest");
    setChannelFilter(c.channel || "all");
    if (c.rail) setRailFilter(c.rail);
    if (c.tab) setInboxTab(c.tab);
  }, [setInboxTab]);

  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = allRows.filter((r) => {
      // Owners are uids; legacy email / name owners still count as "mine".
      if (railFilter === "mine" && !isAssignedTo(r.contact.assigned_to, myself, teamMembers)) return false;
      if (railFilter === "unassigned" && r.contact.assigned_to) return false;
      // Waiting on us = the customer had the last word (an answered inbound call is not; a missed call is).
      if (railFilter === "unanswered" && messageRole(r.last) !== "customer") return false;
      if (railFilter === "internal") {
        const allThread = canonicalMessages[r.contact.id] || [];
        if (!allThread.some((m) => m.type === "note")) return false;
      }
      if (!threadMatchesChannelFilter(canonicalMessages[r.contact.id], channelFilter)) return false;
      if (filtersOn) {
        const ids = r.contact._allIds?.length ? r.contact._allIds : [r.contact.id];
        const foundByServer = filterMatches.keys && ids.some((id) => filterMatches.keys.has(id));
        if (!foundByServer && !matchesContactFilters(r.contact, r.last, contactFilters, { myUid, isMine, thread: canonicalMessages[r.contact.id], summary: inboxSummaries.summaryOf(r.contact.id), sla: inboxSummaries.slaOf(r.contact.id) })) return false;
      }

      if (term && !searchHitIds.has(r.contact.id)) {
        const corpus = `${r.contact.first_name || ""} ${r.contact.last_name || ""} ${r.contact.phone || ""} ${r.contact.email || ""} ${r.contact.company || ""} ${r.contact.business_name || ""}`.toLowerCase();
        if (!corpus.includes(term) && !(canonicalMessages[r.contact.id] || []).some((m) => String(m.text || "").toLowerCase().includes(term))) return false;
      }

      // Unread means unread: opening a conversation keeps it here; it leaves this list when it is marked read (or
      // replied to), while its chat stays open on the right.
      if (inboxTab === "Unread") return r.isUnread;
      if (inboxTab === "Recent") return r.count > 0 || (term && openEnded);
      if (inboxTab === "Starred") return starredConversations.has(r.contact.id);
      // All: every contact - in a large sub-account only the conversations (and what is searched for or open).
      return !largeList || term || (canonicalMessages[r.contact.id] || []).length > 0 || r.contact.id === activeId;
    });

    const newest = (a, b) => (b.last?.timestamp || 0) - (a.last?.timestamp || 0);
    if (sortBy === "oldest") {
      return filtered.sort((a, b) => (a.last?.timestamp || 0) - (b.last?.timestamp || 0));
    }
    // "Latest / Oldest - Manual Messages": the newest message a person wrote (server summary; else the last message).
    if (sortBy === "manual_latest" || sortBy === "manual_oldest") {
      const manual = (r) => {
        const v = inboxSummaries.summaryOf(r.contact.id)?.last_manual_at;
        return v ? Date.parse(v) : r.last?.timestamp || 0;
      };
      const dir = sortBy === "manual_latest" ? -1 : 1;
      return filtered.sort((a, b) => dir * (manual(a) - manual(b)));
    }
    if (SLA_SORTS.includes(sortBy)) return filtered.sort(slaCompare(sortBy, (r) => inboxSummaries.slaOf(r.contact.id), newest));
    if (sortBy === "unread_first") {
      return filtered.sort((a, b) => {
        if (a.isUnread && !b.isUnread) return -1;
        if (!a.isUnread && b.isUnread) return 1;
        return (b.last?.timestamp || 0) - (a.last?.timestamp || 0);
      });
    }
    return filtered.sort((a, b) => (b.last?.timestamp || 0) - (a.last?.timestamp || 0));
  }, [allRows, inboxTab, starredConversations, railFilter, channelFilter, sortBy, search, searchHitIds, openEnded, largeList, activeId, myself, teamMembers, canonicalMessages, filtersOn, filterMatches.keys, contactFilters, myUid, isMine, inboxSummaries.summaryOf, inboxSummaries.slaOf]);

  // The last messages of conversations that need them: whether an older customer message is unread (see readStateOf),
  // and what a starred conversation from before everything that is loaded last said.
  const { loadTails, floorMs } = inbox;
  useEffect(() => {
    if (!floorMs) return;
    const ids = [];
    for (const r of allRows) {
      if (r.uncertain || (!r.last && inboxTab === "Starred" && starredConversations.has(r.contact.id))) ids.push(...recordIdsOf(r.contact));
    }
    if (ids.length) loadTails(ids);
  }, [allRows, floorMs, inboxTab, starredConversations, recordIdsOf, loadTails]);

  const unreadCount = useMemo(() => countUnreadConversations(allRows), [allRows]);

  // The unread total in the browser tab title, like GoHighLevel: "(3) Conversations".
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const base = document.title.replace(/^\(\d+\+?\)\s*/, "");
    document.title = unreadCount > 0 ? `(${unreadCount > 99 ? "99+" : unreadCount}) ${base}` : base;
    return () => { document.title = base; };
  }, [unreadCount]);

  /** Marks every unread conversation read (the Unread tab's "Mark all as read"). */
  const handleMarkAllRead = async () => {
    const ids = allRows.filter((r) => r.isUnread).map((r) => r.contact.id);
    if (ids.length === 0) return;
    const failed = await markConversationsAsRead(ids);
    const label = conversationsText(ids.length);
    if (failed) toast.warning(t("inbox.read.read_partial", { conversations: label, count: failed }));
    else toast.success(t("inbox.read.read_done", { conversations: label }));
  };

  // Is the conversation open right now unread? Opening it does not change that; the header offers "Mark as read".
  const activeIsUnread = Boolean(activeSelected && rowById.get(activeSelected.id)?.isUnread);

  /** Sets one conversation read or unread (does nothing when it already is). */
  const setConversationRead = async (contactId, read) => {
    const { canonId } = idsForConversation(contactId);
    const isUnread = Boolean(rowById.get(canonId)?.isUnread);
    if (read && isUnread) {
      // The open conversation: move on to the next unread one in the list as shown (below, else above).
      const next = canonId === activeSelected?.id ? nextUnreadRow(items, canonId) : null;
      const failed = await markConversationAsRead(canonId);
      if (next) openConversation(next.contact);
      if (failed) toast.warning(t("inbox.read.read_local_single"));
      else toast.success(t("inbox.read.read_single"));
    } else if (!read && !isUnread) {
      await markConversationAsUnread(canonId);
    }
  };

  /** The manual choice: read -> unread or unread -> read, for one conversation. */
  const toggleConversationRead = (contactId) => {
    const { canonId } = idsForConversation(contactId);
    return setConversationRead(canonId, Boolean(rowById.get(canonId)?.isUnread));
  };

  // Keyboard: Shift+I marks the open conversation read, Shift+U unread (Gmail style; never while typing, see
  // readShortcut). Only on the inbox, not from inside a popover / menu, and not while a modal dialog covers the page.
  const readShortcutHandler = useRef(null);
  readShortcutHandler.current = (action) => {
    if (activeSelected) setConversationRead(activeSelected.id, action === "read");
  };
  useEffect(() => {
    if (currentView !== "Conversations") return undefined;
    const onKeyDown = (e) => {
      const action = readShortcut(e);
      if (!action) return;
      if (e.target?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      if (document.querySelector('[aria-modal="true"], [role="alertdialog"], [data-confirm-host]') || document.body?.style?.pointerEvents === "none") return;
      e.preventDefault();
      readShortcutHandler.current?.(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentView]);

  // Real Contact records behind the ticked rows (a number that texted in but was never saved has no record).
  const bulkSelection = useMemo(
    () => selectionToContacts(checked, canonicalContacts, contacts),
    [checked, canonicalContacts, contacts]
  );

  // Conversations whose latest customer message asks the same thing, e.g. "What is the franchise?"
  // Worked out a moment after the list last changed, not on every message that comes in.
  const [questionGroups, setQuestionGroups] = useState([]);
  useEffect(() => {
    const timer = setTimeout(
      () => setQuestionGroups(inboxTab === "Starred" ? [] : groupSimilarMessages(items.slice(0, GROUP_ROWS), canonicalMessages)),
      300
    );
    return () => clearTimeout(timer);
  }, [items, canonicalMessages, inboxTab]);

  /** `what`: "sms" | "email" | "workflow" (which bulk action, for the message). */
  const openBulkChannel = (setter, what) => {
    if (bulkSelection.contacts.length === 0) {
      toast.error(t(`inbox.bulk_channel.none_saved_${what}`));
      return;
    }
    if (bulkSelection.unsaved.length > 0) {
      toast.info(t("inbox.bulk_channel.unsaved_left_out", { count: bulkSelection.unsaved.length }));
    }
    setter(true);
  };

  const selectQuestionGroup = (group) => {
    setChecked(group.contactIds);
    setShowGroups(false);
    toast.success(t("inbox.groups.selected", { count: group.size, label: group.label }));
  };

  /** Stars a conversation, or takes the star off every merged contact doc it was saved on. */
  const setStar = async (id, on) => {
    if (on) return writeConversationStar(accountId, id, convStates[id], true);
    const { ids } = idsForConversation(id);
    const results = await Promise.all(ids.filter((x) => starred.includes(x)).map((x) => writeConversationStar(accountId, x, convStates[x], false)));
    return results.every(Boolean);
  };

  const toggleStar = async (id) => {
    const ok = await setStar(id, !starredConversations.has(id));
    if (!ok) toast.error(t("inbox.star.failed"));
  };

  // Handle contact updates from the context panel
  const handleContactUpdated = useCallback((updatedContact) => {
    if (!updatedContact?.id) return;
    setContacts(prev => prev.map(c => c.id === updatedContact.id ? { ...c, ...updatedContact } : c));
    if (activeSelected?.id === updatedContact.id || (Array.isArray(activeSelected?._allIds) && activeSelected._allIds.includes(updatedContact.id))) {
      setSelected(prev => ({ ...prev, ...updatedContact }));
    }
  }, [activeSelected]);

  // Auto-select the first recent conversation on initial load if none selected (it stays unread, like any opened one)
  useEffect(() => {
    if (!hasAutoSelected.current && !selected && items.length > 0 && book.ready && !deepLinkWaiting) {
      hasAutoSelected.current = true;
      setSelected(items[0].contact);
    }
  }, [items, selected, book.ready, deepLinkWaiting]);

  // If selected is a synthetic contact or phone alias, upgrade to real canonical contact once contacts load
  useEffect(() => {
    const match = findCanonical(selected);
    if (match && (match.id !== selected.id || (!selected.email && match.email) || (!selected.phone && match.phone))) setSelected(match);
  }, [findCanonical, selected]);

  const loadOlderConversations = async () => {
    if (!(await inbox.loadOlder())) toast.error(t("inbox.list.load_older_failed"));
  };

  /* ═══ RENDER ═══════════════════════════════════ */

  // The three panes, shared by the desktop layout (side by side, resizable) and the phone layout (one at a time).
  const inboxListEl = (
    <InboxList
      className="w-full lg:w-full flex-1 border-r-0 h-full"
      search={search}
      setSearch={setSearch}
      items={items}
      selectedId={activeSelected?.id}
      onSelect={openConversation}
      tab={inboxTab}
      setTab={setInboxTab}
      filterCount={countContactFilters(contactFilters)}
      filterChips={filterChips}
      onOpenFilters={() => setShowFilters(true)}
      onClearFilter={(chip) => setContactFilters(chip.clear)}
      onClearFilters={() => setContactFilters(emptyContactFilters())}
      filterSearching={filtersOn && filterMatches.loading}
      filterHasMore={filtersOn && filterMatches.hasMore}
      onLoadMoreMatches={filterMatches.loadMore}
      channelFilter={channelFilter}
      setChannelFilter={setChannelFilter}
      sortBy={sortBy}
      setSortBy={setSortBy}
      slaOf={inboxSummaries.enabled ? inboxSummaries.slaOf : undefined}
      slaNow={inboxSummaries.now}
      onDismissSla={inboxSummaries.canDismiss ? (id) => inboxSummaries.dismiss(id).catch((err) => toast.error(err?.message || t("inbox.sla.dismiss_failed"))) : undefined}
      slaSorts={inboxSummaries.enabled}
      manualSorts={inboxViews.available}
      viewsMenu={inboxViews.available ? (
        <InboxViewsMenu
          views={inboxViews.views}
          value={inboxViewId}
          onSelect={selectInboxView}
          onCreate={inboxViews.create}
          onDelete={inboxViews.remove}
          currentConfig={() => ({ rail: railFilter, tab: inboxTab, channel: channelFilter, sort: sortBy, filters: contactFilters })}
        />
      ) : null}
      checked={checked}
      onToggleCheck={(id) =>
        setChecked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
      }
      onToggleCheckAll={() =>
        setChecked((c) => (c.length === items.length ? [] : items.map((i) => i.contact.id)))
      }
      starred={starredConversations}
      onToggleStar={toggleStar}
      unreadCount={unreadCount}
      loading={!inbox.loaded}
      failed={Boolean(inbox.error)}
      searching={searching}
      hasOlder={inbox.hasOlder}
      loadingOlder={inbox.loadingOlder}
      onLoadOlder={loadOlderConversations}
      onToggleRead={toggleConversationRead}
      onBulkMarkRead={handleBulkMarkRead}
      onBulkMarkUnread={handleBulkMarkUnread}
      onMarkAllRead={handleMarkAllRead}
      onBulkSms={() => openBulkChannel(setShowBulkSms, "sms")}
      onBulkEmail={() => openBulkChannel(setShowBulkEmail, "email")}
      onBulkWorkflow={() => openBulkChannel(setShowBulkWorkflow, "workflow")}
      onOpenGroups={() => setShowGroups(true)}
      groupCount={questionGroups.length}
      onBulkStar={handleBulkStar}
      onBulkDelete={handleBulkDelete}
      onBulkExport={handleBulkExport}
      onBulkAssign={() => setShowAssignModal(true)}
      onBulkAddTag={() => setShowTagModal(true)}
      onClearSelection={() => setChecked([])}
    />
  );
  const chatThreadEl = (
    <ChatThread
      contact={activeSelected}
      messages={shownMessages}
      loadingMessages={openThread.loading}
      hasOlder={openThread.hasOlder}
      onLoadOlder={openThread.loadOlder}
      message={message}
      setMessage={setMessage}
      onSend={sendMessage}
      onSchedule={scheduleMessage}
      onRetry={retryMessage}
      attachments={attachments}
      setAttachments={setAttachments}
      focusKey={composerFocusKey}
      sending={msgSending}
      error={msgError}
      starred={activeSelected ? starredConversations.has(activeSelected.id) : false}
      onToggleStar={() => activeSelected && toggleStar(activeSelected.id)}
      isUnread={activeIsUnread}
      onToggleRead={() => activeSelected && toggleConversationRead(activeSelected.id)}
      onOpenContact={() => activeSelected && navigate(`/account/${accountId}/contacts/${activeSelected.id}`)}
      // The contact page opens on its Activity timeline; a merged duplicate's message opens that contact.
      onViewActivity={(m) => {
        const cid = (typeof m?.contact_id === "string" && m.contact_id) || activeSelected?.id;
        if (cid) navigate(`/account/${accountId}/contacts/${cid}`);
      }}
      onCall={() => {
        if (activeSelected?.phone) {
          requestDialer(activeSelected.phone, true);
        } else {
          toast.error(t("thread.send.errors.no_phone_call"));
        }
      }}
      onDelete={deleteConversation}
      channel={channel}
      setChannel={setChannel}
      chatChannels={chatChannels}
      phoneNumbers={phoneNumbers}
      selectedNumber={selectedNumber}
      setSelectedNumber={setSelectedNumber}
      defaultNumber={defaultNumber}
      conversationNumber={conversationNumber}
      smsOff={smsOff}
      phoneOff={phoneOff}
      emailSubject={emailSubject}
      setEmailSubject={setEmailSubject}
      snippets={snippetsList}
      showContextPanel={showContextPanel}
      onToggleContextPanel={toggleContextPanel}
      accountId={accountId}
      onOpenBusinessTab={() => {
        if (!showContextPanel) {
          setShowContextPanel(true);
          localStorage.setItem("nirantar_context_panel", "true");
        }
        setRailView("associations");
      }}
      staffList={staffList}
      currentUser={user || auth.currentUser}
      mailboxProvider={mailboxProvider}
      onMailboxProviderChange={setMailboxProvider}
    />
  );
  const contextPanelEl = activeSelected ? (
    <ConversationContextPanel
      contact={activeSelected}
      accountId={accountId}
      conversationId={activeSelected.id}
      view={railView}
      onViewChange={setRailView}
      onContactUpdated={handleContactUpdated}
      onClose={toggleContextPanel}
      visible={showContextPanel}
      allContacts={canonicalContacts}
      contactsComplete={!largeList}
      onContactsFound={addContacts}
      teamMembers={teamMembers}
      currentUser={user || auth.currentUser}
      onDelete={deleteConversation}
      contactHref={`/account/${accountId}/contacts/${activeSelected.id}`}
      onSelectContact={openConversation}
      onCall={() => {
        if (activeSelected?.phone) requestDialer(activeSelected.phone, true);
        else toast.error(t("thread.send.errors.no_phone_short"));
      }}
      onEmail={() => {
        setChannel("Email");
        setComposerFocusKey((k) => k + 1);
      }}
      onSms={() => {
        setChannel("SMS");
        setComposerFocusKey((k) => k + 1);
      }}
      chatChannels={chatChannels}
      onReplyOn={(composerChannel) => {
        setChannel(composerChannel);
        setComposerFocusKey((k) => k + 1);
      }}
    />
  ) : null;

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex flex-col h-full min-h-0 bg-canvas overflow-hidden">
        {/* Page header: title, section tabs, primary action */}
        <header className={cn("flex flex-shrink-0 items-end justify-between border-b border-line bg-canvas pt-3 select-none", phone ? "gap-2 px-3" : "gap-4 px-5")}>
          <div className={cn("flex min-w-0 items-end", phone ? "gap-3" : "gap-5")}>
            <h1 className="flex h-9 items-center text-[15px] font-semibold tracking-[-0.01em] text-ink">{t("inbox.page_title")}</h1>
            <PageTabs
              size="sm"
              className="min-w-0 border-b-0"
              value={currentView}
              onChange={(key) => (key === "Power Dialer" ? navigate(`/account/${accountId}/power-dialer`) : setCurrentView(key))}
              items={horizontalNavItems.filter(({ key }) => key !== "Group Messages" || groups.enabled || groups.threads.length > 0 || currentView === key).map(({ key, id }) => ({
                key,
                label: t(`inbox.views.${id}`),
                count: key === "Conversations" && unreadCount > 0 ? unreadCount : key === "Team Chat" && team.unread > 0 ? team.unread : key === "Group Messages" && groups.unread > 0 ? groups.unread : null,
              }))}
            />
          </div>
          {currentView === "Conversations" && (phone ? (
            <Button size="icon" className="mb-1 h-10 w-10 shrink-0" aria-label={t("inbox.new_conversation.button")} title={t("inbox.new_conversation.button")} onClick={() => setShowNew(true)}>
              <Plus aria-hidden="true" />
            </Button>
          ) : (
            <Button size="sm" className="mb-1 shrink-0" onClick={() => setShowNew(true)}>
              <Plus aria-hidden="true" />
              {t("inbox.new_conversation.button")}
            </Button>
          ))}
        </header>

        {/* Main Body View */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {currentView === "Conversations" && phone ? (
            // Phone: the list, or the open conversation (Back returns to the list); Details opens as a sheet below.
            activeSelected && phonePane !== "list" ? (
              <div data-phone-pane="thread" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {React.cloneElement(chatThreadEl, {
                  compact: true,
                  onBack: phoneBack,
                  showContextPanel: false,
                  onToggleContextPanel: () => goPhonePane("details"),
                  onOpenBusinessTab: () => { setRailView("associations"); goPhonePane("details"); },
                })}
              </div>
            ) : (
              <div data-phone-pane="list" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <ConversationRail
                  touch
                  filter={railFilter}
                  setFilter={setRailFilter}
                  onNew={() => setShowNew(true)}
                  onExport={() => {
                    const targets = items.map((i) => i.contact);
                    if (targets.length === 0) return toast.error(t("inbox.export.nothing"));
                    downloadCsvFile(exportContactsToCsv(targets), "conversations.csv");
                    toast.success(t("inbox.export.conversations_done", { count: targets.length }));
                  }}
                />
                {React.cloneElement(inboxListEl, { className: "conv-touch h-full w-full min-w-0 flex-1 border-r-0" })}
              </div>
            )
          ) : currentView === "Conversations" ? (
            <>
              {/* Left Action Rail */}
              <ConversationRail
                filter={railFilter}
                setFilter={setRailFilter}
                onNew={() => setShowNew(true)}
                onExport={() => {
                  const targets = items.map((i) => i.contact);
                  if (targets.length === 0) return toast.error(t("inbox.export.nothing"));
                  downloadCsvFile(exportContactsToCsv(targets), "conversations.csv");
                  toast.success(t("inbox.export.conversations_done", { count: targets.length }));
                }}
              />

              {/* Center Resizable Layout (Inbox, Chat Thread, Right Context Panel) */}
              <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* The column widths are remembered per user (the right panel's too). */}
              <ResizablePanelGroup
                direction="horizontal"
                autoSaveId={`conversations-layout:${myUid || "anon"}`}
                className="flex-1 overflow-hidden min-h-0"
              >
                {/* Center Inbox List */}
                <ResizablePanel id="conv-inbox" order={1} defaultSize={26} minSize={15} maxSize={45} className="h-full min-h-0 flex flex-col overflow-hidden">
                  {inboxListEl}
                </ResizablePanel>

                <ResizableHandle withHandle />

                {/* Chat Thread */}
                <ResizablePanel id="conv-thread" order={2} defaultSize={showContextPanel && activeSelected && !narrowLayout ? 48 : 74} minSize={25} className="h-full min-h-0 flex flex-col overflow-hidden">
                  {chatThreadEl}
                </ResizablePanel>

                {/* Right Context Panel (GoHighLevel-style) */}
                {showContextPanel && activeSelected && !narrowLayout && (
                  <>
                    <ResizableHandle withHandle />
                    <ResizablePanel id="conv-side-panel" order={3} defaultSize={26} minSize={18} maxSize={45} className="h-full min-h-0 flex flex-col overflow-hidden">
                      {contextPanelEl}
                    </ResizablePanel>
                  </>
                )}
              </ResizablePanelGroup>
              {activeSelected && <RightRail view={railView} open={showContextPanel} onPick={pickRailView} />}
              </div>
            </>
          ) : currentView === "Team Chat" ? (
            <TeamChatView accountId={accountId} myUid={myUid} members={assignees} team={team} openId={teamChatId} onOpen={setTeamChatId} phone={phone} />
          ) : currentView === "Group Messages" ? (
            <GroupMessagesView accountId={accountId} myUid={myUid} groups={groups} openId={groupId} onOpen={setGroupId} phone={phone} contacts={largeList ? book.recent : canonicalContacts} adding={showNewGroup} onAdding={setShowNewGroup} />
          ) : currentView === "Business" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-canvas">
              <ConversationsBusinessView
                accountId={accountId}
                contacts={canonicalContacts}
                contactsComplete={!largeList}
                onContactsFound={addContacts}
                messages={canonicalMessages}
                unreadOf={(cid) => readStateOf(contactById.get(cid) || { id: cid }).unreadMessages}
                onSelectContact={(c) => {
                  openConversation(c);
                  setCurrentView("Conversations");
                }}
                onContactUpdated={handleContactUpdated}
                onRefresh={book.reload}
              />
            </div>
          ) : currentView === "Manual Actions" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-canvas">
              <ManualActionsView
                accountId={accountId}
                onOpenContact={async (id) => {
                  // "Let's Start" > Open conversation: the contact's thread in the inbox
                  const c = contactById.get(id) || (await getContactsByIds(accountId, [id]).catch(() => new Map())).get(id);
                  if (!c) { toast.error(t("tools.manual.queue.contact_missing")); return; }
                  setCurrentView("Conversations");
                  openConversation({ sub_account_id: accountId, ...c });
                }}
              />
            </div>
          ) : currentView === "Snippets" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-canvas">
              <SnippetsView accountId={accountId} />
            </div>
          ) : currentView === "Trigger Links" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-canvas">
              <TriggerLinksView accountId={accountId} />
            </div>
          ) : currentView === "Analytics" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-canvas">
              <ConversationsAnalyticsView
                accountId={accountId}
                contacts={canonicalContacts}
                totalContacts={largeList ? book.total : canonicalContacts.length}
                messages={canonicalMessages}
                partial={inbox.hasOlder}
                members={teamMembers}
              />
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto min-h-0 bg-canvas">
              <ConversationSettingsView
                accountId={accountId}
                numbers={phoneNumbers}
                markReadOnOpen={conversationPrefs.mark_read_on_open}
                onMarkReadOnOpenChange={(on) => saveConversationPrefs(myUid, { ...conversationPrefs, mark_read_on_open: on })}
              />
            </div>
          )}
        </div>

        {/* Narrow screens (not phones): the right panel opens as a drawer over the thread; the rail stays beside it. */}
        {!phone && narrowLayout && (
          <Sheet open={currentView === "Conversations" && showContextPanel && Boolean(contextPanelEl)} onOpenChange={(open) => { if (!open) toggleContextPanel(); }}>
            <SheetContent side="right" data-pane="details-drawer" className="flex w-[min(420px,92vw)] flex-col gap-0 bg-canvas p-0 sm:max-w-none [&>button.absolute]:hidden">
              <SheetTitle className="sr-only">{t("inbox.details.title")}</SheetTitle>
              <SheetDescription className="sr-only">{t("inbox.details.description")}</SheetDescription>
              {contextPanelEl ? React.cloneElement(contextPanelEl, { showRail: true }) : null}
            </SheetContent>
          </Sheet>
        )}

        {/* Phone: the Details panel as a full-height sheet over the conversation (Back / swipe-close returns to it) */}
        {phone && (
          <Sheet open={currentView === "Conversations" && phonePane === "details" && Boolean(contextPanelEl)} onOpenChange={(open) => { if (!open) phoneBack(); }}>
            <SheetContent side="right" data-phone-pane="details" className="conv-touch flex w-full flex-col gap-0 border-l-0 bg-canvas p-0 sm:max-w-none [&>button.absolute]:hidden">
              <SheetTitle className="sr-only">{t("inbox.details.title")}</SheetTitle>
              <SheetDescription className="sr-only">{t("inbox.details.description")}</SheetDescription>
              {contextPanelEl ? React.cloneElement(contextPanelEl, {
                onClose: phoneBack,
                visible: true,
                showRail: true,
                onEmail: () => { setChannel("Email"); setComposerFocusKey((k) => k + 1); phoneBack(); },
                onSms: () => { setChannel("SMS"); setComposerFocusKey((k) => k + 1); phoneBack(); },
                onReplyOn: (composerChannel) => { setChannel(composerChannel); setComposerFocusKey((k) => k + 1); phoneBack(); },
              }) : null}
            </SheetContent>
          </Sheet>
        )}

        {/* MODAL 1: New Conversation */}
        {showNew && (
          <NewConversationModal
            accountId={accountId}
            contacts={largeList ? book.recent : canonicalContacts}
            contactsComplete={!largeList}
            onPick={openConversation}
            onNewGroup={groups.enabled ? () => { setShowNew(false); setCurrentView("Group Messages"); setShowNewGroup(true); } : null}
            onClose={() => setShowNew(false)}
          />
        )}

        {/* Bulk SMS / Email / Workflow / question groups (reuse the Contacts bulk dialogs) */}
        <BulkSmsModal
          open={showBulkSms}
          onClose={() => setShowBulkSms(false)}
          selectedContacts={bulkSelection.contacts}
          accountId={accountId}
          onViewActions={() => navigate(`/account/${accountId}/contacts?tab=Bulk Actions`)}
          onComplete={() => setChecked([])}
        />
        <BulkEmailModal
          open={showBulkEmail}
          onClose={() => setShowBulkEmail(false)}
          selectedContacts={bulkSelection.contacts}
          accountId={accountId}
          onViewActions={() => navigate(`/account/${accountId}/contacts?tab=Bulk Actions`)}
          onComplete={() => setChecked([])}
        />
        <BulkWorkflowModal
          open={showBulkWorkflow}
          onClose={() => setShowBulkWorkflow(false)}
          accountId={accountId}
          contacts={bulkSelection.contacts}
          unsavedCount={bulkSelection.unsaved.length}
          onComplete={() => setChecked([])}
        />
        <SimilarMessagesModal
          open={showGroups}
          onClose={() => setShowGroups(false)}
          groups={questionGroups}
          onSelectGroup={selectQuestionGroup}
        />
        <ConversationFiltersDrawer
          open={showFilters}
          onOpenChange={setShowFilters}
          value={contactFilters}
          onApply={setContactFilters}
          tags={filterTagNames}
          members={teamMembers}
        />

        {/* MODAL 2: Bulk Assign Staff */}
        {/* own close button in the header, so the built-in corner X (last child) is hidden */}
        <Dialog open={showAssignModal} onOpenChange={setShowAssignModal}>
            <DialogContent aria-describedby={undefined} className="block bg-surface-1 border border-line-2 rounded-xl sm:rounded-xl p-5 w-[calc(100%-2rem)] max-w-sm shadow-2xl space-y-4 [&>button:last-child]:hidden">
              <div className="flex items-center justify-between">
                <DialogTitle className="text-[15px] font-semibold leading-normal tracking-normal text-ink">{t("inbox.assign.title")}</DialogTitle>
                <button aria-label={t("common:actions.close")}
                  onClick={() => setShowAssignModal(false)}
                  className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink"
                >
                  <X aria-hidden="true" className="w-4 h-4" />
                </button>
              </div>

              <label htmlFor="assign-staff-select" className="block text-[13px] text-ink-3">
                {t("inbox.assign.description", { count: checked.length })}
              </label>

              <select
                id="assign-staff-select"
                value={selectedStaffId}
                onChange={(e) => setSelectedStaffId(e.target.value)}
                className="h-9 w-full bg-surface-2 border border-line-2 rounded-lg px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <option value="">{t("inbox.assign.placeholder")}</option>
                {assignChoices.map((s) => (
                  <option key={s.id || s.uid} value={s.id || s.uid}>
                    {s.name || s.email} ({s.role || t("inbox.assign.staff_role")})
                  </option>
                ))}
                {myself?.uid && !assignChoices.some((s) => (s.id || s.uid) === myself.uid) && (
                  <option value={myself.uid}>{t("inbox.assign.myself", { who: myself.email || myself.uid })}</option>
                )}
              </select>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button type="button" size="sm" variant="outline" onClick={() => setShowAssignModal(false)}>
                  {t("common:actions.cancel")}
                </Button>
                <Button type="button" size="sm" onClick={executeBulkAssign}>
                  {t("inbox.bulk.assign_staff")}
                </Button>
              </div>
            </DialogContent>
        </Dialog>

        {/* Bulk Add Tag: the same tag picker the Contacts page uses (existing tags with colours, case-insensitive, version snapshot) */}
        <BulkTagModal
          open={showTagModal}
          onClose={() => setShowTagModal(false)}
          selectedCount={checked.length}
          selectedContacts={showTagModal ? bulkTagContacts() : []}
          accountId={accountId}
          onApplied={(ids, _tags, merge) => setContacts((prev) => prev.map((c) => (ids.includes(c.id) ? { ...c, tags: merge(c.tags) } : c)))}
          onComplete={() => setChecked([])}
        />
      </div>
    </TooltipProvider>
  );
}