import React, { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import {
  MessageSquare,
  Zap,
  FileText,
  Link2,
  BarChart3,
  Settings,
  Tag,
  X,
  UserCheck,
  Building2
} from "lucide-react";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  TooltipProvider,
} from "@/components/ui/tooltip";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import InboxList from "@/components/conversations/InboxList";
import ChatThread from "@/components/conversations/ChatThread";
import ConversationRail from "@/components/conversations/ConversationRail";
import ConversationContextPanel from "@/components/conversations/ConversationContextPanel";
import NewConversationModal from "@/components/conversations/NewConversationModal";
import { formatCallDuration } from "@/lib/callUtils";
import ManualActionsView from "@/components/conversations/ManualActionsView";
import SnippetsView from "@/components/conversations/SnippetsView";
import TriggerLinksView from "@/components/conversations/TriggerLinksView";
import ConversationsAnalyticsView from "@/components/conversations/ConversationsAnalyticsView";
import ConversationSettingsView from "@/components/conversations/ConversationSettingsView";
import ConversationsBusinessView from "@/components/conversations/ConversationsBusinessView";
import { exportContactsToCsv, downloadCsvFile } from "@/utils/csvHelper";
import { requestDialer } from "@/lib/dialerStore";
import { sendEmail } from "@/lib/emailService";
import { sendSmsMessage } from "@/lib/smsService";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  deleteDoc,
  updateDoc,
  addDoc,
  onSnapshot
} from "firebase/firestore";
import { db, auth } from "@/lib/firebase";

/* ── Firestore helpers ─────────────────────────── */

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};

const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};

const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

/* ── Activity → Message mapper ─────────────────── */

function activityToMessage(a) {
  const isIncoming = a.direction === "inbound" || a.title?.includes("Received") || a.title?.includes("Inbound");
  let text = a.description;
  if (a.type === "call") {
    const rawDur = a.duration_seconds ?? a.duration;
    if ((!text || text.includes("0m 0s") || text.includes("00 Min 00 Sec")) && rawDur != null && rawDur > 0) {
      text = `Duration: ${formatCallDuration(rawDur)}. Status: ${a.status || "completed"}.`;
    } else if (!text && rawDur != null) {
      text = `Duration: ${formatCallDuration(rawDur)}. Status: ${a.status || "completed"}.`;
    } else if (!text) {
      text = `Voice Call (${a.status || "completed"})`;
    }
  }

  // Extract disposition & notes from description for call activities
  let disposition = "";
  let callNotes = "";
  if (a.type === "call" && a.description) {
    const dispMatch = a.description.match(/Disposition:\s*([^.]+)/i);
    if (dispMatch) disposition = dispMatch[1].trim();
    const notesMatch = a.description.match(/Notes:\s*(.+)/i);
    if (notesMatch) callNotes = notesMatch[1].trim();
  }

  return {
    id: a.id,
    text,
    content: text,
    title: a.title,
    type: a.type,
    direction: a.direction || (isIncoming ? "inbound" : "outbound"),
    isIncoming,
    from: a.type === "note" ? "team" : isIncoming ? "contact" : "me",
    read: Boolean(a.read === true || a.status === "read"),
    contact_name: a.contact_name || "",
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
    provider_sid: a.provider_sid || "",
    time: new Date(a.created_date || a.timestamp || Date.now()).toLocaleString(),
    rawDate: a.created_date || a.timestamp,
    status: a.status || "delivered",
    timestamp: new Date(a.created_date || a.timestamp || Date.now()).getTime(),
    visibility: a.visibility || "public",
  };
}

/* ── Horizontal nav items ──────────────────────── */

const horizontalNavItems = [
  { key: "Conversations", label: "Conversations Inbox", icon: MessageSquare },
  { key: "Business", label: "Business Accounts", icon: Building2 },
  { key: "Manual Actions", label: "Manual Actions Queue", icon: Zap },
  { key: "Snippets", label: "Snippet Templates", icon: FileText },
  { key: "Trigger Links", label: "Trigger Links", icon: Link2 },
  { key: "Analytics", label: "Conversations Analytics", icon: BarChart3 },
  { key: "Settings", label: "Phone & Dispatch Settings", icon: Settings },
];

/* ── STARRED persistence helpers ───────────────── */

