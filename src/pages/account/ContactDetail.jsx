import { db, auth } from "@/lib/firebase";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useState, useEffect, useRef, useMemo } from "react";
import { useAuth } from "@/lib/AuthContext";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import { requestDialer } from "@/lib/dialerStore";
import { sendEmail } from "@/lib/emailService";
import { sendSmsMessage } from "@/lib/smsService";
import { renderTemplate } from "@/lib/templateRender";
import { ChevronDown,
  ChevronRight, Calendar, FileText, DollarSign,
  Users, Clock, Edit3, Check, Pin, Trash2, Building2, Globe,
  Plus, ExternalLink, X
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { formatCallDuration } from "@/lib/callUtils";
import { validateContactForm, addTagsCaseInsensitive, checkContactDuplicates } from "@/utils/validation";
import ContactDetailsPanel from "@/components/contacts/ContactDetailsPanel";
import ConversationPanel from "@/components/contacts/ConversationPanel";
import RecordingPlayer from "@/components/recordings/RecordingPlayer";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, onSnapshot } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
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
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const TIMEZONES = [
  "Asia/Calcutta", "America/New_York", "America/Los_Angeles",
  "America/Chicago", "Europe/London", "Europe/Paris", "Australia/Sydney"
];

const COUNTRIES = [
  "United States", "India", "United Kingdom", "Canada", "Australia", "Germany", "France"
];

const DEFAULT_DND = {
  all: false,
  email: false,
  sms: false,
  calls: false,
  inbound: false,
  whatsapp: false
};

function Section({ title, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-border/60 first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between py-2.5 px-3 text-xs font-bold text-foreground/80 hover:text-primary transition-colors select-none"
      >
        <span className="uppercase tracking-wider text-[11px] font-semibold text-muted-foreground">{title}</span>
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>
      {open && <div className="space-y-3 px-3 pb-3">{children}</div>}
    </div>
  );
}

function Field({ label, required = false, error, children }) {
  return (
    <div>
      <label className="text-xs font-medium text-foreground mb-1 block">
        {label} {required && <span className="text-red-500">*</span>}
      </label>
      {children}
      {error && <p className="text-[11px] text-red-500 mt-1">{error}</p>}
    </div>
  );
}

function TInput({ value, onChange, placeholder, error }) {
  return (
    <input
      type="text"
      value={value || ""}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder || ""}
      className={cn(
        "w-full border rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary bg-white transition-colors",
        error ? "border-red-400 focus:ring-red-400" : "border-input"
      )}
    />
  );
}

function TSelect({ value, onChange, options, placeholder }) {
  return (
    <select
      value={value || ""}
      onChange={e => onChange(e.target.value)}
      className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary bg-white"
    >
      <option value="">{placeholder || "Select option"}</option>
      {options.map(o => {
        const val = typeof o === "object" ? o.value : o;
        const lbl = typeof o === "object" ? o.label : o;
        return <option key={val} value={val}>{lbl}</option>;
      })}
    </select>
  );
}

const RightIcons = [
  { icon: Clock, label: "Activity" },
  { icon: Check, label: "Tasks" },
  { icon: Edit3, label: "Notes" },
  { icon: Calendar, label: "Appointments" },
  { icon: FileText, label: "Documents" },
  { icon: DollarSign, label: "Payments" },
  { icon: Users, label: "Associations" },
];