function loadStarred(accountId) {
  try {
    const raw = localStorage.getItem(`nirantar_starred_${accountId}`);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveStarred(accountId, starred) {
  try {
    localStorage.setItem(`nirantar_starred_${accountId}`, JSON.stringify(starred));
  } catch { /* ignore */ }
}

/* ── READ RECEIPTS persistence helpers ─────────── */

function loadReadReceipts(accountId) {
  try {
    const raw = localStorage.getItem(`nirantar_read_receipts_${accountId}`);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

function saveReadReceipts(accountId, receipts) {
  try {
    localStorage.setItem(`nirantar_read_receipts_${accountId}`, JSON.stringify(receipts));
  } catch { /* ignore */ }
}

/* ── CONTEXT PANEL persistence ─────────────────── */

function loadContextPanelVisible() {
  try {
    const raw = localStorage.getItem("nirantar_context_panel");
    return raw !== "false";
  } catch { return true; }
}

/* ═══════════════════════════════════════════════════
   MAIN COMPONENT
   ═══════════════════════════════════════════════════ */

export default function Conversations() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const { numbers: phoneNumbers, defaultNumber } = useTwilioNumbers(accountId);
  const [selectedNumber, setSelectedNumber] = useState("");

  useEffect(() => {
    if (!selectedNumber && (phoneNumbers.length > 0 || defaultNumber)) {
      setSelectedNumber(phoneNumbers[0] || defaultNumber || "");
    }
  }, [phoneNumbers, defaultNumber, selectedNumber]);

  const [contacts, setContacts] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [snippetsList, setSnippetsList] = useState([]);
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState({});
  const [msgSending, setMsgSending] = useState(false);
  const [msgError, setMsgError] = useState("");
  const [channel, setChannel] = useState("SMS");
  const [emailSubject, setEmailSubject] = useState("");
  const [mailboxProvider, setMailboxProvider] = useState(null);

  const [currentView, setCurrentView] = useState("Conversations");
  const [inboxTab, setInboxTab] = useState("Recent");
  const [checked, setChecked] = useState([]);
  const [starred, setStarred] = useState(() => loadStarred(accountId));
  const [readReceipts, setReadReceipts] = useState(() => loadReadReceipts(accountId));
  const [railFilter, setRailFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [user, setUser] = useState(null);

  // Context panel (right side)
  const [showContextPanel, setShowContextPanel] = useState(loadContextPanelVisible);
  const [contextPanelTab, setContextPanelTab] = useState("Contact");

  // Bulk action modals
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [showTagModal, setShowTagModal] = useState(false);
  const [selectedStaffEmail, setSelectedStaffEmail] = useState("");
  const [newBulkTag, setNewBulkTag] = useState("");

  const location = useLocation();

  useEffect(() => {
    setUser(auth.currentUser || null);
  }, []);

  // Auto-select contact if ?contactId= is in URL
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const targetCid = params.get("contactId");
    if (targetCid && contacts.length > 0) {
      const match = contacts.find((c) => c.id === targetCid);
      if (match) {
        setSelected(match);
      }
    }
  }, [location.search, contacts]);

  // Persist starred and read receipts to localStorage
  useEffect(() => {
    saveStarred(accountId, starred);
  }, [starred, accountId]);

  useEffect(() => {
    setReadReceipts(loadReadReceipts(accountId));
  }, [accountId]);

  // Persist context panel preference
  const toggleContextPanel = useCallback(() => {
    setShowContextPanel(prev => {
      const next = !prev;
      localStorage.setItem("nirantar_context_panel", String(next));
      return next;
    });
  }, []);

  /* ── Load contacts, staff, snippets ──────────── */

  const loadContactsAndStaff = useCallback(async () => {
    try {
      const [cList, uSnap, snipList] = await Promise.all([
        _getDocs("Contact", { sub_account_id: accountId }),
        getDocs(collection(db, "Users")).catch(() => getDocs(collection(db, "User"))).catch(() => ({ docs: [] })),
        _getDocs("Snippet", { sub_account_id: accountId }).catch(() => [])
      ]);
      setContacts(cList || []);
      const uList = (uSnap.docs || []).map((d) => ({ id: d.id, uid: d.id, ...d.data() }));
      setStaffList(uList || []);
      setSnippetsList(snipList || []);
    } catch (err) {
      console.warn("Failed to load contacts or staff:", err);
    }
  }, [accountId]);

  /* ── Real-time messages via onSnapshot ───────── */

  useEffect(() => {
    loadContactsAndStaff();

    // Real-time listener for Activity collection
    const validTypes = ["sms", "whatsapp", "email", "call", "note"];
    const q = query(
      collection(db, "Activity"),
      where("sub_account_id", "==", accountId)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      // Process all docs from the snapshot
      const allDocs = snapshot.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(a => validTypes.includes(a.type));

      const msgsByContact = {};
      allDocs.forEach((a) => {
        if (!a.contact_id) return;
        if (!msgsByContact[a.contact_id]) msgsByContact[a.contact_id] = [];
        msgsByContact[a.contact_id].push(activityToMessage(a));
      });

      Object.keys(msgsByContact).forEach((contactId) => {
        msgsByContact[contactId].sort((a, b) => a.timestamp - b.timestamp);
      });

      setMessages((prev) => {
        const merged = { ...msgsByContact };
        // Preserve optimistic "sending" / "failed" messages
        Object.keys(prev).forEach((cid) => {
          const pending = (prev[cid] || []).filter(
            (m) => m.status === "sending" || m.status === "failed"
          );
          if (pending.length > 0) {
            merged[cid] = [...(merged[cid] || []), ...pending].sort(
              (a, b) => a.timestamp - b.timestamp
            );
          }
        });
        return merged;
      });

      // Reload contacts if new contact_ids appear
      setContacts((currentContacts) => {
        const missing = allDocs.some((a) => a.contact_id && !currentContacts.some((c) => c.id === a.contact_id));
        if (missing) loadContactsAndStaff();
        return currentContacts;
      });
    }, (err) => {
      console.error("Activity listener error:", err);
    });

    return () => unsubscribe();
  }, [accountId, loadContactsAndStaff]);

  /* ── Send Message ────────────────────────────── */

  const sendMessage = async () => {
    if (!message.trim() || !selected || msgSending) return;

    const text = message.trim();
    const msgId = Date.now();
    const fromNumber = selectedNumber || phoneNumbers[0] || defaultNumber;

    setMsgError("");
    setMsgSending(true);

    // INTERNAL NOTE channel
    if (channel === "Note") {
      try {
        const u = auth.currentUser;
        await _addDoc("Activity", {
          type: "note",
          title: "Internal Note",
          description: text,
          contact_id: selected.id,
          contact_name: `${selected.first_name || ""} ${selected.last_name || ""}`.trim() || selected.phone || "",
          sub_account_id: accountId,
          owner_email: u?.email || "",
          owner_name: u?.displayName || u?.email?.split("@")[0] || "Agent",
          sender_id: u?.uid || "",
          sender_name: u?.displayName || u?.email?.split("@")[0] || "Agent",
          sender_email: u?.email || "",
          sender_photo: u?.photoURL || "",
          visibility: "internal",
          direction: "internal",
          status: "completed",
          created_date: new Date().toISOString()
        });
        setMessage("");
        toast.success("Internal note added");
      } catch (err) {
        setMsgError(err.message || "Failed to add note");
        toast.error("Failed to add note");
      } finally {
        setMsgSending(false);
      }
      return;
    }

    // EMAIL channel
    if (channel === "Email") {
      if (!selected.email) {
        setMsgError("Contact has no email address");
        setMsgSending(false);
        return;
      }
      if (!emailSubject.trim()) {
        setMsgError("Email subject is required");
        setMsgSending(false);
        return;
      }
      try {
        const u = auth.currentUser;
        const sendRes = await sendEmail({
          to: selected.email,
          subject: emailSubject.trim(),
          text: text,
          subAccountId: accountId,
          contactId: selected.id,
          senderName: u?.displayName || u?.email?.split("@")[0] || "Agent",
          senderPhoto: u?.photoURL || "",
          mailboxProvider: mailboxProvider || undefined,
        });

        const actualFrom = sendRes?.from || u?.email || "";
        // Record Activity
        await _addDoc("Activity", {
          type: "email",
          title: `Email: ${emailSubject.trim()}`,
          description: text,
          contact_id: selected.id,
          contact_name: `${selected.first_name || ""} ${selected.last_name || ""}`.trim() || selected.email,
          sub_account_id: accountId,
          owner_email: actualFrom,
          owner_name: u?.displayName || u?.email?.split("@")[0] || "Agent",
          sender_id: u?.uid || "",
          sender_name: u?.displayName || u?.email?.split("@")[0] || "Agent",
          sender_email: actualFrom,
          sender_photo: u?.photoURL || "",
          email_provider: sendRes?.provider || null,
          status: "completed",
          direction: "outbound",
          created_date: new Date().toISOString()
        });

        setEmailSubject("");
        setMessage("");
        toast.success(`Email sent successfully to ${selected.email}!`);
      } catch (err) {
        setMsgError(err.message || "Failed to send email");
        toast.error(err.message || "Failed to send email");
      } finally {
        setMsgSending(false);
      }
      return;
    }

    // SMS / WhatsApp channels
    if (!selected.phone) {
      setMsgError("Contact has no phone number");
      setMsgSending(false);
      return;
    }

    const u = auth.currentUser;
    // Optimistic UI: add sending bubble immediately
    setMessages((prev) => ({
      ...prev,
      [selected.id]: [
        ...(prev[selected.id] || []),
        {
          id: msgId,
          text: text,
          content: text,
          from: "me",
          direction: "outbound",
          owner_email: u?.email || "",
          sender_id: u?.uid || "",
          sender_name: u?.displayName || u?.email?.split("@")[0] || "You",
          sender_email: u?.email || "",
          sender_photo: u?.photoURL || "",
          type: channel === "WhatsApp" ? "whatsapp" : "sms",
          time: new Date().toLocaleString(),
          status: "sending",
          timestamp: Date.now()
        }
      ]
    }));
    setMessage("");

    try {
      const isWhatsApp = channel === "WhatsApp";
      // sendSms Cloud Function creates the Activity doc — no client-side duplicate needed
      await sendSmsMessage({
        accountId,
        to: isWhatsApp ? `whatsapp:${selected.phone}` : selected.phone,
        from: isWhatsApp
          ? fromNumber?.startsWith("whatsapp:")
            ? fromNumber
            : `whatsapp:${fromNumber}`
          : fromNumber,
        message: text,
        contactId: selected.id,  // Forward contactId to avoid server-side phone lookup
        senderName: u?.displayName || u?.email?.split("@")[0] || "Agent",
        senderPhoto: u?.photoURL || ""
      });

      // Remove optimistic bubble — the onSnapshot listener will pick up the real Activity doc
      setMessages((prev) => ({
        ...prev,
        [selected.id]: (prev[selected.id] || []).filter((m) => m.id !== msgId)
      }));
      toast.success(`${isWhatsApp ? "WhatsApp" : "SMS"} sent successfully!`);
    } catch (err) {
      const errMsg = err.message || "Failed to send message";
      setMsgError(errMsg);
      toast.error(errMsg);
      setMessages((prev) => ({
        ...prev,
        [selected.id]: (prev[selected.id] || []).map((m) =>
          m.id === msgId ? { ...m, status: "failed" } : m
        )
      }));
    } finally {
      setMsgSending(false);
    }
  };

  /* ── Delete Conversation ─────────────────────── */

  const deleteConversation = async () => {
    if (!selected || !confirm("Delete all messages in this conversation?")) return;
    const thread = messages[selected.id] || [];
    await Promise.all(
      thread.filter((m) => typeof m.id === "string").map((m) => _deleteDoc("Activity", m.id))
    );
    setMessages((prev) => ({ ...prev, [selected.id]: [] }));
    toast.success("Conversation deleted");
  };

  /* ── Mark as Read Handlers ───────────────────── */

  const markConversationAsRead = useCallback(async (contactId) => {
    if (!contactId) return;

    const now = Date.now();
    setReadReceipts((prev) => {
      const next = { ...prev, [contactId]: now };
      saveReadReceipts(accountId, next);
      return next;
    });

    setMessages((prev) => {
      const thread = prev[contactId];
      if (!thread || !thread.some((m) => (m.isIncoming || m.from === "contact" || m.direction === "inbound") && !m.read)) {
        return prev;
      }
      return {
        ...prev,
        [contactId]: thread.map((m) =>
          (m.isIncoming || m.from === "contact" || m.direction === "inbound") ? { ...m, read: true } : m
        ),
      };
    });

    try {
      const thread = messages[contactId] || [];
      const unreadActs = thread.filter(
        (m) => (m.isIncoming || m.from === "contact" || m.direction === "inbound") && !m.read && typeof m.id === "string"
      );
      if (unreadActs.length > 0) {
        await Promise.all(
          unreadActs.map((m) => _updateDoc("Activity", m.id, { read: true, read_at: new Date().toISOString() }))
        );
      }
    } catch (err) {
      console.warn("Failed to mark activities as read in Firestore:", err);
    }
  }, [accountId, messages]);

  // Automatically mark active conversation as read when viewed
  useEffect(() => {
    if (selected?.id) {
      const thread = messages[selected.id] || [];
      const hasUnread = thread.some(
        (m) => (m.isIncoming || m.from === "contact" || m.direction === "inbound") && !m.read
      );
      if (hasUnread) {
        markConversationAsRead(selected.id);
      }
    }
  }, [selected?.id, messages, markConversationAsRead]);

  /* ── BULK HANDLERS ───────────────────────────── */

  const handleBulkMarkRead = async () => {
    if (checked.length === 0) return;
    const now = Date.now();
    try {
      setReadReceipts((prev) => {
        const next = { ...prev };
        checked.forEach((cid) => { next[cid] = now; });
        saveReadReceipts(accountId, next);
        return next;
      });

      setMessages((prev) => {
        const updated = { ...prev };
        checked.forEach((cid) => {
          if (updated[cid]) {
            updated[cid] = updated[cid].map((m) =>
              (m.isIncoming || m.from === "contact" || m.direction === "inbound") ? { ...m, read: true } : m
            );
          }
        });
        return updated;
      });

      const updates = [];
      checked.forEach((cid) => {
        const thread = messages[cid] || [];
        const inbounds = thread.filter(
          (m) => (m.isIncoming || m.from === "contact" || m.direction === "inbound") && typeof m.id === "string"
        );
        inbounds.forEach((m) => {
          updates.push(_updateDoc("Activity", m.id, { read: true, read_at: new Date().toISOString() }));
        });
      });
      await Promise.all(updates);
      toast.success(`Marked ${checked.length} conversation${checked.length === 1 ? "" : "s"} as read`);
    } catch {
      toast.success(`Marked ${checked.length} conversation${checked.length === 1 ? "" : "s"} as read`);
    }
    setChecked([]);
  };

  const handleBulkStar = () => {
    if (checked.length === 0) return;
    setStarred((prev) => {
      const next = new Set(prev);
      const allCheckedStarred = checked.every((id) => next.has(id));
      if (allCheckedStarred) {
        checked.forEach((id) => next.delete(id));
        toast.success(`Unstarred ${checked.length} conversations`);
      } else {
        checked.forEach((id) => next.add(id));
        toast.success(`Starred ${checked.length} conversations`);
      }
      return Array.from(next);
    });
    setChecked([]);
  };

  const handleBulkDelete = async () => {
    if (checked.length === 0) return;
    if (!confirm(`Are you sure you want to delete conversations for ${checked.length} selected contact(s)?`)) return;

    try {
      const deletePromises = [];
      checked.forEach((cid) => {
        const thread = messages[cid] || [];
        thread.forEach((m) => {
          if (typeof m.id === "string") {
            deletePromises.push(_deleteDoc("Activity", m.id));
          }
        });
      });

      await Promise.all(deletePromises);

      setMessages((prev) => {
        const next = { ...prev };
        checked.forEach((cid) => {
          next[cid] = [];
        });
        return next;
      });

      toast.success(`Deleted messages for ${checked.length} conversations`);
      setChecked([]);
    } catch (err) {
      toast.error("Failed to delete selected conversations");
    }
  };

  const handleBulkExport = () => {
    if (checked.length === 0) return;
    const targetContacts = contacts.filter((c) => checked.includes(c.id));
    if (targetContacts.length === 0) return toast.error("No contacts found to export");
    downloadCsvFile(exportContactsToCsv(targetContacts), "selected_conversations.csv");
    toast.success(`Exported ${targetContacts.length} contacts to CSV`);
    setChecked([]);
  };

  const executeBulkAssign = async () => {
    if (!selectedStaffEmail || checked.length === 0) {
      toast.error("Please select a staff member");
      return;
    }
    try {
      await Promise.all(
        checked.map((cid) =>
          _updateDoc("Contact", cid, {
            assigned_to: selectedStaffEmail,
            updated_at: new Date().toISOString()
          })
        )
      );

      setContacts((prev) =>
        prev.map((c) => (checked.includes(c.id) ? { ...c, assigned_to: selectedStaffEmail } : c))
      );

      toast.success(`Assigned ${checked.length} contacts to ${selectedStaffEmail}`);
      setShowAssignModal(false);
      setSelectedStaffEmail("");
      setChecked([]);
    } catch (err) {
      toast.error("Failed to assign contacts");
    }
  };

  const executeBulkAddTag = async () => {
    const tag = newBulkTag.trim();
    if (!tag || checked.length === 0) {
      toast.error("Please enter a tag name");
      return;
    }
    try {
      await Promise.all(
        checked.map(async (cid) => {
          const contact = contacts.find((c) => c.id === cid);
          const currentTags = Array.isArray(contact?.tags) ? contact.tags : [];
          if (!currentTags.includes(tag)) {
            const nextTags = [...currentTags, tag];
            await _updateDoc("Contact", cid, {
              tags: nextTags,
              updated_at: new Date().toISOString()
            });
          }
        })
      );

      setContacts((prev) =>
        prev.map((c) => {
          if (checked.includes(c.id)) {
            const cur = Array.isArray(c.tags) ? c.tags : [];
            return cur.includes(tag) ? c : { ...c, tags: [...cur, tag] };
          }
          return c;
        })
      );

      toast.success(`Added tag "${tag}" to ${checked.length} contacts`);
      setShowTagModal(false);
      setNewBulkTag("");
      setChecked([]);
    } catch (err) {
      toast.error("Failed to add tag");
    }
  };

  /* ── Derived data ────────────────────────────── */

  const items = useMemo(() => {
    const contactMap = new Map();
    contacts.forEach((c) => contactMap.set(c.id, c));

    // Include contacts referenced in messages but not yet in contacts list
    Object.keys(messages).forEach((cid) => {
      if (!contactMap.has(cid)) {
        const thread = messages[cid] || [];
        const lastMsg = thread[thread.length - 1];
        if (lastMsg) {
          contactMap.set(cid, {
            id: cid,
            first_name: lastMsg.contact_name || lastMsg.from_number || "Contact",
            last_name: "",
            phone: lastMsg.from_number || "",
            sub_account_id: accountId,
          });
        }
      }
    });

    const rows = Array.from(contactMap.values()).map((c) => {
      const thread = (messages[c.id] || []).filter((m) => m.type !== "note"); // Exclude notes from inbox preview
      const lastMsg = thread[thread.length - 1] || null;

      const lastReadTs = readReceipts[c.id] || 0;
      const isInbound = lastMsg && (lastMsg.isIncoming || lastMsg.from === "contact" || lastMsg.direction === "inbound");
      const isRead = !isInbound || lastMsg.read === true || (lastReadTs && lastReadTs >= (lastMsg.timestamp || 0)) || (selected?.id === c.id);
      const isUnread = Boolean(isInbound && !isRead);

      return {
        contact: c,
        last: lastMsg,
        count: thread.length,
        isUnread,
      };
    });

    const filtered = rows.filter((r) => {
      if (railFilter === "mine" && r.contact.assigned_to !== user?.email) return false;
      if (railFilter === "unassigned" && r.contact.assigned_to) return false;
      if (railFilter === "unanswered" && r.last?.from !== "contact") return false;
      if (railFilter === "internal") {
        // Show contacts that have internal notes
        const allThread = messages[r.contact.id] || [];
        if (!allThread.some((m) => m.type === "note")) return false;
      }

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const corpus = `${r.contact.first_name || ""} ${r.contact.last_name || ""} ${r.contact.phone || ""} ${r.contact.email || ""} ${r.contact.company || ""} ${r.contact.business_name || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }

      if (inboxTab === "Unread") return r.isUnread;
      if (inboxTab === "Recent") return r.count > 0;
      if (inboxTab === "Starred") return starred.includes(r.contact.id);
      return true;
    });

    return filtered.sort((a, b) => (b.last?.timestamp || 0) - (a.last?.timestamp || 0));
  }, [contacts, messages, inboxTab, starred, railFilter, search, user, accountId, readReceipts, selected?.id]);

  const unreadCount = useMemo(() => {
    let count = 0;
    Object.keys(messages).forEach((cid) => {
      const thread = (messages[cid] || []).filter((m) => m.type !== "note");
      const lastMsg = thread[thread.length - 1];
      const lastReadTs = readReceipts[cid] || 0;
      const isInbound = lastMsg && (lastMsg.isIncoming || lastMsg.from === "contact" || lastMsg.direction === "inbound");
      const isRead = !isInbound || lastMsg.read === true || (lastReadTs && lastReadTs >= (lastMsg.timestamp || 0)) || (selected?.id === cid);
      if (isInbound && !isRead) {
        count++;
      }
    });
    return count;
  }, [messages, readReceipts, selected?.id]);

  const toggleStar = (id) =>
    setStarred((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  // Handle contact updates from the context panel
  const handleContactUpdated = useCallback((updatedContact) => {
    if (!updatedContact?.id) return;
    setContacts(prev => prev.map(c => c.id === updatedContact.id ? { ...c, ...updatedContact } : c));
    if (selected?.id === updatedContact.id) {
      setSelected(prev => ({ ...prev, ...updatedContact }));
    }
  }, [selected]);

  // Auto-select the first recent conversation on initial load if none selected
  const hasAutoSelected = useRef(false);
  useEffect(() => {
    if (!hasAutoSelected.current && !selected && items.length > 0) {
      hasAutoSelected.current = true;
      setSelected(items[0].contact);
    }
  }, [items, selected]);

  /* ═══ RENDER ═══════════════════════════════════ */

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex flex-col h-full min-h-0 bg-background overflow-hidden">
        {/* Sleek Horizontal Header with View Navigation Pills */}
        <div className="h-11 px-4 border-b border-border bg-card flex items-center justify-between flex-shrink-0 select-none">
          <div className="flex items-center gap-1 bg-muted/60 p-0.5 rounded-xl">
            {horizontalNavItems.map(({ key, label, icon: Icon }) => {
              const isActive = currentView === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setCurrentView(key)}
                  className={cn(
                    "px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 transition-all cursor-pointer",
                    isActive
                      ? "bg-card text-foreground shadow-xs font-bold"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/80"
                  )}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{key}</span>
                  {key === "Conversations" && unreadCount > 0 && (
                    <span className="ml-0.5 text-[9px] font-bold bg-red-500 text-white rounded-full px-1.5 min-w-[16px] text-center">{unreadCount}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Body View */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {currentView === "Conversations" ? (
            <>
              {/* Left Action Rail */}
              <ConversationRail
                filter={railFilter}
                setFilter={setRailFilter}
                onNew={() => setShowNew(true)}
                onExport={() => {
                  const targets = items.map((i) => i.contact);
                  if (targets.length === 0) return toast.error("Nothing to export");
                  downloadCsvFile(exportContactsToCsv(targets), "conversations.csv");
                  toast.success(`Exported ${targets.length} conversations`);
                }}
              />

              {/* Center Resizable Layout (Inbox, Chat Thread, Right Context Panel) */}
              <ResizablePanelGroup
                direction="horizontal"
                autoSaveId="conversations-layout"
                className="flex-1 overflow-hidden min-h-0"
              >
                {/* Center Inbox List */}
                <ResizablePanel defaultSize={26} minSize={15} maxSize={45} className="h-full min-h-0 flex flex-col overflow-hidden">
                  <InboxList
                    className="w-full lg:w-full flex-1 border-r-0 h-full"
                    search={search}
                    setSearch={setSearch}
                    items={items}
                    selectedId={selected?.id}
                    onSelect={(c) => {
                      setSelected(c);
                      markConversationAsRead(c.id);
                    }}
                    tab={inboxTab}
                    setTab={setInboxTab}
                    checked={checked}
                    onToggleCheck={(id) =>
                      setChecked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
                    }
                    onToggleCheckAll={() =>
                      setChecked((c) => (c.length === items.length ? [] : items.map((i) => i.contact.id)))
                    }
                    starred={starred}
                    onToggleStar={toggleStar}
                    unreadCount={unreadCount}
                    onBulkMarkRead={handleBulkMarkRead}
                    onBulkStar={handleBulkStar}
                    onBulkDelete={handleBulkDelete}
                    onBulkExport={handleBulkExport}
                    onBulkAssign={() => setShowAssignModal(true)}
                    onBulkAddTag={() => setShowTagModal(true)}
                    onClearSelection={() => setChecked([])}
                  />
                </ResizablePanel>

                <ResizableHandle withHandle />

                {/* Chat Thread */}
                <ResizablePanel defaultSize={showContextPanel && selected ? 48 : 74} minSize={25} className="h-full min-h-0 flex flex-col overflow-hidden">
                  <ChatThread
                    contact={selected}
                    messages={selected ? messages[selected.id] || [] : []}
                    message={message}
                    setMessage={setMessage}
                    onSend={sendMessage}
                    sending={msgSending}
                    error={msgError}
                    starred={selected ? starred.includes(selected.id) : false}
                    onToggleStar={() => selected && toggleStar(selected.id)}
                    onOpenContact={() => selected && navigate(`/account/${accountId}/contacts/${selected.id}`)}
                    onCall={() => {
                      if (selected?.phone) {
                        requestDialer(selected.phone, true);
                      } else {
                        toast.error("This contact does not have a phone number");
                      }
                    }}
                    onDelete={deleteConversation}
                    channel={channel}
                    setChannel={setChannel}
                    phoneNumbers={phoneNumbers}
                    selectedNumber={selectedNumber}
                    setSelectedNumber={setSelectedNumber}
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
                      setContextPanelTab("Business");
                    }}
                    staffList={staffList}
                    currentUser={user || auth.currentUser}
                    mailboxProvider={mailboxProvider}
                    onMailboxProviderChange={setMailboxProvider}
                  />
                </ResizablePanel>

                {/* Right Context Panel (GoHighLevel-style) */}
                {showContextPanel && selected && (
                  <>
                    <ResizableHandle withHandle />
                    <ResizablePanel defaultSize={26} minSize={15} maxSize={45} className="h-full min-h-0 flex flex-col overflow-hidden">
                      <ConversationContextPanel
                        contact={selected}
                        accountId={accountId}
                        onContactUpdated={handleContactUpdated}
                        onClose={toggleContextPanel}
                        visible={showContextPanel}
                        allContacts={contacts}
                        onSelectContact={(c) => setSelected(c)}
                        activeTab={contextPanelTab}
                        onTabChange={setContextPanelTab}
                        onCall={() => {
                          if (selected?.phone) requestDialer(selected.phone, true);
                          else toast.error("No phone number");
                        }}
                        onEmail={() => {
                          setChannel("Email");
                          toast.info("Switch to Email channel — compose below");
                        }}
                        onSms={() => {
                          setChannel("SMS");
                          toast.info("Switch to SMS channel — compose below");
                        }}
                      />
                    </ResizablePanel>
                  </>
                )}
              </ResizablePanelGroup>
            </>
          ) : currentView === "Business" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-background">
              <ConversationsBusinessView
                accountId={accountId}
                contacts={contacts}
                messages={messages}
                onSelectContact={(c) => {
                  setSelected(c);
                  setCurrentView("Conversations");
                }}
                onContactUpdated={handleContactUpdated}
                onRefresh={loadContactsAndStaff}
              />
            </div>
          ) : currentView === "Manual Actions" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-background">
              <ManualActionsView accountId={accountId} />
            </div>
          ) : currentView === "Snippets" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-background">
              <SnippetsView accountId={accountId} />
            </div>
          ) : currentView === "Trigger Links" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-background">
              <TriggerLinksView accountId={accountId} />
            </div>
          ) : currentView === "Analytics" ? (
            <div className="flex-1 overflow-y-auto min-h-0 bg-background">
              <ConversationsAnalyticsView contacts={contacts} messages={messages} />
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto min-h-0 bg-background">
              <ConversationSettingsView accountId={accountId} numbers={phoneNumbers} />
            </div>
          )}
        </div>

        {/* MODAL 1: New Conversation */}
        {showNew && (
          <NewConversationModal
            contacts={contacts}
            onPick={setSelected}
            onClose={() => setShowNew(false)}
          />
        )}

        {/* MODAL 2: Bulk Assign Staff */}
        {showAssignModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={() => setShowAssignModal(false)}>
            <div className="bg-card border border-border rounded-2xl p-6 w-full max-w-sm shadow-2xl space-y-4 animate-in zoom-in-95 duration-150" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between pb-2 border-b border-border">
                <div className="flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground">Assign Staff</h3>
                </div>
                <button
                  onClick={() => setShowAssignModal(false)}
                  className="text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                Assign {checked.length} selected contact(s) to a team member:
              </p>

              <select
                value={selectedStaffEmail}
                onChange={(e) => setSelectedStaffEmail(e.target.value)}
                className="w-full bg-background border border-input rounded-xl px-3 py-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary"
              >
                <option value="">Select a team member...</option>
                {staffList.map((s) => (
                  <option key={s.id} value={s.email}>
                    {s.name || s.email} ({s.role || "Staff"})
                  </option>
                ))}
                {user?.email && <option value={user.email}>Myself ({user.email})</option>}
              </select>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowAssignModal(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-border hover:bg-muted cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={executeBulkAssign}
                  className="px-4 py-1.5 text-xs font-bold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
                >
                  Assign
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL 3: Bulk Add Tag */}
        {showTagModal && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4" onClick={() => setShowTagModal(false)}>
            <div className="bg-card border border-border rounded-2xl p-6 w-full max-w-sm shadow-2xl space-y-4 animate-in zoom-in-95 duration-150" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between pb-2 border-b border-border">
                <div className="flex items-center gap-2">
                  <Tag className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground">Add Tag to Selected</h3>
                </div>
                <button
                  onClick={() => setShowTagModal(false)}
                  className="text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                Add a tag to {checked.length} selected contact(s):
              </p>

              <input
                type="text"
                placeholder="e.g. VIP Lead, Inbound Campaign..."
                value={newBulkTag}
                onChange={(e) => setNewBulkTag(e.target.value)}
                className="w-full bg-background border border-input rounded-xl px-3 py-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-primary"
              />

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowTagModal(false)}
                  className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-border hover:bg-muted cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={executeBulkAddTag}
                  className="px-4 py-1.5 text-xs font-bold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
                >
                  Apply Tag
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}