export default function ContactDetail() {
  const { accountId, contactId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user: authUser } = useAuth();
  const { numbers: twilioNumbers, defaultNumber } = useTwilioNumbers(accountId);

  // Core Data
  const [contact, setContact] = useState(null);
  const [form, setForm] = useState({});
  const [formErrors, setFormErrors] = useState({});
  const [customFields, setCustomFields] = useState([]);
  const [customValues, setCustomValues] = useState({});
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState("");
  const [dnd, setDnd] = useState(DEFAULT_DND);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [activeTab, setActiveTab] = useState("Contact");
  const [saving, setSaving] = useState(false);
  const [user, setUser] = useState(null);

  // Omni-Channel Conversation Stream
  const [msgTab, setMsgTab] = useState("SMS"); // "SMS" | "WhatsApp" | "Email" | "Internal Comment"
  const [messages, setMessages] = useState([]);
  const [msgInput, setMsgInput] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [mailboxProvider, setMailboxProvider] = useState(null);
  const [selectedNumber, setSelectedNumber] = useState("");
  const [msgSending, setMsgSending] = useState(false);
  const [msgError, setMsgError] = useState("");
  const [selectedMsgDetails, setSelectedMsgDetails] = useState(null);

  // Right Panel States
  const [rightPanel, setRightPanel] = useState("Activity");
  const [activities, setActivities] = useState([]);
  const [activityFilter, setActivityFilter] = useState("all");
  const [deals, setDeals] = useState([]);
  const [snippets, setSnippets] = useState([]);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [starred, setStarred] = useState(() => {
    try {
      const raw = localStorage.getItem(`nirantar_starred_${accountId}`);
      return raw ? JSON.parse(raw).includes(contactId) : false;
    } catch { return false; }
  });

  const handleToggleStar = () => {
    setStarred(prev => {
      const next = !prev;
      try {
        const raw = localStorage.getItem(`nirantar_starred_${accountId}`);
        let list = raw ? JSON.parse(raw) : [];
        if (next) {
          if (!list.includes(contactId)) list.push(contactId);
        } else {
          list = list.filter(id => id !== contactId);
        }
        localStorage.setItem(`nirantar_starred_${accountId}`, JSON.stringify(list));
      } catch {}
      return next;
    });
  };

  const mergedContact = useMemo(() => {
    if (!contact) return null;
    return { ...contact, ...form };
  }, [contact, form]);

  // Team Members & Contact List Navigation
  const [teamMembers, setTeamMembers] = useState([]);
  const [contactList, setContactList] = useState([]);
  const [subAccountData, setSubAccountData] = useState(null);

  // Appointments
  const [appointments, setAppointments] = useState([]);
  const [showApptModal, setShowApptModal] = useState(false);
  const [apptTitle, setApptTitle] = useState("");
  const [apptDate, setApptDate] = useState("");
  const [apptTime, setApptTime] = useState("10:00");
  const [apptDuration, setApptDuration] = useState("30");
  const [apptNotes, setApptNotes] = useState("");

  // Documents
  const [documents, setDocuments] = useState([]);
  const [showDocModal, setShowDocModal] = useState(false);
  const [docTitle, setDocTitle] = useState("");
  const [docCategory, setDocCategory] = useState("Contract");
  const [docUrl, setDocUrl] = useState("");
  const [docNotes, setDocNotes] = useState("");

  // Payments
  const [payments, setPayments] = useState([]);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payDescription, setPayDescription] = useState("");
  const [payStatus, setPayStatus] = useState("paid");
  const [payMethod, setPayMethod] = useState("Credit Card");

  // Tasks & Notes
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDueDate, setTaskDueDate] = useState("");
  const [taskFilter, setTaskFilter] = useState("open"); // "all" | "open" | "completed"
  const [noteContent, setNoteContent] = useState("");
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editingNoteText, setEditingNoteText] = useState("");

  const bottomRef = useRef(null);
  const contactRef = useRef(null);
  const selectedNumberRef = useRef("");

  useEffect(() => { contactRef.current = contact; }, [contact]);
  useEffect(() => { selectedNumberRef.current = selectedNumber; }, [selectedNumber]);

  const prevDefaultRef = useRef(defaultNumber);
  useEffect(() => {
    if (!selectedNumber || !twilioNumbers.includes(selectedNumber)) {
      setSelectedNumber(defaultNumber || twilioNumbers[0] || "");
    } else if (prevDefaultRef.current !== defaultNumber && defaultNumber) {
      if (selectedNumber === prevDefaultRef.current) {
        setSelectedNumber(defaultNumber);
      }
    }
    prevDefaultRef.current = defaultNumber;
  }, [twilioNumbers, defaultNumber, selectedNumber]);

  // Load Contact, Custom Fields, User, Activities, and Associated Deals
  const loadAll = async () => {
    try {
      // 1. Load contacts list in this account for prev / next navigation
      const allContacts = await _getDocs("Contact", { sub_account_id: accountId });
      setContactList(allContacts || []);

      const subAcc = await _getDoc("SubAccount", accountId);
      if (subAcc) setSubAccountData(subAcc);

      let currentContact = (allContacts || []).find(x => x.id === contactId) || location.state?.contact || null;

      if (currentContact) {
        setContact(currentContact);
        setForm({
          first_name: currentContact.first_name || "",
          last_name: currentContact.last_name || "",
          email: currentContact.email || "",
          phone: currentContact.phone || "",
          date_of_birth: currentContact.date_of_birth || "",
          source: currentContact.source || "website",
          status: currentContact.status || "lead",
          company: currentContact.company || "",
          address: currentContact.address || "",
          city: currentContact.city || "",
          state: currentContact.state || "",
          postal_code: currentContact.postal_code || "",
          country: currentContact.country || "United States",
          website: currentContact.website || "",
          timezone: currentContact.timezone || "America/New_York",
          job_title: currentContact.job_title || "",
          linkedin: currentContact.linkedin || "",
          assigned_to: currentContact.assigned_to || "",
          followers: currentContact.followers || []
        });
        setCustomValues(currentContact.custom_fields || {});
        setTags(Array.isArray(currentContact.tags) ? currentContact.tags : []);
        setDnd({ ...DEFAULT_DND, ...(currentContact.dnd_settings || {}) });
      }

      // 2. Load custom fields
      const cfs = await _listDocs("CustomField");
      setCustomFields((cfs || []).filter(f => (!f.sub_account_id || f.sub_account_id === accountId) && (!f.object_type || f.object_type === "Contact")));

      // 3. Load current user
      const currentUser = auth.currentUser;
      setUser(currentUser || { email: "admin@agency.com" });

      // 4. Load team members safely
      try {
        const [uSnap1, uSnap2] = await Promise.all([
          getDocs(collection(db, "Users")).catch(() => ({ docs: [] })),
          getDocs(collection(db, "User")).catch(() => ({ docs: [] })),
        ]);
        const rawUsers = [
          ...(uSnap1.docs || []).map((d) => ({ id: d.id, uid: d.id, ...d.data() })),
          ...(uSnap2.docs || []).map((d) => ({ id: d.id, uid: d.id, ...d.data() })),
        ];
        if (currentUser && !rawUsers.some(x => x.id === currentUser.uid || x.email === currentUser.email)) {
          rawUsers.push({
            id: currentUser.uid,
            uid: currentUser.uid,
            email: currentUser.email,
            name: currentUser.displayName || currentUser.email?.split("@")[0] || "Myself",
            full_name: currentUser.displayName || currentUser.email?.split("@")[0] || "Myself",
            display_name: currentUser.displayName || currentUser.email?.split("@")[0] || "Myself",
            role: "Admin"
          });
        }
        const seen = new Set();
        const dedupedUsers = [];
        rawUsers.forEach(userItem => {
          const key = userItem.email || userItem.id;
          if (!key || seen.has(key)) return;
          seen.add(key);
          const computedName = userItem.full_name || userItem.display_name || userItem.name || (userItem.first_name ? `${userItem.first_name} ${userItem.last_name || ""}`.trim() : userItem.email);
          dedupedUsers.push({
            ...userItem,
            name: computedName,
            full_name: computedName,
          });
        });
        setTeamMembers(dedupedUsers);
      } catch (uErr) {
        console.warn("Failed to load team members:", uErr);
        if (currentUser) {
          const cName = currentUser.displayName || currentUser.email?.split("@")[0] || "Myself";
          setTeamMembers([{
            id: currentUser.uid,
            email: currentUser.email,
            name: cName,
            full_name: cName,
          }]);
        }
      }

      // 5. Load activities
      const acts = await _getDocs("Activity", {
        contact_id: contactId,
        sub_account_id: accountId
      });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

      // 6. Load associated deals
      const linkedDeals = await _getDocs("Deal", { contact_id: contactId });
      setDeals(linkedDeals || []);

      // 7. Load appointments
      try {
        const appts = await _getDocs("Appointment", { contact_id: contactId, sub_account_id: accountId });
        setAppointments((appts || []).sort((a, b) => new Date(b.date || b.created_date) - new Date(a.date || a.created_date)));
      } catch (aErr) {
        setAppointments([]);
      }

      // 8. Load documents
      try {
        const docList = await _getDocs("Document", { contact_id: contactId, sub_account_id: accountId });
        setDocuments(docList || []);
      } catch (dErr) {
        setDocuments([]);
      }

      // 9. Load payments
      try {
        const pmtList = await _getDocs("Payment", { contact_id: contactId, sub_account_id: accountId });
        setPayments(pmtList || []);
      } catch (pErr) {
        setPayments([]);
      }

      // 10. Load snippets
      try {
        const snips = await _getDocs("Snippet", { sub_account_id: accountId });
        setSnippets(snips || []);
      } catch (sErr) {
        setSnippets([]);
      }
    } catch (err) {
      console.error("Error loading contact detail data:", err);
    }
  };

  useEffect(() => {
    loadAll();
  }, [contactId, accountId]);

  // Omni-Channel Conversation Stream Real-Time Listener (Firestore onSnapshot)
  useEffect(() => {
    if (!contactId || !accountId) return;

    const q = query(
      collection(db, "Activity"),
      where("contact_id", "==", contactId),
      where("sub_account_id", "==", accountId)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      try {
        const acts = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

        const c = contactRef.current;
        const num = selectedNumberRef.current;

        // Keep full activity timeline in sync in real time
        setActivities([...acts].sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

        // Filter communication events: sms, whatsapp, email, call, and notes
        const validTypes = ["sms", "whatsapp", "email", "call", "note"];
        const streamActs = acts.filter(a => validTypes.includes(a.type));

        const serverMsgs = streamActs.map(a => {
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

          // Extract direct recording URL and SIDs
          const directMatch = (a.description || "").match(/https:\/\/[^\s)]+\.(?:mp3|wav)/i);
          const recMatch = (a.description || "").match(/\b(RE[0-9a-fA-F]{32})\b/);
          const recordingSid = a.recording_sid || a.last_recording_sid || (recMatch ? recMatch[1] : null);
          const recordingUrl = a.recording_url || a.audio_url || (directMatch ? directMatch[0] : null);
          const callSid = a.call_sid || a.provider_sid || (typeof a.id === "string" && a.id.startsWith("call_") ? a.id.replace("call_", "") : null);

          let channelType = "SMS";
          if (a.type === "note") channelType = "note";
          else if (a.type === "email") channelType = "email";
          else if (a.type === "whatsapp" || a.title?.includes("WhatsApp")) channelType = "whatsapp";
          else if (a.type === "call") channelType = "call";

          return {
            id: a.id,
            sender: isIncoming ? (c?.first_name || c?.company || "Contact") : (a.owner_name || a.sender_name || a.owner_email || "Agent"),
            content: text,
            text: text,
            title: a.title,
            time: new Date(a.created_date || a.timestamp || Date.now()).toLocaleString(),
            rawDate: a.created_date || a.timestamp,
            isIncoming,
            direction: a.direction || (isIncoming ? "inbound" : "outbound"),
            owner_email: a.owner_email || "",
            owner_name: a.owner_name || "",
            sender_id: a.sender_id || a.user_id || a.created_by || "",
            sender_name: a.sender_name || a.owner_name || "",
            sender_email: a.sender_email || a.owner_email || "",
            sender_photo: a.sender_photo || a.owner_photo || a.photo_url || "",
            from_number: a.from_number || (isIncoming ? (c?.phone || "") : (num || "")),
            to_number: a.to_number || (isIncoming ? (num || "") : (c?.phone || "")),
            duration_seconds: a.duration_seconds ?? a.duration ?? null,
            disposition: disposition,
            call_notes: callNotes,
            provider_sid: a.provider_sid || callSid || "",
            call_sid: callSid,
            has_recording: Boolean(a.has_recording || recordingSid || recordingUrl),
            recording_sid: recordingSid,
            last_recording_sid: recordingSid,
            recording_url: recordingUrl,
            audio_url: recordingUrl,
            sub_account_id: a.sub_account_id || null,
            status: a.status || "delivered",
            from: a.type === "note" ? "team" : isIncoming ? (a.from_number || c?.phone) : (a.owner_email || num),
            to: isIncoming ? (a.to_number || num) : (c?.phone || c?.email),
            type: channelType,
            timestamp: new Date(a.created_date || a.timestamp || Date.now()).getTime(),
            visibility: a.visibility || "public",
          };
        });

        const sorted = serverMsgs.sort((a, b) => (a.timestamp || new Date(a.rawDate)) - (b.timestamp || new Date(b.rawDate)));

        setMessages(prev => {
          const pending = prev.filter(m => m.status === "sending" || m.status === "failed");
          if (pending.length === 0) return sorted;
          return [...sorted, ...pending].sort((a, b) => new Date(a.rawDate || a.time) - new Date(b.rawDate || b.time));
        });
      } catch (err) {
        console.error("Stream real-time listener error:", err);
      }
    }, (err) => {
      console.error("Activity onSnapshot error:", err);
    });

    return () => unsubscribe();
  }, [contactId, accountId]);

  // Live listener for contact document so phone, tags, and status update instantaneously
  useEffect(() => {
    if (!contactId) return;
    const unsub = onSnapshot(doc(db, "Contact", contactId), (docSnap) => {
      if (docSnap.exists()) {
        const data = { id: docSnap.id, ...docSnap.data() };
        setContact(prev => ({ ...prev, ...data }));
        setForm(f => ({
          ...f,
          phone: f.phone ? f.phone : (data.phone || ""),
          first_name: f.first_name ? f.first_name : (data.first_name || ""),
          last_name: f.last_name ? f.last_name : (data.last_name || ""),
          email: f.email ? f.email : (data.email || ""),
        }));
      }
    }, (err) => {
      console.warn("Contact onSnapshot error:", err);
    });
    return () => unsub();
  }, [contactId]);

  // Real-time listener for Snippets in this sub-account
  useEffect(() => {
    if (!accountId) return;
    const qSnip = query(
      collection(db, "Snippet"),
      where("sub_account_id", "==", accountId)
    );
    const unsub = onSnapshot(
      qSnip,
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => {
          const dateA = new Date(a.updated_date || a.created_date || 0);
          const dateB = new Date(b.updated_date || b.created_date || 0);
          return dateB - dateA;
        });
        setSnippets(list);
      },
      (err) => {
        console.warn("Snippet onSnapshot error in ContactDetail:", err);
      }
    );
    return () => unsub();
  }, [accountId]);

  // Left Column Handlers
  const handleFieldChange = (key, val) => {
    setForm(p => ({ ...p, [key]: val }));
    if (formErrors[key]) {
      setFormErrors(p => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  };

  const persistTags = async (updated) => {
    setTags(updated);
    try {
      const saved = await _updateDoc("Contact", contact.id, { tags: updated });
      setContact(saved);
    } catch (err) {
      toast.error("Failed to save tags");
    }
  };

  const handleAddTag = (e, explicitTag = null) => {
    const val = explicitTag || tagInput;
    if ((e?.key === "Enter" || e?.key === "," || explicitTag) && val && val.trim()) {
      e?.preventDefault?.();
      const updated = addTagsCaseInsensitive(val, tags);
      setTagInput("");
      persistTags(updated);
    } else if (e?.key === "Backspace" && !tagInput && tags.length > 0) {
      persistTags(tags.slice(0, -1));
    }
  };

  const removeTag = (t) => {
    persistTags(tags.filter(x => x !== t));
  };

  const persistDnd = async (next) => {
    setDnd(next);
    try {
      const saved = await _updateDoc("Contact", contact.id, { dnd_settings: next });
      setContact(saved);
    } catch (err) {
      toast.error("Failed to save DND settings");
    }
  };

  const toggleDndMaster = (checked) => {
    persistDnd({
      all: checked,
      email: checked,
      sms: checked,
      calls: checked,
      inbound: checked,
      whatsapp: checked
    });
  };

  const toggleDndChannel = (channel, checked) => {
    const next = { ...dnd, [channel]: checked };
    if (!checked) next.all = false;
    else if (next.email && next.sms && next.calls && next.inbound && next.whatsapp) next.all = true;
    persistDnd(next);
  };

  const persistField = async (key, value) => {
    if ((contact?.[key] ?? "") === (value ?? "")) return;

    if (key === "phone" || key === "email") {
      const dupCheck = checkContactDuplicates({
        phone: key === "phone" ? value : form.phone,
        email: key === "email" ? value : form.email,
        excludeContactId: contact.id,
        contacts: contactList,
        deduplicationSettings: subAccountData?.deduplication_settings
      });
      if (dupCheck.hasDuplicate) {
        toast.error(dupCheck.message);
        return;
      }
    }

    try {
      const saved = await _updateDoc("Contact", contact.id, { [key]: value });
      setContact(saved);
    } catch (err) {
      toast.error("Failed to save changes");
    }
  };

  const persistCustomValues = async (values) => {
    try {
      const saved = await _updateDoc("Contact", contact.id, { custom_fields: values });
      setContact(saved);
    } catch (err) {
      toast.error("Failed to save custom field");
    }
  };

  const handleSaveContact = async () => {
    const { isValid, errors } = validateContactForm(form);
    if (!isValid) {
      setFormErrors(errors);
      toast.error("Please fill in required contact fields");
      return;
    }

    const dupCheck = checkContactDuplicates({
      phone: form.phone,
      email: form.email,
      excludeContactId: contact.id,
      contacts: contactList,
      deduplicationSettings: subAccountData?.deduplication_settings
    });
    if (dupCheck.hasDuplicate) {
      toast.error(dupCheck.message);
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...form,
        first_name: form.first_name.trim(),
        last_name: (form.last_name || "").trim(),
        email: (form.email || "").trim(),
        phone: (form.phone || "").trim(),
        company: (form.company || "").trim(),
        custom_fields: customValues,
        tags,
        dnd_settings: dnd
      };

      const updated = await _updateDoc("Contact", contact.id, payload);
      setContact(updated);

      // Audit log activity
      await _addDoc("Activity", {
        type: "note",
        title: "Contact Updated",
        description: `Updated profile details for ${updated.first_name} ${updated.last_name}`,
        contact_id: contactId,
        contact_name: `${updated.first_name} ${updated.last_name}`,
        sub_account_id: accountId,
        owner_email: user?.email || "system",
        created_date: new Date().toISOString()
      });

      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

      toast.success("Contact profile updated successfully");
    } catch (err) {
      console.error("Failed to save contact:", err);
      toast.error("Failed to update contact");
    } finally {
      setSaving(false);
    }
  };

  const handleQuickUpdateField = async (field, value) => {
    try {
      const updated = await _updateDoc("Contact", contact.id, { [field]: value });
      setContact(updated);
      setForm(p => ({ ...p, [field]: value }));
      toast.success(`Updated ${field.replace("_", " ")}`);
    } catch (err) {
      toast.error("Failed to update field");
    }
  };

  const handleDeleteContact = async () => {
    if (!confirm("Delete this contact permanently?")) return;
    try {
      await _deleteDoc("Contact", contact.id);
      toast.success("Contact deleted");
      navigate(`/account/${accountId}/contacts`);
    } catch (err) {
      toast.error("Failed to delete contact");
    }
  };

  const handleAddFollower = async () => {
    const email = prompt("Enter follower email address:");
    if (email && email.trim()) {
      const current = contact.followers || [];
      const updatedFollowers = Array.from(new Set([...current, email.trim()]));
      await handleQuickUpdateField("followers", updatedFollowers);
    }
  };

  // Omni-Channel Message Sender
  const sendMsg = async () => {
    if (!msgInput.trim() && msgTab !== "Email") return;
    if (msgTab === "Email" && (!emailSubject.trim() || !msgInput.trim())) {
      toast.error("Email requires both subject and message body");
      return;
    }

    const activeContact = mergedContact || contact || form;
    const activeUser = user || auth.currentUser;
    const text = renderTemplate(msgInput.trim(), {
      contact: activeContact,
      user: activeUser,
      location: subAccountData || { name: accountId }
    });
    const renderedSubject = emailSubject.trim()
      ? renderTemplate(emailSubject.trim(), {
          contact: activeContact,
          user: activeUser,
          location: subAccountData || { name: accountId }
        })
      : "";
    const msgId = Date.now();
    const now = new Date();

    setMsgSending(true);
    setMsgError("");

    if (msgTab === "SMS") {
      if (!form.phone) {
        setMsgError("Contact has no phone number");
        setMsgSending(false);
        return;
      }

      const senderDisplayName = user?.displayName || user?.name || user?.email?.split("@")[0] || "You";
      const activeFrom = selectedNumber || defaultNumber || twilioNumbers[0] || undefined;
      const tempMsg = {
        id: msgId,
        sender: senderDisplayName,
        sender_id: user?.uid || user?.id || "",
        sender_name: senderDisplayName,
        sender_email: user?.email || "",
        sender_photo: user?.photoURL || "",
        owner_email: user?.email || "",
        content: text,
        text: text,
        time: now.toLocaleString(),
        rawDate: now.toISOString(),
        isIncoming: false,
        direction: "outbound",
        status: "sending",
        from: activeFrom || "Default",
        to: form.phone,
        type: "SMS"
      };
      setMessages(p => [...p, tempMsg]);
      setMsgInput("");

      try {
        // sendSms now creates and owns the Activity record server-side
        // (including the real Twilio delivery status via webhook) - the
        // client no longer writes its own copy. The temp bubble shows
        // "sent" until the next stream poll swaps in the real, live-updating
        // Activity doc.
        await sendSmsMessage({
          accountId,
          to: form.phone,
          from: activeFrom,
          message: text,
          contactId,
          senderName: senderDisplayName,
          senderPhoto: user?.photoURL || ""
        });

        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "sent" } : m));
        const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success("SMS sent");
      } catch (err) {
        setMsgError(err.message || "Failed to send SMS");
        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "failed" } : m));
        toast.error(err.message || "Failed to send SMS");
      } finally {
        setMsgSending(false);
      }
    } else if (msgTab === "WhatsApp") {
      if (!form.phone) {
        setMsgError("Contact has no phone number");
        setMsgSending(false);
        return;
      }

      const senderDisplayName = user?.displayName || user?.name || user?.email?.split("@")[0] || "You";
      const activeFrom = selectedNumber || defaultNumber || twilioNumbers[0] || undefined;
      const formattedFrom = activeFrom ? (activeFrom.startsWith("whatsapp:") ? activeFrom : `whatsapp:${activeFrom}`) : undefined;
      const tempMsg = {
        id: msgId,
        sender: senderDisplayName,
        sender_id: user?.uid || user?.id || "",
        sender_name: senderDisplayName,
        sender_email: user?.email || "",
        sender_photo: user?.photoURL || "",
        owner_email: user?.email || "",
        content: text,
        text: text,
        time: now.toLocaleString(),
        rawDate: now.toISOString(),
        isIncoming: false,
        direction: "outbound",
        status: "sending",
        from: activeFrom || "Default",
        to: form.phone,
        type: "WhatsApp"
      };
      setMessages(p => [...p, tempMsg]);
      setMsgInput("");

      try {
        await sendSmsMessage({
          accountId,
          to: `whatsapp:${form.phone}`,
          from: formattedFrom,
          message: text,
          contactId,
          senderName: senderDisplayName,
          senderPhoto: user?.photoURL || ""
        });

        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "sent" } : m));
        const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success("WhatsApp message dispatched");
      } catch (err) {
        setMsgError(err.message || "Failed to send WhatsApp message");
        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "failed" } : m));
        toast.error(err.message || "Failed to send WhatsApp message");
      } finally {
        setMsgSending(false);
      }
    } else if (msgTab === "Email") {
      if (!form.email) {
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
        const senderDisplayName = user?.displayName || user?.name || user?.email?.split("@")[0] || "Agent";
        // sendEmail now creates the Activity record server-side too.
        await sendEmail({
          to: form.email,
          subject: renderedSubject || emailSubject.trim(),
          text: text,
          subAccountId: accountId,
          contactId,
          senderName: senderDisplayName,
          senderPhoto: user?.photoURL || "",
          mailboxProvider: mailboxProvider || undefined,
        });

        setEmailSubject("");
        setMsgInput("");

        const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success(`Email sent to ${form.email}!`);
      } catch (err) {
        setMsgError(err.message || "Failed to send email");
        toast.error(err.message || "Failed to send email");
      } finally {
        setMsgSending(false);
      }
    } else if (msgTab === "Internal Comment" || msgTab === "Note") {
      try {
        const senderDisplayName = user?.displayName || user?.name || user?.email?.split("@")[0] || "Team Member";
        await _addDoc("Activity", {
          type: "note",
          title: "Internal Comment",
          description: text,
          contact_id: contactId,
          contact_name: `${form.first_name} ${form.last_name}`,
          sub_account_id: accountId,
          owner_email: user?.email || "system",
          owner_name: senderDisplayName,
          sender_id: user?.uid || user?.id || "",
          sender_name: senderDisplayName,
          sender_email: user?.email || "",
          sender_photo: user?.photoURL || "",
          visibility: "internal",
          direction: "internal",
          status: "completed",
          created_date: new Date().toISOString()
        });

        setMsgInput("");
        const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success("Internal note posted to stream");
      } catch (err) {
        setMsgError("Failed to post note");
      } finally {
        setMsgSending(false);
      }
    }
  };

  // Resends a message bubble that's marked "failed" / "undelivered", in place.
  const handleRetryMessage = async (msg) => {
    if (!msg || (msg.status !== "failed" && msg.status !== "undelivered")) return;

    setMessages(p => p.map(m => m.id === msg.id ? { ...m, status: "sending" } : m));
    setMsgError("");

    const isWhatsApp = msg.type === "WhatsApp";
    const activeFrom = selectedNumber || defaultNumber || twilioNumbers[0] || undefined;
    const formattedFrom = isWhatsApp
      ? (activeFrom ? (activeFrom.startsWith("whatsapp:") ? activeFrom : `whatsapp:${activeFrom}`) : undefined)
      : activeFrom;
    try {
      await sendSmsMessage({
        accountId,
        to: isWhatsApp ? `whatsapp:${form.phone}` : form.phone,
        from: formattedFrom,
        message: msg.content,
        contactId
      });
      setMessages(p => p.map(m => m.id === msg.id ? { ...m, status: "sent" } : m));
      toast.success("Message resent");
    } catch (err) {
      setMessages(p => p.map(m => m.id === msg.id ? { ...m, status: "failed" } : m));
      toast.error(err.message || "Retry failed");
    }
  };

  // Right Panel: Task Actions
  const handleAddTask = async () => {
    if (!taskTitle.trim()) return;
    try {
      await _addDoc("Activity", {
        type: "task",
        title: taskTitle.trim(),
        description: taskTitle.trim(),
        contact_id: contactId,
        sub_account_id: accountId,
        due_date: taskDueDate || "",
        status: "pending",
        created_date: new Date().toISOString()
      });
      setTaskTitle("");
      setTaskDueDate("");
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success("Task created");
    } catch (err) {
      toast.error("Failed to add task");
    }
  };

  const handleToggleTaskStatus = async (taskAct) => {
    const newStatus = taskAct.status === "completed" ? "pending" : "completed";
    try {
      await _updateDoc("Activity", taskAct.id, { status: newStatus });
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
    } catch (err) {
      toast.error("Failed to update task");
    }
  };

  const handleDeleteTask = async (taskId) => {
    try {
      await _deleteDoc("Activity", taskId);
      setActivities(prev => prev.filter(a => a.id !== taskId));
      toast.success("Task deleted");
    } catch (err) {
      toast.error("Failed to delete task");
    }
  };

  // Right Panel: Notes Actions
  const handleAddNote = async () => {
    if (!noteContent.trim()) return;
    const currentAuthUser = authUser || user || auth.currentUser;
    const currentUid = currentAuthUser?.uid || currentAuthUser?.id || "";
    const currentEmail = currentAuthUser?.email || "";
    const currentName = currentAuthUser?.full_name || currentAuthUser?.displayName || currentEmail || "Team Member";

    try {
      await _addDoc("Activity", {
        type: "note",
        title: "Note",
        description: noteContent.trim(),
        contact_id: contactId,
        sub_account_id: accountId,
        is_pinned: false,
        owner_email: currentEmail,
        owner_uid: currentUid,
        owner_name: currentName,
        visibility: "public",
        created_date: new Date().toISOString()
      });
      setNoteContent("");
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success("Note saved");
    } catch (err) {
      console.error("Failed to save note:", err);
      toast.error("Failed to save note");
    }
  };

  const handleTogglePinNote = async (noteAct) => {
    try {
      const isPinned = !noteAct.is_pinned;
      await _updateDoc("Activity", noteAct.id, { is_pinned: isPinned });
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success(isPinned ? "Note pinned to top" : "Note unpinned");
    } catch (err) {
      toast.error("Failed to pin note");
    }
  };

  const handleDeleteNote = async (noteId) => {
    if (confirm("Are you sure you want to delete this note?")) {
      try {
        await _deleteDoc("Activity", noteId);
        setActivities(prev => prev.filter(a => a.id !== noteId));
        toast.success("Note deleted");
      } catch (err) {
        toast.error("Failed to delete note");
      }
    }
  };

  const handleSaveEditNote = async (noteId) => {
    if (!editingNoteText.trim()) return;
    try {
      await _updateDoc("Activity", noteId, { description: editingNoteText.trim() });
      setEditingNoteId(null);
      setEditingNoteText("");
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success("Note updated");
    } catch (err) {
      toast.error("Failed to update note");
    }
  };

  // Contact Navigation Handlers
  const currentIndex = contactList.findIndex(c => c.id === contactId);
  const prevContact = currentIndex > 0 ? contactList[currentIndex - 1] : null;
  const nextContact = currentIndex >= 0 && currentIndex < contactList.length - 1 ? contactList[currentIndex + 1] : null;

  const handlePrevContact = () => {
    if (prevContact) {
      navigate(`/account/${accountId}/contacts/${prevContact.id}`);
    } else {
      toast.info("This is the first contact in your list");
    }
  };

  const handleNextContact = () => {
    if (nextContact) {
      navigate(`/account/${accountId}/contacts/${nextContact.id}`);
    } else {
      toast.info("This is the last contact in your list");
    }
  };

  // Appointment Handlers
  const handleBookAppointment = async (e) => {
    e?.preventDefault();
    if (!apptTitle.trim() || !apptDate) {
      toast.error("Please provide title and date for the appointment");
      return;
    }
    try {
      const payload = {
        title: apptTitle.trim(),
        date: apptDate,
        time: apptTime || "10:00",
        duration: apptDuration || "30",
        notes: apptNotes.trim(),
        status: "scheduled",
        contact_id: contactId,
        contact_name: `${form.first_name || ""} ${form.last_name || ""}`.trim() || "Contact",
        contact_email: form.email || "",
        contact_phone: form.phone || "",
        sub_account_id: accountId,
        created_date: new Date().toISOString()
      };
      const created = await _addDoc("Appointment", payload);
      setAppointments(prev => [created, ...prev]);

      // Log in Activity
      await _addDoc("Activity", {
        type: "appointment",
        title: `Appointment Booked: ${payload.title}`,
        description: `Scheduled for ${payload.date} at ${payload.time} (${payload.duration} mins). Notes: ${payload.notes || "None"}`,
        contact_id: contactId,
        contact_name: payload.contact_name,
        sub_account_id: accountId,
        owner_email: user?.email || "system",
        created_date: new Date().toISOString()
      });
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

      setShowApptModal(false);
      setApptTitle("");
      setApptDate("");
      setApptNotes("");
      toast.success("Appointment booked successfully");
    } catch (err) {
      console.error("Failed to book appointment:", err);
      toast.error("Failed to book appointment");
    }
  };

  const handleUpdateApptStatus = async (apptId, status) => {
    try {
      await _updateDoc("Appointment", apptId, { status });
      setAppointments(prev => prev.map(a => a.id === apptId ? { ...a, status } : a));
      toast.success(`Appointment status updated to ${status}`);
    } catch (err) {
      toast.error("Failed to update appointment");
    }
  };

  const handleDeleteAppt = async (apptId) => {
    if (!confirm("Cancel & remove this appointment?")) return;
    try {
      await _deleteDoc("Appointment", apptId);
      setAppointments(prev => prev.filter(a => a.id !== apptId));
      toast.success("Appointment removed");
    } catch (err) {
      toast.error("Failed to delete appointment");
    }
  };

  // Document Handlers
  const handleAddDocument = async (e) => {
    e?.preventDefault();
    if (!docTitle.trim()) {
      toast.error("Please enter a document title");
      return;
    }
    try {
      const payload = {
        title: docTitle.trim(),
        category: docCategory,
        url: docUrl.trim() || "#",
        notes: docNotes.trim(),
        contact_id: contactId,
        contact_name: `${form.first_name || ""} ${form.last_name || ""}`.trim(),
        sub_account_id: accountId,
        created_date: new Date().toISOString()
      };
      const created = await _addDoc("Document", payload);
      setDocuments(prev => [created, ...prev]);

      // Log in Activity
      await _addDoc("Activity", {
        type: "document",
        title: `Document Added: ${payload.title}`,
        description: `Category: ${payload.category}. Notes: ${payload.notes || "None"}`,
        contact_id: contactId,
        sub_account_id: accountId,
        owner_email: user?.email || "system",
        created_date: new Date().toISOString()
      });
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

      setShowDocModal(false);
      setDocTitle("");
      setDocUrl("");
      setDocNotes("");
      toast.success("Document added");
    } catch (err) {
      console.error("Failed to add document:", err);
      toast.error("Failed to add document");
    }
  };

  const handleDeleteDoc = async (docId) => {
    if (!confirm("Delete this document?")) return;
    try {
      await _deleteDoc("Document", docId);
      setDocuments(prev => prev.filter(d => d.id !== docId));
      toast.success("Document deleted");
    } catch (err) {
      toast.error("Failed to delete document");
    }
  };

  // Payment Handlers
  const handleAddPayment = async (e) => {
    e?.preventDefault();
    if (!payAmount || isNaN(Number(payAmount))) {
      toast.error("Please enter a valid payment amount");
      return;
    }
    try {
      const payload = {
        amount: Number(payAmount),
        description: payDescription.trim() || "Service Payment",
        status: payStatus,
        method: payMethod,
        contact_id: contactId,
        contact_name: `${form.first_name || ""} ${form.last_name || ""}`.trim(),
        contact_email: form.email || "",
        sub_account_id: accountId,
        created_date: new Date().toISOString()
      };
      const created = await _addDoc("Payment", payload);
      setPayments(prev => [created, ...prev]);

      // Log in Activity
      await _addDoc("Activity", {
        type: "payment",
        title: `Payment Recorded: $${payload.amount.toLocaleString()} (${payload.status})`,
        description: `${payload.description} via ${payload.method}`,
        contact_id: contactId,
        sub_account_id: accountId,
        owner_email: user?.email || "system",
        created_date: new Date().toISOString()
      });
      const acts = await _getDocs("Activity", { contact_id: contactId, sub_account_id: accountId });
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

      setShowPaymentModal(false);
      setPayAmount("");
      setPayDescription("");
      toast.success("Payment recorded");
    } catch (err) {
      console.error("Failed to record payment:", err);
      toast.error("Failed to record payment");
    }
  };

  const handleUpdatePaymentStatus = async (payId, status) => {
    try {
      await _updateDoc("Payment", payId, { status });
      setPayments(prev => prev.map(p => p.id === payId ? { ...p, status } : p));
      toast.success(`Payment marked as ${status}`);
    } catch (err) {
      toast.error("Failed to update payment");
    }
  };

  const handleDeletePayment = async (payId) => {
    if (!confirm("Delete this payment record?")) return;
    try {
      await _deleteDoc("Payment", payId);
      setPayments(prev => prev.filter(p => p.id !== payId));
      toast.success("Payment record deleted");
    } catch (err) {
      toast.error("Failed to delete payment");
    }
  };

  // Filtered lists for right panel
  const filteredActivities = useMemo(() => {
    return activities.filter(act => {
      if (activityFilter === "sms") return act.type === "sms";
      if (activityFilter === "email") return act.type === "email";
      if (activityFilter === "notes") return act.type === "note";
      if (activityFilter === "tasks") return act.type === "task";
      return true;
    });
  }, [activities, activityFilter]);

  const taskActivities = useMemo(() => {
    return activities
      .filter(a => a.type === "task")
      .filter(a => {
        if (taskFilter === "open") return a.status !== "completed";
        if (taskFilter === "completed") return a.status === "completed";
        return true;
      });
  }, [activities, taskFilter]);

  const userNotes = useMemo(() => {
    return activities
      .filter(a => a.type === "note")
      .sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0));
  }, [activities]);

  if (!contact) {
    return (
      <div className="flex items-center justify-center h-full bg-background">
        <div className="flex flex-col items-center gap-2">
          <div className="w-8 h-8 border-3 border-primary border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-muted-foreground">Loading contact profile...</p>
        </div>
      </div>
    );
  }

  const fullName = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || "Contact Profile";

  return (
    <div className="flex flex-col h-full bg-background overflow-hidden min-h-0">

      {/* 3-Column GoHighLevel Main View (user-resizable) */}
      <ResizablePanelGroup direction="horizontal" autoSaveId="contact-detail-layout" className="flex-1 overflow-hidden min-h-0">

        {/* LEFT COLUMN: Contact Details Panel */}
        <ResizablePanel defaultSize={26} minSize={15} maxSize={45}>
        <ContactDetailsPanel
          contact={contact}
          form={form}
          formErrors={formErrors}
          onFieldChange={handleFieldChange}
          onFieldCommit={persistField}
          onCustomValuesCommit={persistCustomValues}
          tags={tags}
          tagInput={tagInput}
          setTagInput={setTagInput}
          onAddTag={handleAddTag}
          onRemoveTag={removeTag}
          tagsMeta={subAccountData?.tags_meta || []}
          dnd={dnd}
          onToggleDndMaster={toggleDndMaster}
          onToggleDndChannel={toggleDndChannel}
          customFields={customFields}
          customValues={customValues}
          setCustomValues={setCustomValues}
          countries={COUNTRIES}
          timezones={TIMEZONES}
          teamMembers={teamMembers}
          onPrevContact={handlePrevContact}
          onNextContact={handleNextContact}
          onAuditLogs={() => setRightPanel("Activity")}
          onSave={handleSaveContact}
          saving={saving}
          onBack={() => navigate(`/account/${accountId}/contacts`)}
          onDelete={handleDeleteContact}
          onCall={() => {
            if (contact?.phone) {
              requestDialer(contact.phone, true);
            } else {
              toast.error("This contact does not have a phone number");
            }
          }}
          onEmail={() => setMsgTab("Email")}
          onSms={() => setMsgTab("SMS")}
        />
        </ResizablePanel>

        <ResizableHandle withHandle />

        {/* MIDDLE COLUMN: Omni-Channel Conversation Stream */}
        <ResizablePanel defaultSize={showRightPanel ? 48 : 74} minSize={25} className="h-full min-h-0 flex flex-col overflow-hidden">
        <ConversationPanel
          contact={mergedContact}
          messages={messages}
          msgTab={msgTab}
          setMsgTab={setMsgTab}
          msgInput={msgInput}
          setMsgInput={setMsgInput}
          emailSubject={emailSubject}
          setEmailSubject={setEmailSubject}
          mailboxProvider={mailboxProvider}
          onMailboxProviderChange={setMailboxProvider}
          selectedNumber={selectedNumber}
          setSelectedNumber={setSelectedNumber}
          defaultNumber={defaultNumber}
          twilioNumbers={twilioNumbers}
          msgSending={msgSending}
          msgError={msgError}
          onSend={sendMsg}
          onRetry={handleRetryMessage}
          onCall={() => {
            const ph = mergedContact?.phone || contact?.phone;
            if (ph) {
              requestDialer(ph, true);
            } else {
              toast.error("This contact does not have a phone number");
            }
          }}
          user={user}
          staffList={teamMembers}
          starred={starred}
          onToggleStar={handleToggleStar}
          onDelete={handleDeleteContact}
          onOpenBusinessTab={() => {
            if (!showRightPanel) setShowRightPanel(true);
            setRightPanel("Associations");
          }}
          showContextPanel={showRightPanel}
          onToggleContextPanel={() => setShowRightPanel(p => !p)}
          snippets={snippets}
          accountId={accountId}
          onOpenContact={() => navigate(`/account/${accountId}/conversations?contactId=${contact?.id}`)}
        />

        </ResizablePanel>

        {showRightPanel && (
          <>
            <ResizableHandle withHandle />

            {/* RIGHT COLUMN: Activities, Tasks Checklist, Notes Management, Associations */}
            <ResizablePanel defaultSize={26} minSize={15} maxSize={45}>
            <div className="h-full bg-white flex flex-col overflow-hidden border-l border-border">

          {/* Tab Navigation Icons */}
          <div className="flex items-center justify-between px-2 py-2 border-b border-border bg-white flex-shrink-0">
            {RightIcons.map(({ icon: Icon, label }) => (
              <button
                key={label}
                type="button"
                onClick={() => setRightPanel(label)}
                title={label}
                className={cn(
                  "flex flex-col items-center p-2 rounded-lg transition-colors",
                  rightPanel === label
                    ? "bg-primary/10 text-primary font-bold shadow-xs"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                )}
              >
                <Icon className="w-4 h-4" />
              </button>
            ))}
          </div>

          {/* Panel Header */}
          <div className="px-4 py-2.5 border-b border-border bg-muted/20 flex items-center justify-between flex-shrink-0">
            <h3 className="text-xs font-bold text-foreground uppercase tracking-wider">{rightPanel}</h3>
            {rightPanel === "Tasks" && (
              <div className="flex gap-1">
                {["open", "completed", "all"].map(f => (
                  <button
                    key={f}
                    onClick={() => setTaskFilter(f)}
                    className={cn(
                      "px-2 py-0.5 text-[10px] font-bold rounded capitalize",
                      taskFilter === f ? "bg-primary text-white" : "text-muted-foreground hover:bg-muted"
                    )}
                  >
                    {f}
                  </button>
                ))}
              </div>
            )}
            {rightPanel === "Activity" && (
              <select
                value={activityFilter}
                onChange={e => setActivityFilter(e.target.value)}
                className="text-[11px] border border-border rounded px-1.5 py-0.5 bg-white outline-none"
              >
                <option value="all">All Events</option>
                <option value="sms">SMS</option>
                <option value="email">Email</option>
                <option value="notes">Notes</option>
                <option value="tasks">Tasks</option>
              </select>
            )}
          </div>

          {/* Panel Scrollable Content */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">

            {/* 1. ACTIVITY TIMELINE */}
            {rightPanel === "Activity" && (
              filteredActivities.length > 0 ? (
                <div className="space-y-2.5">
                  {filteredActivities.map(act => (
                    <div key={act.id} className="border border-border/80 rounded-xl p-2.5 text-xs bg-white shadow-xs">
                      <div className="flex items-start justify-between gap-1.5 mb-1">
                        <span className="font-semibold text-foreground">{act.title}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground uppercase font-bold">
                          {act.type}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground whitespace-pre-wrap">
                        {act.type === "call" && (act.duration_seconds != null || act.duration != null) && (!act.description || act.description.includes("0m 0s"))
                          ? `Duration: ${formatCallDuration(act.duration_seconds ?? act.duration)}`
                          : act.description}
                      </p>
                      {act.type === "call" && (act.has_recording || act.recording_sid || act.last_recording_sid || act.recording_url || act.audio_url) && (
                        <div className="mt-2 pt-1.5 border-t border-border/50">
                          <RecordingPlayer
                            recording={{
                              id: act.recording_sid || act.last_recording_sid || act.id,
                              recording_sid: act.recording_sid || act.last_recording_sid,
                              recording_url: act.recording_url || act.audio_url,
                              duration_seconds: act.duration_seconds ?? act.duration ?? 0,
                            }}
                            compact
                            className="mt-1"
                          />
                        </div>
                      )}
                      <p className="text-[10px] text-muted-foreground/80 mt-1.5">
                        {new Date(act.created_date).toLocaleString()}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-12 text-muted-foreground text-xs">
                  No activity records logged
                </div>
              )
            )}

            {/* 2. TASKS CHECKLIST */}
            {rightPanel === "Tasks" && (
              <div className="space-y-3.5">
                {/* Add Task Box */}
                <div className="border border-border rounded-xl p-3 bg-muted/20 space-y-2">
                  <p className="text-xs font-bold text-foreground">Create Task</p>
                  <input
                    placeholder="Task title..."
                    value={taskTitle}
                    onChange={e => setTaskTitle(e.target.value)}
                    className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary bg-white"
                  />
                  <input
                    type="date"
                    value={taskDueDate}
                    onChange={e => setTaskDueDate(e.target.value)}
                    className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleAddTask}
                    disabled={!taskTitle.trim()}
                    className="w-full py-1.5 bg-primary text-white rounded-lg text-xs font-bold hover:bg-primary/90 disabled:opacity-50"
                  >
                    Add Task
                  </button>
                </div>

                {/* Tasks List */}
                <div className="space-y-2">
                  {taskActivities.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-6">No tasks in this view</p>
                  ) : (
                    taskActivities.map(t => {
                      const isCompleted = t.status === "completed";
                      const isOverdue = t.due_date && new Date(t.due_date) < new Date() && !isCompleted;
                      const isToday = t.due_date && new Date(t.due_date).toDateString() === new Date().toDateString();

                      return (
                        <div
                          key={t.id}
                          className={cn(
                            "flex items-start justify-between gap-2 border rounded-xl p-2.5 transition-colors bg-white",
                            isCompleted ? "border-border/60 bg-muted/20" : "border-border"
                          )}
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={isCompleted}
                              onChange={() => handleToggleTaskStatus(t)}
                              className="mt-0.5 rounded text-primary focus:ring-primary h-3.5 w-3.5"
                            />
                            <div>
                              <p className={cn("text-xs font-medium text-foreground", isCompleted && "line-through text-muted-foreground")}>
                                {t.title}
                              </p>
                              {t.due_date && (
                                <span
                                  className={cn(
                                    "inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded mt-1",
                                    isOverdue
                                      ? "bg-red-50 text-red-700 border border-red-200"
                                      : isToday
                                        ? "bg-amber-50 text-amber-700 border border-amber-200"
                                        : "bg-muted text-muted-foreground"
                                  )}
                                >
                                  Due: {t.due_date} {isOverdue && "(Overdue)"}
                                </span>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDeleteTask(t.id)}
                            className="p-1 text-muted-foreground hover:text-red-600 rounded"
                            title="Delete Task"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* 3. NOTES MANAGEMENT */}
            {rightPanel === "Notes" && (
              <div className="space-y-3.5">
                {/* Add Note Box */}
                <div className="border border-border rounded-xl p-3 bg-muted/20 space-y-2">
                  <p className="text-xs font-bold text-foreground">Add Note</p>
                  <textarea
                    placeholder="Write note content..."
                    value={noteContent}
                    onChange={e => setNoteContent(e.target.value)}
                    rows={3}
                    className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary resize-none bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleAddNote}
                    disabled={!noteContent.trim()}
                    className="w-full py-1.5 bg-primary text-white rounded-lg text-xs font-bold hover:bg-primary/90 disabled:opacity-50"
                  >
                    Save Note
                  </button>
                </div>

                {/* Notes List */}
                <div className="space-y-2.5">
                  {userNotes.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-6">No notes recorded yet</p>
                  ) : (
                    userNotes.map(n => {
                      return (
                      <div
                        key={n.id}
                        className={cn(
                          "border rounded-xl p-3 bg-white space-y-2 transition-all shadow-xs",
                          n.is_pinned ? "border-amber-300 bg-amber-50/20" : "border-border"
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {n.is_pinned && (
                              <span className="flex items-center gap-0.5 text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">
                                <Pin className="w-2.5 h-2.5" /> Pinned
                              </span>
                            )}
                            <span className="text-[10px] text-muted-foreground">
                              {new Date(n.created_date).toLocaleString()}
                            </span>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleTogglePinNote(n)}
                              className={cn("p-1 rounded hover:bg-muted", n.is_pinned ? "text-amber-600 font-bold" : "text-muted-foreground")}
                              title={n.is_pinned ? "Unpin Note" : "Pin Note"}
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(n.id);
                                setEditingNoteText(n.description);
                              }}
                              className="p-1 text-muted-foreground hover:text-foreground rounded"
                              title="Edit Note"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteNote(n.id)}
                              className="p-1 text-muted-foreground hover:text-red-600 rounded"
                              title="Delete Note"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {editingNoteId === n.id ? (
                          <div className="space-y-1.5 pt-1">
                            <textarea
                              value={editingNoteText}
                              onChange={e => setEditingNoteText(e.target.value)}
                              rows={2}
                              className="w-full border border-input rounded p-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                            />
                            <div className="flex justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingNoteId(null)}
                                className="px-2 py-0.5 text-[11px] border border-border rounded"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveEditNote(n.id)}
                                className="px-2 py-0.5 text-[11px] bg-primary text-white rounded font-bold"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-xs text-foreground whitespace-pre-wrap leading-relaxed">
                            {n.description}
                          </p>
                        )}

                        {/* Note Author Attribution Footer */}
                        <div className="pt-2 border-t border-border/40 flex items-center justify-between text-[11px] text-muted-foreground">
                          <span className="flex items-center gap-1 font-medium truncate">
                            <Users className="w-3 h-3 text-primary flex-shrink-0" />
                            <span>Created by: <strong className="text-foreground font-semibold">{n.owner_name || n.owner_email || "Team Member"}</strong></span>
                          </span>
                        </div>
                      </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* 4. ASSOCIATIONS (Company & Opportunities) */}
            {rightPanel === "Associations" && (
              <div className="space-y-4">
                {/* Associated Business / Company */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-foreground">Associated Business</p>
                    {form.company && (
                      <span className="text-[10px] text-emerald-600 font-bold bg-emerald-50 px-2 py-0.5 rounded">
                        Linked
                      </span>
                    )}
                  </div>

                  {form.company ? (
                    <div className="border border-border rounded-xl p-3 bg-white space-y-2 shadow-xs">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-blue-600/10 text-blue-600 flex items-center justify-center font-bold text-xs">
                          {form.company.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-foreground truncate">{form.company}</p>
                          {form.job_title && (
                            <p className="text-[10px] text-muted-foreground truncate">{form.job_title}</p>
                          )}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-border flex items-center justify-between text-[11px] text-muted-foreground">
                        {form.website ? (
                          <a
                            href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-primary hover:underline flex items-center gap-1 truncate max-w-[150px]"
                          >
                            <Globe className="w-3 h-3 flex-shrink-0" />
                            <span className="truncate">{form.website.replace(/^https?:\/\//, "")}</span>
                          </a>
                        ) : (
                          <span>No website</span>
                        )}
                        <button
                          type="button"
                          onClick={() => navigate(`/account/${accountId}/contacts?tab=Business`)}
                          className="text-primary font-semibold hover:underline"
                        >
                          View Business ↗
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="border border-dashed border-border rounded-xl p-4 text-center bg-muted/20 space-y-2">
                      <Building2 className="w-5 h-5 text-muted-foreground mx-auto" />
                      <p className="text-xs text-muted-foreground">No business associated with this contact.</p>
                      <button
                        type="button"
                        onClick={() => navigate(`/account/${accountId}/contacts?tab=Business`)}
                        className="text-xs text-primary font-bold hover:underline"
                      >
                        + Add or Link Business
                      </button>
                    </div>
                  )}
                </div>

                {/* Associated Opportunities */}
                <div className="space-y-2 pt-2 border-t border-border">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-foreground">Associated Opportunities</p>
                    <button
                      type="button"
                      onClick={() => navigate(`/account/${accountId}/opportunities`)}
                      className="text-[11px] text-primary hover:underline font-semibold"
                    >
                      View Pipeline ↗
                    </button>
                  </div>

                {deals.length === 0 ? (
                  <div className="text-center py-10 text-muted-foreground text-xs space-y-1">
                    <p>No active opportunities associated with this contact.</p>
                  </div>
                ) : (
                  deals.map(d => (
                    <div key={d.id} className="border border-border rounded-xl p-3 bg-white space-y-1 shadow-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-xs text-foreground">{d.title}</span>
                        <span className="font-bold text-xs text-emerald-600">
                          ${Number(d.value || 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <span className="text-[10px] bg-muted px-2 py-0.5 rounded font-medium text-muted-foreground">
                          Stage: {d.stage}
                        </span>
                        <span className={cn("text-[10px] px-2 py-0.5 rounded font-semibold capitalize", d.status === "won" ? "bg-emerald-50 text-emerald-700" : d.status === "lost" ? "bg-rose-50 text-rose-700" : "bg-blue-50 text-blue-700")}>
                          {d.status}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
              </div>
            )}

            {/* 5. APPOINTMENTS */}
            {rightPanel === "Appointments" && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-foreground">
                    Appointments ({appointments.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowApptModal(true)}
                    className="flex items-center gap-1 px-2.5 py-1 bg-primary text-primary-foreground rounded-lg text-xs font-semibold hover:bg-primary/90 transition-all cursor-pointer shadow-xs"
                  >
                    <Plus className="w-3.5 h-3.5" /> Book Appointment
                  </button>
                </div>

                {/* Book Appointment Modal / Box */}
                {showApptModal && (
                  <form onSubmit={handleBookAppointment} className="border border-primary/30 rounded-xl p-3 bg-primary/5 space-y-2.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-foreground">Book New Appointment</p>
                      <button type="button" onClick={() => setShowApptModal(false)} className="text-muted-foreground hover:text-foreground">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      placeholder="Appointment title (e.g. Discovery Call)..."
                      value={apptTitle}
                      onChange={e => setApptTitle(e.target.value)}
                      required
                      className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Date</label>
                        <input
                          type="date"
                          value={apptDate}
                          onChange={e => setApptDate(e.target.value)}
                          required
                          className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Time</label>
                        <input
                          type="time"
                          value={apptTime}
                          onChange={e => setApptTime(e.target.value)}
                          className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Duration</label>
                        <select
                          value={apptDuration}
                          onChange={e => setApptDuration(e.target.value)}
                          className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                        >
                          <option value="15">15 mins</option>
                          <option value="30">30 mins</option>
                          <option value="45">45 mins</option>
                          <option value="60">60 mins</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Notes</label>
                        <input
                          placeholder="Optional notes..."
                          value={apptNotes}
                          onChange={e => setApptNotes(e.target.value)}
                          className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowApptModal(false)}
                        className="px-2.5 py-1 text-xs border border-border rounded-lg hover:bg-muted cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3.5 py-1 text-xs bg-primary text-primary-foreground font-bold rounded-lg hover:bg-primary/90 shadow-xs cursor-pointer"
                      >
                        Save Appointment
                      </button>
                    </div>
                  </form>
                )}

                {/* Appointments List */}
                <div className="space-y-2">
                  {appointments.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground text-xs space-y-1">
                      <Calendar className="w-8 h-8 text-muted-foreground/40 mx-auto mb-1" />
                      <p>No appointments booked for this contact.</p>
                    </div>
                  ) : (
                    appointments.map(a => {
                      const isCompleted = a.status === "completed";
                      const isCancelled = a.status === "cancelled";
                      return (
                        <div
                          key={a.id}
                          className={cn(
                            "border rounded-xl p-3 bg-white space-y-1.5 shadow-xs transition-colors",
                            isCompleted ? "border-emerald-200 bg-emerald-50/20" : isCancelled ? "border-border/60 opacity-60" : "border-border"
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-bold text-xs text-foreground">{a.title}</p>
                              <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                                <Calendar className="w-3 h-3 text-primary flex-shrink-0" />
                                <span>{a.date} at {a.time} ({a.duration}m)</span>
                              </p>
                            </div>
                            <span
                              className={cn(
                                "text-[10px] font-bold px-2 py-0.5 rounded capitalize",
                                isCompleted
                                  ? "bg-emerald-100 text-emerald-800"
                                  : isCancelled
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-blue-100 text-blue-800"
                              )}
                            >
                              {a.status}
                            </span>
                          </div>

                          {a.notes && (
                            <p className="text-[11px] text-muted-foreground bg-muted/30 p-1.5 rounded text-xs leading-relaxed">
                              {a.notes}
                            </p>
                          )}

                          <div className="flex items-center justify-end gap-1 pt-1 border-t border-border/50 text-xs">
                            {!isCompleted && !isCancelled && (
                              <button
                                type="button"
                                onClick={() => handleUpdateApptStatus(a.id, "completed")}
                                className="px-2 py-0.5 text-[10px] text-emerald-700 bg-emerald-50 hover:bg-emerald-100 font-semibold rounded cursor-pointer"
                              >
                                Mark Completed
                              </button>
                            )}
                            {!isCancelled && !isCompleted && (
                              <button
                                type="button"
                                onClick={() => handleUpdateApptStatus(a.id, "cancelled")}
                                className="px-2 py-0.5 text-[10px] text-amber-700 bg-amber-50 hover:bg-amber-100 font-semibold rounded cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteAppt(a.id)}
                              className="p-1 text-muted-foreground hover:text-rose-600 rounded cursor-pointer"
                              title="Delete Appointment"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* 6. DOCUMENTS */}
            {rightPanel === "Documents" && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-foreground">
                    Documents & Files ({documents.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowDocModal(true)}
                    className="flex items-center gap-1 px-2.5 py-1 bg-primary text-primary-foreground rounded-lg text-xs font-semibold hover:bg-primary/90 transition-all cursor-pointer shadow-xs"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Document
                  </button>
                </div>

                {/* Add Document Box */}
                {showDocModal && (
                  <form onSubmit={handleAddDocument} className="border border-primary/30 rounded-xl p-3 bg-primary/5 space-y-2.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-foreground">Attach Document</p>
                      <button type="button" onClick={() => setShowDocModal(false)} className="text-muted-foreground hover:text-foreground">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      placeholder="Document title (e.g. Master Services Agreement)..."
                      value={docTitle}
                      onChange={e => setDocTitle(e.target.value)}
                      required
                      className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Category</label>
                        <select
                          value={docCategory}
                          onChange={e => setDocCategory(e.target.value)}
                          className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                        >
                          <option value="Contract">Contract</option>
                          <option value="Proposal">Proposal</option>
                          <option value="Invoice">Invoice</option>
                          <option value="ID Verification">ID Verification</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Link / URL</label>
                        <input
                          placeholder="https://..."
                          value={docUrl}
                          onChange={e => setDocUrl(e.target.value)}
                          className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                        />
                      </div>
                    </div>
                    <div>
                      <input
                        placeholder="Optional notes..."
                        value={docNotes}
                        onChange={e => setDocNotes(e.target.value)}
                        className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white focus:ring-1 focus:ring-primary"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowDocModal(false)}
                        className="px-2.5 py-1 text-xs border border-border rounded-lg hover:bg-muted cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3.5 py-1 text-xs bg-primary text-primary-foreground font-bold rounded-lg hover:bg-primary/90 shadow-xs cursor-pointer"
                      >
                        Save Document
                      </button>
                    </div>
                  </form>
                )}

                {/* Documents List */}
                <div className="space-y-2">
                  {documents.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground text-xs space-y-1">
                      <FileText className="w-8 h-8 text-muted-foreground/40 mx-auto mb-1" />
                      <p>No documents uploaded for this contact.</p>
                    </div>
                  ) : (
                    documents.map(d => (
                      <div
                        key={d.id}
                        className="border border-border rounded-xl p-3 bg-white space-y-1 shadow-xs hover:border-primary/40 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2">
                            <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0 mt-0.5">
                              <FileText className="w-3.5 h-3.5" />
                            </div>
                            <div>
                              <p className="font-bold text-xs text-foreground">{d.title}</p>
                              <div className="flex items-center gap-2 mt-0.5 text-[10px] text-muted-foreground">
                                <span className="bg-muted px-1.5 py-0.2 rounded font-medium">{d.category}</span>
                                <span>{new Date(d.created_date).toLocaleDateString()}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1">
                            {d.url && d.url !== "#" && (
                              <a
                                href={d.url.startsWith("http") ? d.url : `https://${d.url}`}
                                target="_blank"
                                rel="noreferrer"
                                className="p-1 text-primary hover:bg-primary/10 rounded"
                                title="Open Link"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteDoc(d.id)}
                              className="p-1 text-muted-foreground hover:text-rose-600 rounded cursor-pointer"
                              title="Delete Document"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {d.notes && (
                          <p className="text-[11px] text-muted-foreground pl-9 leading-relaxed">
                            {d.notes}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* 7. PAYMENTS */}
            {rightPanel === "Payments" && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-foreground">
                    Payments & Invoices ({payments.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPaymentModal(true)}
                    className="flex items-center gap-1 px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-xs font-semibold hover:bg-emerald-700 transition-all cursor-pointer shadow-xs"
                  >
                    <Plus className="w-3.5 h-3.5" /> Record Payment
                  </button>
                </div>

                {/* Record Payment Form */}
                {showPaymentModal && (
                  <form onSubmit={handleAddPayment} className="border border-emerald-300 rounded-xl p-3 bg-emerald-50/30 space-y-2.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-foreground">Record Payment / Invoice</p>
                      <button type="button" onClick={() => setShowPaymentModal(false)} className="text-muted-foreground hover:text-foreground">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Amount ($)</label>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="0.00"
                          value={payAmount}
                          onChange={e => setPayAmount(e.target.value)}
                          required
                          className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white focus:ring-1 focus:ring-emerald-500 font-bold"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-muted-foreground block mb-0.5">Status</label>
                        <select
                          value={payStatus}
                          onChange={e => setPayStatus(e.target.value)}
                          className="w-full border border-input rounded-lg px-2 py-1.5 text-xs outline-none bg-white focus:ring-1 focus:ring-emerald-500"
                        >
                          <option value="paid">Paid</option>
                          <option value="pending">Pending</option>
                          <option value="due">Due</option>
                        </select>
                      </div>
                    </div>
                    <input
                      placeholder="Description (e.g. Monthly Retainer)..."
                      value={payDescription}
                      onChange={e => setPayDescription(e.target.value)}
                      className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white focus:ring-1 focus:ring-emerald-500"
                    />
                    <div>
                      <label className="text-[10px] text-muted-foreground block mb-0.5">Payment Method</label>
                      <select
                        value={payMethod}
                        onChange={e => setPayMethod(e.target.value)}
                        className="w-full border border-input rounded-lg px-2 py-1 text-xs outline-none bg-white focus:ring-1 focus:ring-emerald-500"
                      >
                        <option value="Credit Card">Credit Card</option>
                        <option value="Stripe">Stripe</option>
                        <option value="Bank Wire">Bank Wire</option>
                        <option value="Cash">Cash</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowPaymentModal(false)}
                        className="px-2.5 py-1 text-xs border border-border rounded-lg hover:bg-muted cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3.5 py-1 text-xs bg-emerald-600 text-white font-bold rounded-lg hover:bg-emerald-700 shadow-xs cursor-pointer"
                      >
                        Save Payment
                      </button>
                    </div>
                  </form>
                )}

                {/* Payments List */}
                <div className="space-y-2">
                  {payments.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground text-xs space-y-1">
                      <DollarSign className="w-8 h-8 text-muted-foreground/40 mx-auto mb-1" />
                      <p>No transactions or payments recorded.</p>
                    </div>
                  ) : (
                    payments.map(p => {
                      const isPaid = p.status === "paid";
                      return (
                        <div
                          key={p.id}
                          className="border border-border rounded-xl p-3 bg-white space-y-1.5 shadow-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-sm text-emerald-600">
                              ${Number(p.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span
                                className={cn(
                                  "text-[10px] font-bold px-2 py-0.5 rounded capitalize",
                                  isPaid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                                )}
                              >
                                {p.status}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleDeletePayment(p.id)}
                                className="p-1 text-muted-foreground hover:text-rose-600 rounded cursor-pointer"
                                title="Delete Record"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-xs text-muted-foreground pt-1 border-t border-border/50">
                            <div>
                              <p className="font-medium text-foreground text-xs">{p.description}</p>
                              <p className="text-[10px]">{p.method} • {new Date(p.created_date).toLocaleDateString()}</p>
                            </div>
                            {!isPaid && (
                              <button
                                type="button"
                                onClick={() => handleUpdatePaymentStatus(p.id, "paid")}
                                className="text-[10px] text-emerald-700 bg-emerald-50 hover:bg-emerald-100 font-bold px-2 py-0.5 rounded cursor-pointer"
                              >
                                Mark Paid
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

          </div>
        </div>
        </ResizablePanel>
        </>
        )}

      </ResizablePanelGroup>

    </div>
  );
}