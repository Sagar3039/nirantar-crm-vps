import { db, auth, getStorageInstance, functions } from "@/lib/firebase";
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import AiInsightCard from "@/components/ai/AiInsightCard";
import { workflowCallable } from "@/lib/workflowsApi";
import { addAppointment, appointmentsOnVps, contactAppointments, deleteAppointment, updateAppointment } from "@/lib/appointmentsStore";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";
import { useParams, useNavigate, useLocation, Link } from "react-router-dom";
import { useState, useEffect, useRef, useMemo } from "react";
import { useAuth } from "@/lib/AuthContext";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import useConversationSender from "@/hooks/useConversationSender";
import { requestDialer } from "@/lib/dialerStore";
import { sendEmail } from "@/lib/emailService";
import { sendSmsMessage } from "@/lib/smsService";
import { renderTemplate } from "@/lib/templateRender";
import {
  ChevronRight, Calendar, FileText, DollarSign,
  Users, Clock, Edit3, Check, Pin, Trash2, Building2, Globe,
  Plus, ExternalLink, X, ArrowLeft, ChevronLeft, Star, Mail, Phone, MessageSquare, PhoneCall, PanelRight,
  MessagesSquare, Facebook, Instagram, UserPlus, Zap, RotateCw
} from "lucide-react";
import { PageTabs, Segmented, StatusPill, EmptyState } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { friendlySendError } from "@/lib/errorMessage";
import { formatCallDuration } from "@/lib/callUtils";
import { validateContactForm, addTagsCaseInsensitive, checkContactDuplicates } from "@/utils/validation";
import ContactDetailsPanel from "@/components/contacts/ContactDetailsPanel";
import ConversationPanel from "@/components/contacts/ConversationPanel";
import RecordingPlayer, { RecordingLockedNotice } from "@/components/recordings/RecordingPlayer";
import { canAccessRecordings } from "@/lib/recordingService";
import { getScopedUser } from "@/lib/permissions";
import { activityRecordingSid, stripRecordingUrls } from "@/lib/recordingPlayback";
import { pickMessageMeta } from "@/lib/messageInfoModel";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { collection, query, where, doc, getDoc, onSnapshot } from "firebase/firestore";
import { changeContactTags, deleteContact, updateContact } from "@/lib/contactsWrite";
import { confirmAction, promptText } from "@/components/app/confirm";
import { listAssignees, listContactPayments } from "@/lib/crmApi";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";
import ContactOpportunities from "@/components/pipeline/modal/ContactOpportunities";
import ContactContracts from "@/components/documents/manage/ContactContracts";
import { isSignDocument } from "@/components/documents/manage/manageModel";
import { contactFormDefaults, currencyForAccount } from "@/lib/localeDefaults";
import { formatMoney as formatMinor, toMinor } from "@/lib/money";
import { paymentRecordView } from "@/lib/paymentDisplay";
import { forgetContactCount } from "@/lib/contactsData";
import { usesPostgres, pgGetContact, watchContact, pgListCompanies, pgContactNeighbours, pgVerifyContactEmail } from "@/lib/contactsApi";
import ContactAuditLogDialog from "@/components/contacts/ContactAuditLogDialog";
import { _getDocs, _listDocs, _addDoc, _updateDoc, _deleteDoc, _getDoc } from "@/lib/firestoreCrud";
import { accountOnVps, vpsAdd, vpsDelete, vpsList, vpsWatch } from "@/lib/vpsRecords";
import { pgUploadFile } from "@/lib/marketingApi";
import { CONTACT_ACTIVITY_MAX, contactActivities, contactNeighbours, possibleDuplicates, watchContactActivities } from "@/lib/accountStats";
import { neighboursInList } from "@/lib/accountStatsModel";


// _getDocs / _addDoc / ... come from src/lib/firestoreCrud.js: same Firestore behaviour (with the audit stamp), and for a
// sub-account on the VPS the collections it serves go to the VPS API (src/lib/vpsRecords.js).
/** Value equality for change detection (strings compared trimmed, missing == ""). */
const normForDiff = (v) => (typeof v === "string" ? v.trim() : v ?? "");
const sameValue = (a, b) => JSON.stringify(normForDiff(a)) === JSON.stringify(normForDiff(b));
/** Firestore field-path segment that can be written as `parent.key` without escaping. */
const SAFE_PATH_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Applies a partial update (which may contain dotted `parent.child` paths) to a local copy of a
 * document, so state can be merged with what was written instead of being replaced by it.
 */
const applyPartial = (target, partial) => {
  const next = { ...(target || {}) };
  for (const [k, v] of Object.entries(partial || {})) {
    if (k.includes(".")) {
      const [parent, ...rest] = k.split(".");
      const child = rest.join(".");
      next[parent] = { ...(next[parent] && typeof next[parent] === "object" ? next[parent] : {}), [child]: v };
    } else {
      next[k] = v;
    }
  }
  return next;
};

const TIMEZONES = [
  "Asia/Calcutta", "America/New_York", "America/Los_Angeles",
  "America/Chicago", "Europe/London", "Europe/Paris", "Australia/Sydney"
];

const COUNTRIES = [
  "United States", "India", "United Kingdom", "Canada", "Australia", "Germany", "France"
];

// A contact with no country / time zone shows the viewer's own (India and IST for an Indian team), not the US.
const CONTACT_DEFAULTS = contactFormDefaults({ timezones: TIMEZONES, countries: COUNTRIES });

const DEFAULT_DND = {
  all: false,
  email: false,
  sms: false,
  calls: false,
  inbound: false,
  whatsapp: false,
  // website chat / Facebook Messenger / Instagram DMs (same keys as the Activity types and the workflow DND action)
  live_chat: false,
  facebook: false,
  instagram: false
};
const DND_CHANNEL_KEYS = Object.keys(DEFAULT_DND).filter((k) => k !== "all");

const ACTIVITY_ICONS = {
  call: PhoneCall,
  sms: MessageSquare,
  email: Mail,
  note: Edit3,
  task: Check,
  appointment: Calendar,
  meeting: Calendar,
  whatsapp: MessageSquare,
  live_chat: MessagesSquare,
  facebook: Facebook,
  instagram: Instagram,
  email_event: Mail,
  payment: DollarSign,
  document: FileText,
  lead_ad: Facebook, // Facebook / Instagram lead form (functions/src/leadAds)
  contact: UserPlus, // "Contact created" (written by the server for every new contact)
};


export default function ContactDetail() {
  const { accountId, contactId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user: authUser } = useAuth();
  // Listening to call recordings needs "Access Call Recordings" in this sub-account (or an admin role).
  const canPlayRecordings = canAccessRecordings(getScopedUser(authUser, accountId));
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
  // From number: picked by hand here, else the number this contact last talked with, else the sub-account default.
  const { selectedNumber, setSelectedNumber, fromChosen, conversationNumber } = useConversationSender({
    contactId, contact, numbers: twilioNumbers, defaultNumber,
  });
  const [msgSending, setMsgSending] = useState(false);
  const [msgError, setMsgError] = useState("");
  const [selectedMsgDetails, setSelectedMsgDetails] = useState(null);

  // Right Panel States (default to Conversation view as requested)
  const queryTab = new URLSearchParams(location.search).get("tab");
  const [rightPanel, setRightPanel] = useState(queryTab && queryTab !== "Conversation" ? queryTab : "Activity");
  const [mainView, setMainView] = useState(queryTab ? (queryTab === "Conversation" ? "Conversation" : "panel") : "Conversation");
  const [activities, setActivities] = useState([]);
  const [activityFilter, setActivityFilter] = useState("all");
  const [snippets, setSnippets] = useState([]);
  const [showRightPanel, setShowRightPanel] = useState(true);

  useEffect(() => {
    const tab = new URLSearchParams(location.search).get("tab");
    if (tab) {
      if (tab === "Conversation") setMainView("Conversation");
      else {
        setRightPanel(tab);
        setMainView("panel");
      }
    }
  }, [location.search]);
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
      } catch (err) {
        console.warn("ContactDetail: failed to save starred contact to localStorage:", err);
      }
      return next;
    });
  };

  const mergedContact = useMemo(() => {
    if (!contact) return null;
    return { ...contact, ...form };
  }, [contact, form]);

  // Team Members & Contact List Navigation
  const [teamMembers, setTeamMembers] = useState([]);
  // The contacts before / after this one (ids): in the list the person came from, else by date (newest first).
  const [neighbours, setNeighbours] = useState({ contactId: null, prevId: null, nextId: null, position: null, total: null });
  const [showAuditLogs, setShowAuditLogs] = useState(false);
  const [verifyingEmail, setVerifyingEmail] = useState(false);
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
  const [docMode, setDocMode] = useState("file"); // "file" | "link"
  const [docFile, setDocFile] = useState(null);
  const [docUploading, setDocUploading] = useState(false);
  const [docProgress, setDocProgress] = useState(0);

  // Payments: invoices / transactions from the Payments module (read through a callable),
  // plus read-only records from the old `Payment` collection.
  const [payments, setPayments] = useState([]);
  const [payData, setPayData] = useState({ loading: false, loaded: false, error: "", invoices: [], transactions: [] });

  // Workflows
  const [workflowRuns, setWorkflowRuns] = useState([]);
  const [availableWorkflows, setAvailableWorkflows] = useState([]);
  const [showAddWorkflowModal, setShowAddWorkflowModal] = useState(false);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [enrollingWorkflow, setEnrollingWorkflow] = useState(false);
  const [workflowBusyId, setWorkflowBusyId] = useState(null);

  // Companies / Associations
  const [subAccountCompanies, setSubAccountCompanies] = useState([]);
  const [showLinkCompanyModal, setShowLinkCompanyModal] = useState(false);
  const [selectedCompanyId, setSelectedCompanyId] = useState("");

  // Tasks created on the Tasks page (Task collection) for this contact
  const [directTasks, setDirectTasks] = useState([]);

  // Tasks & Notes
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDueDate, setTaskDueDate] = useState("");
  const [taskFilter, setTaskFilter] = useState("open"); // "all" | "open" | "completed"
  const [noteContent, setNoteContent] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [editingNoteText, setEditingNoteText] = useState("");

  const bottomRef = useRef(null);
  const contactRef = useRef(null);
  const baselineRef = useRef({});
  const selectedNumberRef = useRef("");
  const loadSeqRef = useRef(0);

  useEffect(() => { contactRef.current = contact; }, [contact]);
  useEffect(() => { selectedNumberRef.current = selectedNumber; }, [selectedNumber]);


  // Load Contact, Custom Fields, User, Activities, and Associated Deals
  const loadAll = async () => {
    // Another contact opened meanwhile: what is still loading for the previous one is dropped.
    const seq = ++loadSeqRef.current;
    const stale = () => loadSeqRef.current !== seq;
    try {
      // 1. This contact, shown as soon as it is there (the sub-account's other contacts are never loaded here)
      // A sub-account on PostgreSQL (contactsApiModel.js flag) reads the contact from the VPS API.
      // (Previous / next by date then needs the list the person came from: there is no Firestore cursor.)
      const onPg = usesPostgres(accountId);
      const snap = onPg ? null : await getDoc(doc(db, "Contact", contactId)).catch(() => null);
      const fromApi = onPg ? await pgGetContact(accountId, contactId).catch(() => null) : null;
      if (stale()) return;
      const stored = onPg ? fromApi : snap?.exists() && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
      const passed = location.state?.contact;
      const currentContact = stored || (passed?.id === contactId ? passed : null);

      // Previous / next: the list the person came from, else this contact's neighbours by date (one document each).
      // A VPS sub-account asks the server, with the list's filters and sort: "12 / 4,475" and across its pages.
      const listed = neighboursInList(location.state?.contactIds, contactId);
      if (onPg) {
        if (listed) setNeighbours({ contactId, ...listed, position: null, total: null });
        pgContactNeighbours(accountId, contactId, location.state?.listSpec || {})
          .then((n) => { if (n && !stale()) setNeighbours({ contactId, prevId: n.prevId, nextId: n.nextId, position: n.position, total: n.total }); })
          .catch((nErr) => console.warn("Previous / next contact could not be found:", nErr?.code || nErr?.message));
      } else if (listed) setNeighbours({ contactId, ...listed });
      else {
        setNeighbours({ contactId: null, prevId: null, nextId: null });
        contactNeighbours(accountId, stored ? snap : null)
          .then((n) => { if (!stale()) setNeighbours({ contactId, ...n }); })
          .catch((nErr) => console.warn("Previous / next contact could not be found:", nErr?.code || nErr?.message));
      }

      _getDoc("SubAccount", accountId)
        .then((subAcc) => { if (subAcc && !stale()) setSubAccountData(subAcc); })
        .catch((sErr) => console.warn("Sub-account could not be loaded:", sErr?.code || sErr?.message));

      if (currentContact) {
        setContact(currentContact);
        const initialForm = {
          first_name: currentContact.first_name || "",
          last_name: currentContact.last_name || "",
          email: currentContact.email || "",
          phone: currentContact.phone || "",
          additional_emails: Array.isArray(currentContact.additional_emails)
            ? currentContact.additional_emails
            : (currentContact.secondary_email ? [currentContact.secondary_email] : []),
          additional_phones: Array.isArray(currentContact.additional_phones)
            ? currentContact.additional_phones
            : (currentContact.secondary_phone ? [currentContact.secondary_phone] : []),
          date_of_birth: currentContact.date_of_birth || "",
          source: currentContact.source || "website",
          status: currentContact.status || "lead",
          company: currentContact.company || "",
          address: currentContact.address || "",
          city: currentContact.city || "",
          state: currentContact.state || "",
          postal_code: currentContact.postal_code || "",
          country: currentContact.country || CONTACT_DEFAULTS.country,
          website: currentContact.website || "",
          timezone: currentContact.timezone || CONTACT_DEFAULTS.timezone,
          job_title: currentContact.job_title || "",
          linkedin: currentContact.linkedin || "",
          assigned_to: currentContact.assigned_to || "",
          followers: currentContact.followers || []
        };
        // Snapshot of what the form started from: Save writes only the fields the user changed
        // since, so fields the backend changed meanwhile (DND opt-outs, workflow updates) survive.
        baselineRef.current = { ...initialForm, custom_fields: { ...(currentContact.custom_fields || {}) } };
        setForm(initialForm);
        setCustomValues(currentContact.custom_fields || {});
        setTags(Array.isArray(currentContact.tags) ? currentContact.tags : []);
        setDnd({ ...DEFAULT_DND, ...(currentContact.dnd_settings || {}) });
      }

      // 2. Load custom fields
      const cfs = await _listDocs("CustomField");
      if (stale()) return;
      setCustomFields((cfs || []).filter(f => (!f.sub_account_id || f.sub_account_id === accountId) && (!f.object_type || f.object_type === "Contact")));

      // 3. Load current user
      const currentUser = auth.currentUser;
      setUser(currentUser || { email: "admin@agency.com" });

      // 4. Team members of this sub-account (assignment pickers)
      try {
        const staff = await listAssignees(accountId);
        if (stale()) return;
        const members = staff.map((m) => ({ ...m, uid: m.id, full_name: m.name, display_name: m.name }));
        if (currentUser && !members.some((m) => m.id === currentUser.uid || (m.email && m.email === currentUser.email))) {
          const cName = currentUser.displayName || currentUser.email || "Me";
          members.push({ id: currentUser.uid, uid: currentUser.uid, email: currentUser.email, name: cName, full_name: cName, display_name: cName });
        }
        setTeamMembers(members);
      } catch (uErr) {
        console.warn("Failed to load team members:", uErr);
      }

      // 5. Activities: the live listener below fills the timeline (bounded, newest first)

      // 6. Tasks from the Task collection (the contact's opportunities load in <ContactOpportunities />)
      const contactTasks = await _getDocs("Task", { contact_id: contactId, sub_account_id: accountId }).catch(() => []);
      if (stale()) return;
      setDirectTasks(contactTasks || []);

      // 7. Load appointments
      try {
        const appts = await contactAppointments(accountId, contactId, () => _getDocs("Appointment", { contact_id: contactId, sub_account_id: accountId }));
        if (stale()) return;
        setAppointments((appts || []).sort((a, b) => new Date(b.start_time || b.date || b.created_date) - new Date(a.start_time || a.date || a.created_date)));
      } catch (aErr) {
        setAppointments([]);
      }

      // 8. Load documents
      try {
        const docList = accountOnVps(accountId)
          ? await vpsList(accountId, "ContactFile", { contact_id: contactId })
          : await _getDocs("Document", { contact_id: contactId, sub_account_id: accountId });
        if (stale()) return;
        // E-signature documents share the collection; they are listed under "Contracts" (ContactContracts).
        setDocuments((docList || []).filter((d) => !isSignDocument(d)));
      } catch (dErr) {
        setDocuments([]);
      }

      // 9. Load payments
      try {
        // the legacy Payment collection is Firebase-only; on the VPS payments are in the Payments tab (pay_* tables)
        const pmtList = accountOnVps(accountId) ? [] : await _getDocs("Payment", { contact_id: contactId, sub_account_id: accountId });
        if (stale()) return;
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

      // 11. Load workflows and enrollment runs
      try {
        const [runsSnap, autSnap] = await Promise.all([
          _getDocs("AutomationRun", { contact_id: contactId }),
          _getDocs("Automation", { sub_account_id: accountId })
        ]);
        if (stale()) return;
        const autMap = {};
        const autList = [];
        (autSnap || []).forEach((d) => {
          autMap[d.id] = d;
          if (!d.deleted_at && d.status === "active") autList.push(d);
        });
        setAvailableWorkflows(autList);
        const runs = (runsSnap || [])
          .map((d) => ({ ...d, automation_name: autMap[d.automation_id]?.name || autMap[d.automation_id]?.title || "Workflow" }))
          .sort((a, b) => new Date(b.created_at || b.created_date || 0) - new Date(a.created_at || a.created_date || 0));
        setWorkflowRuns(runs);
      } catch (wfErr) {
        setWorkflowRuns([]);
      }

      // 12. Load companies for association linking
      try {
        const comps = usesPostgres(accountId) ? await pgListCompanies(accountId) : await _getDocs("Company", { sub_account_id: accountId });
        setSubAccountCompanies(comps || []);
      } catch (cErr) {
        setSubAccountCompanies([]);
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
    setActivities([]);

    // Bounded: every entry of most contacts, the newest (plus all tasks and notes) of one with a very long history.
    const unsubscribe = watchContactActivities(accountId, contactId, (acts) => {
      try {
        const c = contactRef.current;
        const num = selectedNumberRef.current;

        // Keep full activity timeline in sync in real time
        setActivities([...acts].sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

        // Filter communication events: sms, whatsapp, email, call, and notes
        const validTypes = ["sms", "whatsapp", "email", "call", "note"];
        const streamActs = acts.filter(a => validTypes.includes(a.type));

        const serverMsgs = streamActs.map(a => {
          const isIncoming = a.direction === "inbound" || a.title?.includes("Received") || a.title?.includes("Inbound");
          // Call / voicemail descriptions may hold a Twilio recording link (older voicemails): never show it.
          let text = a.type === "call" || a.type === "voicemail" ? stripRecordingUrls(a.description) : a.description;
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
          let disposition = a.type === "call" && typeof a.disposition === "string" ? a.disposition : "";
          let callNotes = a.type === "call" && typeof a.notes === "string" ? a.notes : "";
          if (a.type === "call" && a.description && !disposition && !callNotes) {
            const dispMatch = a.description.match(/Disposition:\s*([^.]+)/i);
            if (dispMatch) disposition = dispMatch[1].trim();
            const notesMatch = a.description.match(/Notes:\s*(.+)/i);
            if (notesMatch) callNotes = notesMatch[1].trim();
          }

          // Recording SID only (SID fields or an old description); audio is fetched by SID through the proxy.
          const recordingSid = activityRecordingSid(a);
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
            has_recording: Boolean(a.has_recording || recordingSid),
            recording_sid: recordingSid,
            last_recording_sid: recordingSid,
            sub_account_id: a.sub_account_id || null,
            status: a.status || "delivered",
            error: typeof a.error === "string" ? a.error : "",
            error_code: a.error_code || a.delivery_error_code || "",
            from: a.type === "note" ? "team" : isIncoming ? (a.from_number || c?.phone) : (a.owner_email || num),
            to: isIncoming ? (a.to_number || num) : (c?.phone || c?.email),
            type: channelType,
            timestamp: new Date(a.created_date || a.timestamp || Date.now()).getTime(),
            visibility: a.visibility || "public",
            meta: pickMessageMeta(a), // the stored fields as they are, for the "⋮" menu's Message Info (read-only)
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
    const apply = (data) => {
      setContact(prev => ({ ...prev, ...data }));
      // Tags and DND are saved the moment they change, so the stored doc is authoritative
      // (e.g. a STOP reply sets dnd_settings.sms on the server).
      if (Array.isArray(data.tags)) setTags(data.tags);
      if (data.dnd_settings && typeof data.dnd_settings === "object") setDnd({ ...DEFAULT_DND, ...data.dnd_settings });
      setForm(f => ({
        ...f,
        phone: f.phone ? f.phone : (data.phone || ""),
        first_name: f.first_name ? f.first_name : (data.first_name || ""),
        last_name: f.last_name ? f.last_name : (data.last_name || ""),
        email: f.email ? f.email : (data.email || ""),
        additional_emails: f.additional_emails?.length
          ? f.additional_emails
          : (Array.isArray(data.additional_emails) ? data.additional_emails : []),
        additional_phones: f.additional_phones?.length
          ? f.additional_phones
          : (Array.isArray(data.additional_phones) ? data.additional_phones : []),
      }));
    };
    const onError = (err) => console.warn("Contact live update error:", err);
    // PostgreSQL sub-accounts: the API's live stream (contactsApi.watchContact) instead of onSnapshot.
    const unsub = usesPostgres(accountId)
      ? watchContact(accountId, contactId, apply, onError)
      : onSnapshot(doc(db, "Contact", contactId), (docSnap) => { if (docSnap.exists()) apply({ id: docSnap.id, ...docSnap.data() }); }, onError);
    return () => unsub();
  }, [contactId, accountId]);

  // Real-time listener for Snippets in this sub-account
  useEffect(() => {
    if (!accountId) return;
    const sortSnips = (list) => [...list].sort((a, b) => new Date(b.updated_date || b.created_date || 0) - new Date(a.updated_date || a.created_date || 0));
    if (accountOnVps(accountId)) {
      const off = vpsWatch(accountId, "Snippet", {}, (list) => setSnippets(sortSnips(list)), (err) => console.warn("Snippets could not be loaded:", err?.message));
      return () => off();
    }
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
    const previous = tags;
    setTags(updated);
    // Add / remove only the tags that changed so tags added elsewhere meanwhile are kept.
    const added = updated.filter(t => !previous.includes(t));
    const removed = previous.filter(t => !updated.includes(t));
    try {
      await changeContactTags(accountId, contact.id, { add: added, remove: removed });
      setContact(prev => {
        const cur = Array.isArray(prev?.tags) ? prev.tags : [];
        return { ...prev, tags: [...cur.filter(t => !removed.includes(t)), ...added.filter(t => !cur.includes(t))] };
      });
    } catch (err) {
      setTags(previous);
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
    const previous = dnd;
    setDnd(next);
    // Write only the channels that changed, so an opt-out recorded by the backend on another
    // channel (STOP / unsubscribe) is not reverted by this toggle.
    const patch = {};
    for (const [ch, val] of Object.entries(next)) {
      if (Boolean(previous?.[ch]) !== Boolean(val)) patch[`dnd_settings.${ch}`] = Boolean(val);
    }
    if (Object.keys(patch).length === 0) return;
    try {
      await updateContact(accountId, contact.id, patch);
      setContact(prev => applyPartial(prev, patch));
    } catch (err) {
      setDnd(previous);
      toast.error("Failed to save DND settings");
    }
  };

  const toggleDndMaster = (checked) => {
    persistDnd(Object.fromEntries(["all", ...DND_CHANNEL_KEYS].map((k) => [k, checked])));
  };

  const toggleDndChannel = (channel, checked) => {
    const next = { ...dnd, [channel]: checked };
    if (!checked) next.all = false;
    else if (DND_CHANNEL_KEYS.every((k) => next[k])) next.all = true;
    persistDnd(next);
  };

  /** Another contact with this phone or email (looked up by those two, never by reading the whole list). */
  const findDuplicate = async (phone, email) => {
    const deduplicationSettings = subAccountData?.deduplication_settings;
    if (deduplicationSettings?.allow_duplicates === true) return { hasDuplicate: false };
    let contacts = [];
    try {
      contacts = await possibleDuplicates(accountId, { phone, email });
    } catch (err) {
      // A failed lookup must not block saving.
      console.warn("Duplicate contacts could not be checked:", err?.code || err?.message);
    }
    return checkContactDuplicates({ phone, email, excludeContactId: contact.id, contacts, deduplicationSettings });
  };

  const persistField = async (key, value) => {
    if (key === "assigned_to") value = assigneeUid(value, teamMembers);
    if (sameValue(contact?.[key], value)) return;

    if (key === "phone" || key === "email") {
      const dupCheck = await findDuplicate(key === "phone" ? value : form.phone, key === "email" ? value : form.email);
      if (dupCheck.hasDuplicate) {
        toast.error(dupCheck.message);
        return;
      }
    }

    try {
      const updatePayload = { [key]: value };
      if (key === "additional_emails" && Array.isArray(value)) {
        updatePayload.secondary_email = value[0] || "";
      }
      if (key === "additional_phones" && Array.isArray(value)) {
        updatePayload.secondary_phone = value[0] || "";
      }
      await updateContact(accountId, contact.id, updatePayload);
      setContact(prev => ({ ...prev, ...updatePayload }));
      baselineRef.current = { ...baselineRef.current, ...updatePayload };
      if (key === "assigned_to") setForm(p => ({ ...p, assigned_to: value }));
    } catch (err) {
      toast.error("Failed to save changes");
    }
  };

  /**
   * Partial update for custom fields: only keys the user changed since load (differs from the
   * baseline) that also differ from the current doc, so values set elsewhere meanwhile survive.
   */
  const customFieldsPatch = (values) => {
    const current = contact?.custom_fields || {};
    const loaded = baselineRef.current?.custom_fields || {};
    const local = values || {};
    const changed = Object.keys({ ...loaded, ...local })
      .filter(k => !sameValue(local[k], loaded[k]) && !sameValue(local[k], current[k]));
    if (changed.length === 0) return { patch: {}, changed };
    const picked = Object.fromEntries(changed.map(k => [k, local[k] ?? ""]));
    // Keys that are not plain identifiers cannot be used in a dotted path: write the merged map.
    if (changed.some(k => !SAFE_PATH_KEY.test(k))) return { patch: { custom_fields: { ...current, ...picked } }, changed };
    return { patch: Object.fromEntries(changed.map(k => [`custom_fields.${k}`, picked[k]])), changed };
  };

  const markCustomSaved = (values, changed) => {
    const loaded = { ...(baselineRef.current?.custom_fields || {}) };
    changed.forEach(k => { loaded[k] = values?.[k] ?? ""; });
    baselineRef.current = { ...baselineRef.current, custom_fields: loaded };
  };

  const persistCustomValues = async (values) => {
    const { patch, changed } = customFieldsPatch(values);
    if (changed.length === 0) return;
    try {
      await updateContact(accountId, contact.id, patch);
      setContact(prev => applyPartial(prev, patch));
      markCustomSaved(values, changed);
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

    setSaving(true);
    try {
      const dupCheck = await findDuplicate(form.phone, form.email);
      if (dupCheck.hasDuplicate) {
        toast.error(dupCheck.message);
        return;
      }
      const candidate = {
        ...form,
        first_name: form.first_name.trim(),
        last_name: (form.last_name || "").trim(),
        email: (form.email || "").trim(),
        phone: (form.phone || "").trim(),
        company: (form.company || "").trim(),
        additional_emails: Array.isArray(form.additional_emails)
          ? form.additional_emails.map(e => (typeof e === "string" ? e.trim() : "")).filter(Boolean)
          : [],
        additional_phones: Array.isArray(form.additional_phones)
          ? form.additional_phones.map(p => (typeof p === "string" ? p.trim() : "")).filter(Boolean)
          : [],
      };
      if (candidate.additional_emails.length) {
        candidate.secondary_email = candidate.additional_emails[0];
      }
      if (candidate.additional_phones.length) {
        candidate.secondary_phone = candidate.additional_phones[0];
      }

      // Write only what the user changed since the form was loaded and that differs from the
      // current doc. Tags and DND are saved as they change (persistTags / persistDnd), so they
      // are never rewritten here: a stale copy would revert server-side opt-outs.
      const base = baselineRef.current || {};
      const payload = {};
      for (const [k, v] of Object.entries(candidate)) {
        if (k === "assigned_to") continue;
        if (!sameValue(v, base[k]) && !sameValue(v, contact?.[k])) payload[k] = v;
      }

      // Owner: store the uid. A legacy email / name is upgraded when it resolves to a member.
      const formOwner = assigneeUid(form.assigned_to, teamMembers);
      const docOwner = contact?.assigned_to || "";
      if (!sameValue(form.assigned_to, base.assigned_to)) {
        if (!sameValue(formOwner, docOwner)) payload.assigned_to = formOwner || "";
      } else if (docOwner) {
        const member = resolveAssignee(docOwner, teamMembers);
        const uid = member ? (member.id || member.uid) : null;
        if (uid && uid !== docOwner) payload.assigned_to = uid;
      }

      const custom = customFieldsPatch(customValues);
      Object.assign(payload, custom.patch);

      if (Object.keys(payload).length === 0) {
        toast.success("Contact is up to date");
        return;
      }
      await updateContact(accountId, contact.id, payload);
      // Merge what was written into state (never replace it with the write payload).
      const updated = applyPartial(contact, payload);
      setContact(prev => applyPartial(prev, payload));
      const savedOwner = payload.assigned_to ?? form.assigned_to;
      baselineRef.current = { ...baselineRef.current, ...candidate, assigned_to: savedOwner };
      markCustomSaved(customValues, custom.changed);
      if (payload.assigned_to !== undefined) setForm(p => ({ ...p, assigned_to: payload.assigned_to }));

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

      const acts = await contactActivities(accountId, contactId);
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
      await updateContact(accountId, contact.id, { [field]: value });
      setContact(prev => ({ ...prev, [field]: value }));
      setForm(p => ({ ...p, [field]: value }));
      toast.success(`Updated ${field.replace("_", " ")}`);
    } catch (err) {
      toast.error("Failed to update field");
    }
  };

  const handleDeleteContact = async () => {
    if (!(await confirmAction({ title: "Delete this contact?", description: "The contact moves to the Recycle Bin (Contacts > Recycle Bin). For 30 days it can be restored with its conversations, notes, tasks and opportunities.", confirmText: "Delete Contact" }))) return;
    try {
      await deleteContact(accountId, contact.id);
      forgetContactCount(accountId);
      toast.success("Contact deleted");
      navigate(`/account/${accountId}/contacts`);
    } catch (err) {
      toast.error("Failed to delete contact");
    }
  };

  const handleAddFollower = async () => {
    const email = await promptText({ title: "Add Follower", label: "Email address", description: "Followers on your team are notified about this contact's replies, missed calls, appointments and opportunities.", inputType: "email", placeholder: "name@company.com", confirmText: "Add Follower" });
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
          fromChosen,
          message: text,
          contactId,
          senderName: senderDisplayName,
          senderPhoto: user?.photoURL || ""
        });

        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "sent" } : m));
        const acts = await contactActivities(accountId, contactId);
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success("SMS sent");
      } catch (err) {
        setMsgError(friendlySendError(err, "sms").message);
        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "failed" } : m));
        toast.error(friendlySendError(err, "sms").message);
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
        const acts = await contactActivities(accountId, contactId);
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success("WhatsApp message dispatched");
      } catch (err) {
        setMsgError(friendlySendError(err, "whatsapp").message);
        setMessages(p => p.map(m => m.id === msgId ? { ...m, status: "failed" } : m));
        toast.error(friendlySendError(err, "whatsapp").message);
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

        const acts = await contactActivities(accountId, contactId);
        setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
        toast.success(`Email sent to ${form.email}!`);
      } catch (err) {
        setMsgError(friendlySendError(err, "email").message);
        toast.error(friendlySendError(err, "email").message);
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
        const acts = await contactActivities(accountId, contactId);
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
        agency_id: subAccountData?.agency_id || null,
        due_date: taskDueDate || "",
        status: "pending",
        assigned_to: authUser?.uid || auth.currentUser?.uid || authUser?.email || null,
        created_date: new Date().toISOString()
      });
      setTaskTitle("");
      setTaskDueDate("");
      const acts = await contactActivities(accountId, contactId);
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success("Task created");
    } catch (err) {
      toast.error("Failed to add task");
    }
  };

  const handleToggleTaskStatus = async (taskAct) => {
    const newStatus = taskAct.status === "completed" ? "pending" : "completed";
    try {
      if (taskAct._coll === "Task") {
        await _updateDoc("Task", taskAct.id, { status: newStatus, completed: newStatus === "completed", updated_at: new Date().toISOString() });
        setDirectTasks(prev => prev.map(t => t.id === taskAct.id ? { ...t, status: newStatus, completed: newStatus === "completed" } : t));
        return;
      }
      await _updateDoc("Activity", taskAct.id, { status: newStatus });
      const acts = await contactActivities(accountId, contactId);
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
    } catch (err) {
      toast.error("Failed to update task");
    }
  };

  const handleDeleteTask = async (taskId, coll = "Activity") => {
    if (!(await confirmAction({ title: "Delete this task?", description: "The task is permanently deleted.", confirmText: "Delete Task" }))) return;
    try {
      await _deleteDoc(coll, taskId);
      if (coll === "Task") setDirectTasks(prev => prev.filter(t => t.id !== taskId));
      else setActivities(prev => prev.filter(a => a.id !== taskId));
      toast.success("Task deleted");
    } catch (err) {
      toast.error("Failed to delete task");
    }
  };

  // Right Panel: Notes Actions
  const handleAddNote = async () => {
    const text = noteContent.trim();
    // One save at a time: a second click while the first is still on its way used to save the note twice.
    if (!text || savingNote) return;
    const currentAuthUser = authUser || user || auth.currentUser;
    const currentUid = currentAuthUser?.uid || currentAuthUser?.id || "";
    const currentEmail = currentAuthUser?.email || "";
    const currentName = currentAuthUser?.full_name || currentAuthUser?.displayName || currentEmail || "Team Member";

    setSavingNote(true);
    try {
      await _addDoc("Activity", {
        type: "note",
        title: "Note",
        description: text,
        contact_id: contactId,
        sub_account_id: accountId,
        is_pinned: false,
        owner_email: currentEmail,
        owner_uid: currentUid,
        owner_name: currentName,
        visibility: "public",
        created_date: new Date().toISOString()
      });
    } catch (err) {
      console.error("Failed to save note:", err);
      toast.error("The note could not be saved. Try again.");
      setSavingNote(false);
      return;
    }
    // Saved: empty the composer (unless the person already started typing the next note) and show the note.
    setNoteContent((current) => (current.trim() === text ? "" : current));
    setSavingNote(false);
    toast.success("Note saved");
    try {
      const acts = await contactActivities(accountId, contactId);
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
    } catch (err) {
      console.warn("Note saved, but the activity list could not be refreshed:", err);
    }
  };

  const handleTogglePinNote = async (noteAct) => {
    try {
      const isPinned = !noteAct.is_pinned;
      await _updateDoc("Activity", noteAct.id, { is_pinned: isPinned });
      const acts = await contactActivities(accountId, contactId);
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success(isPinned ? "Note pinned to top" : "Note unpinned");
    } catch (err) {
      toast.error("Failed to pin note");
    }
  };

  const handleDeleteNote = async (noteId) => {
    if (await confirmAction({ title: "Delete this note?", description: "The note is removed from this contact.", confirmText: "Delete Note" })) {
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
      const acts = await contactActivities(accountId, contactId);
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));
      toast.success("Note updated");
    } catch (err) {
      toast.error("Failed to update note");
    }
  };

  // Contact Navigation Handlers
  const neighboursReady = neighbours.contactId === contactId;
  const openNeighbour = (id) => {
    // The list order (and its filters / sort) travels along, so the next press stays in the same list.
    const contactIds = location.state?.contactIds;
    const listSpec = location.state?.listSpec;
    navigate(`/account/${accountId}/contacts/${id}`, contactIds || listSpec ? { state: { ...(contactIds ? { contactIds } : {}), ...(listSpec ? { listSpec } : {}) } } : undefined);
  };

  const handlePrevContact = () => {
    if (!neighboursReady) return;
    if (neighbours.prevId) openNeighbour(neighbours.prevId);
    else toast.info("This is the first contact in your list");
  };

  const handleNextContact = () => {
    if (!neighboursReady) return;
    if (neighbours.nextId) openNeighbour(neighbours.nextId);
    else toast.info("This is the last contact in your list");
  };

  // "Verify email": checked on the server now, the result kept on the contact (VPS sub-accounts).
  const handleVerifyEmail = async () => {
    setVerifyingEmail(true);
    try {
      const r = await pgVerifyContactEmail(accountId, contactId);
      setContact(prev => ({ ...prev, email_verification: r.verification }));
      const v = r.verification || {};
      if (v.status === "valid") toast.success("Email verified");
      else toast.warning(v.reason || "This email address may not receive mail.");
    } catch (err) {
      toast.error(err?.message || "The email could not be verified.");
    } finally {
      setVerifyingEmail(false);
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
        start_time: new Date(`${apptDate}T${apptTime || "10:00"}`).toISOString(),
        end_time: new Date(new Date(`${apptDate}T${apptTime || "10:00"}`).getTime() + (Number(apptDuration) || 30) * 60000).toISOString(),
        agency_id: subAccountData?.agency_id || null,
        source: "local",
        contact_id: contactId,
        contact_name: `${form.first_name || ""} ${form.last_name || ""}`.trim() || "Contact",
        contact_email: form.email || "",
        contact_phone: form.phone || "",
        // Owner column on the Calendars page (it has no other owner for this appointment).
        assigned_to: auth.currentUser?.email || "",
        sub_account_id: accountId,
        created_date: new Date().toISOString()
      };
      const onVps = appointmentsOnVps(accountId);
      const created = await addAppointment(accountId, payload, () => _addDoc("Appointment", payload));
      setAppointments(prev => [created, ...prev]);

      // Log in Activity (the VPS writes its own "Scheduled" activity with the appointment)
      if (!onVps) await _addDoc("Activity", {
        type: "appointment",
        title: `Appointment Booked: ${payload.title}`,
        description: `Scheduled for ${payload.date} at ${payload.time} (${payload.duration} mins). Notes: ${payload.notes || "None"}`,
        contact_id: contactId,
        contact_name: payload.contact_name,
        sub_account_id: accountId,
        owner_email: user?.email || "system",
        created_date: new Date().toISOString()
      });
      const acts = await contactActivities(accountId, contactId);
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
      await updateAppointment(accountId, apptId, { status }, () => _updateDoc("Appointment", apptId, { status }));
      setAppointments(prev => prev.map(a => a.id === apptId ? { ...a, status } : a));
      toast.success(`Appointment status updated to ${status}`);
    } catch (err) {
      toast.error("Failed to update appointment");
    }
  };

  const handleDeleteAppt = async (apptId) => {
    if (!(await confirmAction({ title: "Cancel this appointment?", description: "The appointment is canceled and removed from this contact.", confirmText: "Cancel Appointment", cancelText: "Keep Appointment" }))) return;
    try {
      await deleteAppointment(accountId, apptId, () => _deleteDoc("Appointment", apptId));
      setAppointments(prev => prev.filter(a => a.id !== apptId));
      toast.success("Appointment removed");
    } catch (err) {
      toast.error("Failed to delete appointment");
    }
  };

  // Workflow Handlers
  const handleEnrollWorkflow = async () => {
    if (!selectedWorkflowId) return toast.error("Pick a workflow");
    setEnrollingWorkflow(true);
    try {
      const res = await enrollContactsInWorkflow({
        accountId,
        automationId: selectedWorkflowId,
        contactIds: [contactId],
        source: "contacts"
      });
      if (res.enrolled > 0) {
        toast.success("Contact enrolled in workflow");
        setShowAddWorkflowModal(false);
        setSelectedWorkflowId("");
        loadAll();
      } else {
        toast.error(res.message || "Could not enroll contact (already in workflow or not eligible)");
      }
    } catch (e) {
      toast.error(e.message || "Failed to enroll in workflow");
    } finally {
      setEnrollingWorkflow(false);
    }
  };

  const handleCancelWorkflowRun = async (runId) => {
    if (!(await confirmAction({ title: "Remove from workflow?", description: "This will cancel any pending actions for this contact in this workflow.", confirmText: "Remove" }))) return;
    setWorkflowBusyId(runId);
    try {
      if (accountOnVps(accountId)) await workflowCallable(functions, "stopWorkflowEnrollment")({ accountId, runId });
      else await _updateDoc("AutomationRun", runId, { status: "cancelled", cancelled_at: new Date().toISOString() });
      toast.success("Removed from workflow");
      loadAll();
    } catch (e) {
      toast.error("Failed to cancel workflow run");
    } finally {
      setWorkflowBusyId(null);
    }
  };

  const handleRetryWorkflowRun = async (runId) => {
    setWorkflowBusyId(runId);
    try {
      await workflowCallable(functions, "retryWorkflowRun")({ accountId, runId });
      toast.success("Workflow step retried");
      loadAll();
    } catch (e) {
      toast.error(e.message || "Failed to retry workflow");
    } finally {
      setWorkflowBusyId(null);
    }
  };

  // Company Association Handlers
  const handleLinkCompany = async () => {
    if (!selectedCompanyId) return toast.error("Pick a company to link");
    const targetComp = subAccountCompanies.find((c) => c.id === selectedCompanyId);
    if (!targetComp) return;
    try {
      await updateContact(accountId, contactId, {
        company_id: targetComp.id,
        company: targetComp.name,
        website: targetComp.website || form.website || "",
        updated_date: new Date().toISOString()
      });
      setForm((prev) => ({
        ...prev,
        company_id: targetComp.id,
        company: targetComp.name,
        website: targetComp.website || prev.website || ""
      }));
      setShowLinkCompanyModal(false);
      setSelectedCompanyId("");
      toast.success(`Linked to ${targetComp.name}`);
    } catch (err) {
      toast.error("Failed to link company");
    }
  };

  const handleUnlinkCompany = async () => {
    if (!(await confirmAction({ title: "Unlink business?", description: "This removes the association with this company.", confirmText: "Unlink" }))) return;
    try {
      await updateContact(accountId, contactId, {
        company_id: null,
        company: "",
        updated_date: new Date().toISOString()
      });
      setForm((prev) => ({
        ...prev,
        company_id: null,
        company: ""
      }));
      toast.success("Business unlinked");
    } catch (err) {
      toast.error("Failed to unlink business");
    }
  };

  // Document Handlers: upload to Firebase Storage or save a link
  const handleAddDocument = async (e) => {
    e?.preventDefault();
    if (docMode === "file" && !docFile) {
      toast.error("Choose a file to upload");
      return;
    }
    if (docMode === "file" && docFile.size > 25 * 1024 * 1024) {
      toast.error("Files must be 25 MB or smaller");
      return;
    }
    let link = docUrl.trim();
    if (docMode === "link") {
      if (!link) {
        toast.error("Paste the document link");
        return;
      }
      if (!/^https?:\/\//i.test(link)) link = `https://${link}`;
      try { new URL(link); } catch { toast.error("That link is not a valid URL"); return; }
    }
    const title = docTitle.trim() || (docMode === "file" ? docFile.name : "");
    if (!title) {
      toast.error("Please enter a document title");
      return;
    }
    setDocUploading(true);
    setDocProgress(0);
    try {
      let fileMeta = {};
      if (docMode === "file" && accountOnVps(accountId)) {
        // the VPS file store (server/src/files): accounts/<id>/contacts/<contact>/...
        const up = await pgUploadFile(accountId, `contacts/${contactId}`, docFile, setDocProgress);
        link = up.signed_url || up.url;
        fileMeta = { storage_path: up.path, vps_file: true, file_name: docFile.name, size_bytes: up.size ?? docFile.size, content_type: up.content_type || docFile.type || null };
      } else if (docMode === "file") {
        const storage = await getStorageInstance();
        const { ref, uploadBytesResumable, getDownloadURL } = await import("firebase/storage");
        const safeName = docFile.name.replace(/[^\w.-]+/g, "_").slice(-120);
        const path = `accounts/${accountId}/contacts/${contactId}/${Date.now()}_${safeName}`;
        const task = uploadBytesResumable(ref(storage, path), docFile, {
          contentType: docFile.type || "application/octet-stream",
          customMetadata: { sub_account_id: accountId, contact_id: contactId }
        });
        await new Promise((resolve, reject) => {
          task.on("state_changed", (snap) => setDocProgress(Math.round((snap.bytesTransferred / Math.max(1, snap.totalBytes)) * 100)), reject, resolve);
        });
        link = await getDownloadURL(task.snapshot.ref);
        fileMeta = { storage_path: path, file_name: docFile.name, size_bytes: docFile.size, content_type: docFile.type || null };
      }
      const payload = {
        title,
        category: docCategory,
        url: link,
        source: docMode,
        ...fileMeta,
        notes: docNotes.trim(),
        contact_id: contactId,
        contact_name: `${form.first_name || ""} ${form.last_name || ""}`.trim(),
        sub_account_id: accountId,
        agency_id: subAccountData?.agency_id || null,
        uploaded_by: authUser?.email || user?.email || null,
        created_date: new Date().toISOString()
      };
      const created = accountOnVps(accountId) ? await vpsAdd(accountId, "ContactFile", payload) : await _addDoc("Document", payload);
      setDocuments(prev => [created, ...prev]);

      await _addDoc("Activity", {
        type: "document",
        title: `Document Added: ${payload.title}`,
        description: `Category: ${payload.category}.${payload.notes ? ` Notes: ${payload.notes}` : ""}`,
        contact_id: contactId,
        sub_account_id: accountId,
        owner_email: user?.email || "system",
        created_date: new Date().toISOString()
      }).catch(() => null);
      const acts = await contactActivities(accountId, contactId);
      setActivities((acts || []).sort((a, b) => new Date(b.created_date) - new Date(a.created_date)));

      setShowDocModal(false);
      setDocTitle("");
      setDocUrl("");
      setDocNotes("");
      setDocFile(null);
      toast.success(docMode === "file" ? "File uploaded" : "Link saved");
    } catch (err) {
      console.error("Failed to add document:", err);
      const code = String(err?.code || "");
      toast.error(code.includes("unauthorized") || code.includes("permission")
        ? "You do not have permission to upload files here."
        : code.includes("quota") ? "Storage quota exceeded." : "Could not save the document. Try again.");
    } finally {
      setDocUploading(false);
    }
  };

  const handleDeleteDoc = async (docId) => {
    if (!(await confirmAction({ title: "Delete this document?", description: "The document is removed from this contact.", confirmText: "Delete Document" }))) return;
    try {
      const target = documents.find(d => d.id === docId);
      if (accountOnVps(accountId)) await vpsDelete(accountId, "ContactFile", docId);
      else await _deleteDoc("Document", docId);
      if (target?.storage_path && !accountOnVps(accountId)) { // VPS files stay (no delete route yet); Firebase Storage is never touched for a VPS sub-account
        try {
          const storage = await getStorageInstance();
          const { ref, deleteObject } = await import("firebase/storage");
          await deleteObject(ref(storage, target.storage_path));
        } catch (sErr) {
          console.warn("Stored file could not be removed:", sErr?.code || sErr);
        }
      }
      setDocuments(prev => prev.filter(d => d.id !== docId));
      toast.success("Document deleted");
    } catch (err) {
      toast.error("Failed to delete document");
    }
  };

  // Payments tab: invoices and transactions for this contact (Payments module, via callable)
  useEffect(() => {
    if (rightPanel !== "Payments" || mainView === "Conversation" || !accountId || !contactId) return undefined;
    let cancelled = false;
    setPayData(p => ({ ...p, loading: true, error: "" }));
    listContactPayments(accountId, contactId)
      .then(res => { if (!cancelled) setPayData({ loading: false, loaded: true, error: "", invoices: res?.invoices || [], transactions: res?.transactions || [] }); })
      .catch(err => {
        if (cancelled) return;
        const code = String(err?.code || "");
        setPayData({
          loading: false, loaded: true, invoices: [], transactions: [],
          error: code.includes("permission-denied") ? "Only sub-account admins can see billing for a contact." : "Payments could not be loaded. Try again in a moment."
        });
      });
    return () => { cancelled = true; };
  }, [rightPanel, mainView, accountId, contactId]);

  // Filtered lists for right panel. The timeline also shows the contact's tasks (Task collection) and
  // appointments, so everything that happened with this contact is in one place (GHL activity view).
  const timeline = useMemo(() => {
    const seenAppts = new Set(activities.map(a => a.appointment_id).filter(Boolean));
    const taskItems = directTasks.map(t => ({
      id: `task_${t.id}`, type: "task", title: `Task: ${t.title || "Untitled"}${t.status === "completed" || t.completed ? " (done)" : ""}`,
      description: t.description || (t.due_date ? `Due ${new Date(t.due_date).toLocaleDateString()}` : ""), created_date: t.created_date || t.created_at,
    }));
    const apptItems = appointments.filter(a => !seenAppts.has(a.id)).map(a => ({
      id: `appt_${a.id}`, type: "appointment", title: `${a.status === "cancelled" ? "Cancelled" : "Appointment"}: ${a.title || "Appointment"}`,
      description: a.start_time ? new Date(a.start_time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "",
      created_date: a.created_at || a.created_date || a.start_time,
    }));
    return [...activities, ...taskItems, ...apptItems]
      .filter(a => a.created_date)
      .sort((a, b) => new Date(b.created_date) - new Date(a.created_date));
  }, [activities, directTasks, appointments]);

  const filteredActivities = useMemo(() => {
    return timeline.filter(act => {
      if (activityFilter === "sms") return act.type === "sms";
      if (activityFilter === "whatsapp") return act.type === "whatsapp";
      if (activityFilter === "live_chat" || activityFilter === "facebook" || activityFilter === "instagram") return act.type === activityFilter;
      if (activityFilter === "email") return act.type === "email" || act.type === "email_event";
      if (activityFilter === "calls") return act.type === "call";
      if (activityFilter === "notes") return act.type === "note";
      if (activityFilter === "tasks") return act.type === "task";
      if (activityFilter === "appointments") return act.type === "appointment" || act.type === "meeting";
      return true;
    });
  }, [timeline, activityFilter]);

  const taskActivities = useMemo(() => {
    const fromTasks = directTasks.map(t => ({
      ...t,
      _coll: "Task",
      status: t.status === "completed" || t.completed === true ? "completed" : "pending",
      created_date: t.created_date || t.created_at
    }));
    return [...activities.filter(a => a.type === "task"), ...fromTasks]
      .filter(a => {
        if (taskFilter === "open") return a.status !== "completed";
        if (taskFilter === "completed") return a.status === "completed";
        return true;
      });
  }, [activities, directTasks, taskFilter]);

  const userNotes = useMemo(() => {
    return activities
      .filter(a => a.type === "note")
      .sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0));
  }, [activities]);

  if (!contact) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas" role="status">
        <div className="flex flex-col items-center gap-3">
          <div aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-line-2 border-t-ink-2" />
          <p className="text-[13px] text-ink-3">Loading contact…</p>
        </div>
      </div>
    );
  }

  const fullName = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || "Contact Profile";
  const detailInitials = `${(contact.first_name || "")[0] || ""}${(contact.last_name || "")[0] || ""}`.toUpperCase() || "C";
  const STATUS_TONE = { customer: "green", lead: "blue", prospect: "amber", churned: "red", unqualified: "neutral" };
  const statusKey = String(form.status || contact.status || "lead").toLowerCase();
  const createdLabel = contact.created_date && !isNaN(new Date(contact.created_date).getTime())
    ? new Date(contact.created_date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
    : null;
  const openTaskCount = activities.filter(a => a.type === "task" && a.status !== "completed").length
    + directTasks.filter(t => !(t.status === "completed" || t.completed === true)).length;
  const VIEW_TABS = [
    { key: "Activity", label: "Activity" },
    { key: "Conversation", label: "Conversation" },
    { key: "Tasks", label: "Tasks", count: openTaskCount || null },
    { key: "Notes", label: "Notes", count: userNotes.length || null },
    { key: "Appointments", label: "Appointments", count: appointments.length || null },
    { key: "Workflows", label: "Workflows", count: workflowRuns.filter((r) => r.status === "active" || r.status === "running" || r.status === "waiting").length || null },
    { key: "Documents", label: "Documents" },
    { key: "Payments", label: "Payments" },
    { key: "Associations", label: "Associations" },
  ];
  const currentView = mainView === "Conversation" ? "Conversation" : rightPanel;
  const openPanel = (key) => {
    if (key === "Conversation") { setMainView("Conversation"); return; }
    setRightPanel(key);
    setMainView("panel");
  };
  const callContact = () => {
    if (contact?.phone) {
      requestDialer(contact.phone, true);
    } else {
      toast.error("This contact does not have a phone number");
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas">

      {/* Identity header */}
      <header className="shrink-0 border-b border-line px-5 pt-4 lg:px-8">
        <div className="flex items-center justify-between gap-3">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3">
            <Link to={`/account/${accountId}/contacts`} className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-surface-2 hover:text-ink">
              <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> Contacts
            </Link>
            <ChevronRight aria-hidden="true" className="h-3 w-3 text-ink-4" />
            <span className="truncate text-ink-2" aria-current="page">{fullName}</span>
          </nav>
          <div className="flex items-center gap-1">
            {neighboursReady && neighbours.position && neighbours.total ? (
              <span className="mr-1 text-[12px] tabular-nums text-ink-3" data-testid="contact-position">
                {neighbours.position.toLocaleString()} / {neighbours.total.toLocaleString()}
              </span>
            ) : null}
            <button type="button" aria-label="Previous contact" title="Previous contact" onClick={handlePrevContact} className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <button type="button" aria-label="Next contact" title="Next contact" onClick={handleNextContact} className="grid h-7 w-7 place-items-center rounded-lg border border-line-2 bg-surface-1 text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-3 text-[14px] font-medium text-ink-2">
              {detailInitials}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{fullName}</h1>
                <StatusPill tone={STATUS_TONE[statusKey] || "neutral"} className="capitalize">{statusKey}</StatusPill>
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-3">
                {contact.email && <span className="inline-flex items-center gap-1.5"><Mail aria-hidden="true" className="h-3 w-3 text-ink-4" />{contact.email}</span>}
                {contact.phone && <span className="inline-flex items-center gap-1.5 tabular-nums"><Phone aria-hidden="true" className="h-3 w-3 text-ink-4" />{contact.phone}</span>}
                {form.company && <span className="inline-flex items-center gap-1.5"><Building2 aria-hidden="true" className="h-3 w-3 text-ink-4" />{form.company}</span>}
                {createdLabel && <span className="tabular-nums">Added {createdLabel}</span>}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" aria-label={starred ? "Unstar contact" : "Star contact"} aria-pressed={starred} title={starred ? "Unstar contact" : "Star contact"} onClick={handleToggleStar}>
              <Star aria-hidden="true" className={cn(starred && "fill-amber-400 text-amber-400")} />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Delete contact" title="Delete contact" onClick={handleDeleteContact} className="hover:bg-red-500/10 hover:text-red-300">
              <Trash2 aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={showRightPanel ? "Hide details panel" : "Show details panel"} aria-pressed={showRightPanel} title={showRightPanel ? "Hide details panel" : "Show details panel"} onClick={() => setShowRightPanel(p => !p)}>
              <PanelRight aria-hidden="true" />
            </Button>
            <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
            <Button variant="outline" size="sm" onClick={() => { setMsgTab("Email"); openPanel("Conversation"); }}>
              <Mail aria-hidden="true" className="!h-3.5 !w-3.5" /> Email
            </Button>
            <Button variant="outline" size="sm" onClick={() => { setMsgTab("SMS"); openPanel("Conversation"); }}>
              <MessageSquare aria-hidden="true" className="!h-3.5 !w-3.5" /> Text
            </Button>
            <Button size="sm" onClick={callContact}>
              <Phone aria-hidden="true" className="!h-3.5 !w-3.5" /> Call
            </Button>
          </div>
        </div>

        <PageTabs className="mt-4 border-b-0" items={VIEW_TABS} value={currentView} onChange={openPanel} />
      </header>

      {/* Two columns: workspace + properties */}
      <ResizablePanelGroup direction="horizontal" autoSaveId="contact-detail-layout-v2" className="min-h-0 flex-1 overflow-hidden">

        <ResizablePanel defaultSize={showRightPanel ? 68 : 100} minSize={40} className="flex h-full min-h-0 flex-col overflow-hidden">
        {mainView === "Conversation" ? (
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
          conversationNumber={conversationNumber}
          twilioNumbers={twilioNumbers}
          msgSending={msgSending}
          msgError={msgError}
          onSend={sendMsg}
          onRetry={handleRetryMessage}
          onViewActivity={() => openPanel("Activity")}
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
            openPanel("Associations");
          }}
          showContextPanel={showRightPanel}
          onToggleContextPanel={() => setShowRightPanel(p => !p)}
          snippets={snippets}
          accountId={accountId}
          onOpenContact={() => navigate(`/account/${accountId}/conversations?contactId=${contact?.id}`)}
        />
        ) : (
          <div className="h-full overflow-y-auto">
          <div className="mx-auto w-full max-w-[820px] px-5 py-6 lg:px-8">
          <div className="mb-4 flex min-h-8 items-center justify-between gap-3">
            <h2 className="text-[14px] font-semibold text-ink">{rightPanel === "Activity" ? "Activity Timeline" : rightPanel}</h2>
            {rightPanel === "Tasks" && (
              <Segmented
                items={[{ key: "open", label: "Open" }, { key: "completed", label: "Completed" }, { key: "all", label: "All" }]}
                value={taskFilter}
                onChange={setTaskFilter}
              />
            )}
            {rightPanel === "Activity" && (
              <label className="inline-flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 pl-2.5 pr-1 text-[12.5px]">
                <span className="text-ink-3">Show</span>
                <select
                  value={activityFilter}
                  onChange={e => setActivityFilter(e.target.value)}
                  className="h-7 rounded-md bg-transparent pr-1 font-medium text-ink focus-visible:outline-none"
                >
                  <option value="all">All Events</option>
                  <option value="sms">SMS</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                  <option value="live_chat">Website chat</option>
                  <option value="facebook">Facebook</option>
                  <option value="instagram">Instagram</option>
                  <option value="calls">Calls</option>
                  <option value="notes">Notes</option>
                  <option value="tasks">Tasks</option>
                  <option value="appointments">Appointments</option>
                </select>
              </label>
            )}
          </div>

          <div className="space-y-3">

            {rightPanel === "Activity" && (
              <AiInsightCard
                kind="contact_summary"
                accountId={accountId}
                contactId={contactId}
                records={aiContactRecords(mergedContact, activities, appointments)}
              />
            )}

            {/* 1. ACTIVITY TIMELINE */}
            {rightPanel === "Activity" && activities.length >= CONTACT_ACTIVITY_MAX && (
              <p className="text-[12.5px] text-ink-3">This contact has a very long history: the newest {CONTACT_ACTIVITY_MAX.toLocaleString()} entries and all tasks and notes are shown.</p>
            )}
            {rightPanel === "Activity" && (
              filteredActivities.length > 0 ? (
                <ol className="relative">
                  {filteredActivities.map((act, i) => {
                    const ActIcon = ACTIVITY_ICONS[act.type] || Clock;
                    const isLast = i === filteredActivities.length - 1;
                    return (
                      <li key={act.id} className="relative flex gap-3.5 pb-5">
                        {!isLast && <span aria-hidden="true" className="absolute bottom-0 left-[13px] top-8 w-px bg-line" />}
                        <span aria-hidden="true" className="relative z-[1] grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-2">
                          <ActIcon className="h-3.5 w-3.5 text-ink-3" />
                        </span>
                        <div className="min-w-0 flex-1 pt-0.5">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                            <p className="text-[13.5px] font-medium text-ink">{act.title}</p>
                            <time className="shrink-0 text-[12px] tabular-nums text-ink-3" dateTime={act.created_date}>
                              {new Date(act.created_date).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                            </time>
                          </div>
                          <p className="mt-0.5 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-4">{act.type === "email_event" ? "email" : act.type === "lead_ad" ? "lead ad" : act.type}</p>
                          {(act.description || act.type === "call") && (
                            <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-5 text-ink-2">
                              {act.type === "call" && (act.duration_seconds != null || act.duration != null) && (!act.description || act.description.includes("0m 0s"))
                                ? `Duration: ${formatCallDuration(act.duration_seconds ?? act.duration)}`
                                : act.type === "call" || act.type === "voicemail"
                                  ? stripRecordingUrls(act.description)
                                  : act.description}
                            </p>
                          )}
                          {/* The dialer's after-call screen stores these as fields (the server owns the description). */}
                          {act.type === "call" && (act.disposition || act.notes) && !String(act.description || "").includes("Disposition:") && (
                            <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-5 text-ink-3">
                              {[act.disposition && `Disposition: ${act.disposition}`, act.notes && `Notes: ${act.notes}`].filter(Boolean).join(" · ")}
                            </p>
                          )}
                          {(act.type === "call" || act.type === "voicemail") && (act.has_recording || activityRecordingSid(act)) && (
                            <div className="mt-2 rounded-lg border border-line bg-surface-1 p-2">
                              {!canPlayRecordings ? (
                                <RecordingLockedNotice accountId={accountId} />
                              ) : (
                                <RecordingPlayer
                                  recording={{
                                    id: activityRecordingSid(act),
                                    recording_sid: activityRecordingSid(act),
                                    duration_seconds: act.voicemail_duration_seconds || act.duration_seconds || act.duration || 0,
                                    contact_name: act.contact_name,
                                    from_number: act.from_number,
                                    to_number: act.to_number,
                                    created_date: act.created_date,
                                    kind: act.status === "voicemail" || act.type === "voicemail" ? "voicemail" : "call",
                                  }}
                                  compact
                                />
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="panel">
                  <EmptyState
                    icon={Clock}
                    title={activityFilter === "all" ? "No activity yet" : "No events of this type yet"}
                    body="Calls, messages, notes and tasks for this contact appear here as they happen."
                    action={<Button variant="outline" size="sm" onClick={() => openPanel("Notes")}>Add Note</Button>}
                  />
                </div>
              )
            )}

            {/* 2. TASKS CHECKLIST */}
            {rightPanel === "Tasks" && (
              <div className="space-y-3.5">
                {/* Add Task Box */}
                <div className="panel p-4 space-y-3">
                  <p className="text-[13px] font-semibold text-ink">Create Task</p>
                  <input
                    placeholder="Task title…"
                    value={taskTitle}
                    onChange={e => setTaskTitle(e.target.value)}
                    className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                  />
                  <input
                    type="date"
                    value={taskDueDate}
                    onChange={e => setTaskDueDate(e.target.value)}
                    className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                  />
                  <button
                    type="button"
                    onClick={handleAddTask}
                    disabled={!taskTitle.trim()}
                    className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6] disabled:opacity-50"
                  >
                    Add Task
                  </button>
                </div>

                {/* Tasks List */}
                <div className="space-y-2">
                  {taskActivities.length === 0 ? (
                    <p className="text-[13px] text-ink-3 text-center py-6">No tasks in this view</p>
                  ) : (
                    taskActivities.map(t => {
                      const isCompleted = t.status === "completed";
                      const isOverdue = t.due_date && new Date(t.due_date) < new Date() && !isCompleted;
                      const isToday = t.due_date && new Date(t.due_date).toDateString() === new Date().toDateString();

                      return (
                        <div
                          key={t.id}
                          className={cn(
                            "flex items-start justify-between gap-2 border rounded-xl p-2.5 transition-colors bg-surface-1",
                            isCompleted ? "border-line bg-surface-2" : "border-line"
                          )}
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={isCompleted}
                              onChange={() => handleToggleTaskStatus(t)}
                              className="mt-0.5 rounded text-blue-400 focus:ring-primary h-3.5 w-3.5"
                            />
                            <div>
                              <p className={cn("text-[13px] font-medium text-ink", isCompleted && "line-through text-ink-3")}>
                                {t.title}
                              </p>
                              {t.due_date && (
                                <span
                                  className={cn(
                                    "inline-block text-[11px] font-semibold px-1.5 py-0.5 rounded mt-1",
                                    isOverdue
                                      ? "bg-red-500/10 text-red-300 border border-red-500/30"
                                      : isToday
                                        ? "bg-amber-500/10 text-amber-300 border border-amber-500/30"
                                        : "bg-surface-3 text-ink-3"
                                  )}
                                >
                                  Due: {t.due_date} {isOverdue && "(Overdue)"}
                                </span>
                              )}
                            </div>
                          </div>

                          <button aria-label="Delete task"
                            type="button"
                            onClick={() => handleDeleteTask(t.id, t._coll || "Activity")}
                            className="p-1 text-ink-3 hover:text-red-400 rounded"
                            title="Delete Task"
                          >
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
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
                <div className="panel p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13px] font-semibold text-ink">Add Note</p>
                    <AiAssistMenu accountId={accountId} value={noteContent} onChange={setNoteContent} surface="notes" channel="note" label="AI" />
                  </div>
                  <textarea
                    aria-label="Note"
                    placeholder="Write note content…"
                    value={noteContent}
                    onChange={e => setNoteContent(e.target.value)}
                    readOnly={savingNote}
                    rows={3}
                    className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 resize-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddNote}
                    disabled={!noteContent.trim() || savingNote}
                    className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6] disabled:opacity-50"
                  >
                    {savingNote ? "Saving…" : "Save Note"}
                  </button>
                </div>

                {/* Notes List */}
                <div className="space-y-2.5">
                  {userNotes.length === 0 ? (
                    <p className="text-[13px] text-ink-3 text-center py-6">No notes recorded yet</p>
                  ) : (
                    userNotes.map(n => {
                      return (
                      <div
                        key={n.id}
                        className={cn(
                          "border rounded-xl p-3 bg-surface-1 space-y-2 transition-colors ",
                          n.is_pinned ? "border-amber-500/30 bg-amber-500/5" : "border-line"
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {n.is_pinned && (
                              <span className="flex items-center gap-0.5 text-[11px] font-semibold text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded">
                                <Pin aria-hidden="true" className="w-2.5 h-2.5" /> Pinned
                              </span>
                            )}
                            <span className="text-[11px] text-ink-3">
                              {new Date(n.created_date).toLocaleString()}
                            </span>
                          </div>

                          <div className="flex items-center gap-1">
                            <button aria-label={n.is_pinned ? "Unpin note" : "Pin note"}
                              type="button"
                              onClick={() => handleTogglePinNote(n)}
                              className={cn("p-1 rounded hover:bg-surface-3", n.is_pinned ? "text-amber-400 font-semibold" : "text-ink-3")}
                              title={n.is_pinned ? "Unpin Note" : "Pin Note"}
                            >
                              <Pin aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label="Edit note"
                              type="button"
                              onClick={() => {
                                setEditingNoteId(n.id);
                                setEditingNoteText(n.description);
                              }}
                              className="p-1 text-ink-3 hover:text-ink rounded"
                              title="Edit Note"
                            >
                              <Edit3 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label="Delete note"
                              type="button"
                              onClick={() => handleDeleteNote(n.id)}
                              className="p-1 text-ink-3 hover:text-red-400 rounded"
                              title="Delete Note"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {editingNoteId === n.id ? (
                          <div className="space-y-1.5 pt-1">
                            <div className="flex justify-end"><AiAssistMenu accountId={accountId} value={editingNoteText} onChange={setEditingNoteText} surface="notes" channel="note" label="AI" /></div>
                            <textarea
                              value={editingNoteText}
                              onChange={e => setEditingNoteText(e.target.value)}
                              rows={2}
                              className="w-full border border-line-2 bg-surface-1 text-ink rounded p-1.5 text-[13px] outline-none focus-visible:ring-1 focus-visible:ring-primary"
                            />
                            <div className="flex justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingNoteId(null)}
                                className="px-2 py-0.5 text-[11px] border border-line rounded"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveEditNote(n.id)}
                                className="px-2 py-0.5 text-[11px] bg-primary text-white rounded-md font-medium"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-[13px] text-ink whitespace-pre-wrap leading-relaxed">
                            {n.description}
                          </p>
                        )}

                        {/* Note Author Attribution Footer */}
                        <div className="pt-2 border-t border-line flex items-center justify-between text-[11px] text-ink-3">
                          <span className="flex items-center gap-1 font-medium truncate">
                            <Users aria-hidden="true" className="w-3 h-3 text-blue-400 flex-shrink-0" />
                            <span>Created by: <strong className="text-ink font-semibold">{n.owner_name || n.owner_email || "Team Member"}</strong></span>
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
                    <p className="text-[13px] font-semibold text-ink">Associated Company</p>
                    {form.company ? (
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-emerald-400 font-semibold bg-emerald-500/10 px-2 py-0.5 rounded">
                          Linked
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowLinkCompanyModal(true)}
                          className="text-[11px] text-blue-400 hover:underline font-medium"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={handleUnlinkCompany}
                          className="text-[11px] text-red-400 hover:underline font-medium"
                        >
                          Unlink
                        </button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setShowLinkCompanyModal(true)}
                      >
                        <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-1" /> Link Company
                      </Button>
                    )}
                  </div>

                  {/* Link Company Dialog */}
                  {showLinkCompanyModal && (
                    <div className="panel p-4 border border-primary/30 bg-surface-2/60 space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-[13px] font-semibold text-ink">Link Company Record</p>
                        <button
                          type="button"
                          onClick={() => setShowLinkCompanyModal(false)}
                          className="text-ink-4 hover:text-ink text-[12px]"
                        >
                          <X aria-hidden="true" className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-[12px] font-medium text-ink-2">Select Company</label>
                        <select
                          value={selectedCompanyId}
                          onChange={(e) => setSelectedCompanyId(e.target.value)}
                          className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink focus:outline-none focus:ring-1 focus:ring-primary/40"
                        >
                          <option value="">Choose a company…</option>
                          {subAccountCompanies.map((c) => (
                            <option key={c.id} value={c.id}>{c.name}{c.industry ? ` (${c.industry})` : ""}</option>
                          ))}
                        </select>
                      </div>
                      <div className="flex justify-end gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setShowLinkCompanyModal(false)}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          onClick={handleLinkCompany}
                          disabled={!selectedCompanyId}
                        >
                          Link to Contact
                        </Button>
                      </div>
                    </div>
                  )}

                  {form.company ? (
                    <div className="border border-line rounded-xl p-3 bg-surface-1 space-y-2 ">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-surface-3 text-ink-2 flex items-center justify-center font-semibold text-[13px]">
                          {form.company.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[13px] font-semibold text-ink truncate">{form.company}</p>
                          {form.job_title && (
                            <p className="text-[11px] text-ink-3 truncate">{form.job_title}</p>
                          )}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-line flex items-center justify-between text-[11px] text-ink-3">
                        {form.website ? (
                          <a
                            href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-400 hover:underline flex items-center gap-1 truncate max-w-[150px]"
                          >
                            <Globe aria-hidden="true" className="w-3 h-3 flex-shrink-0" />
                            <span className="truncate">{form.website.replace(/^https?:\/\//, "")}</span>
                          </a>
                        ) : (
                          <span>No website</span>
                        )}
                        <button
                          type="button"
                          onClick={() => navigate(`/account/${accountId}/contacts?tab=Business`)}
                          className="text-blue-400 font-semibold hover:underline"
                        >
                          View Business ↗
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-line-2 p-6 text-center space-y-2">
                      <Building2 aria-hidden="true" className="w-5 h-5 text-ink-3 mx-auto" />
                      <p className="text-[13px] text-ink-3">No business associated with this contact.</p>
                      <button
                        type="button"
                        onClick={() => setShowLinkCompanyModal(true)}
                        className="text-[13px] text-blue-400 font-semibold hover:underline"
                      >
                        + Link Company Record
                      </button>
                    </div>
                  )}
                </div>

                {/* Opportunities of this contact (src/components/pipeline/modal/ContactOpportunities.jsx) */}
                <div className="pt-2 border-t border-line">
                  <ContactOpportunities accountId={accountId} contact={contact} subAccount={subAccountData} assignees={teamMembers} />
                </div>
              </div>
            )}

            {/* 5. APPOINTMENTS */}
            {rightPanel === "Appointments" && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-ink">
                    Appointments ({appointments.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowApptModal(true)}
                    className="flex items-center gap-1 px-2.5 py-1 bg-primary text-white rounded-lg text-[13px] font-semibold hover:bg-primary/90 transition-colors cursor-pointer "
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Book Appointment
                  </button>
                </div>

                {/* Book Appointment Modal / Box */}
                {showApptModal && (
                  <form onSubmit={handleBookAppointment} className="border border-primary/30 rounded-xl p-3 bg-primary/5 space-y-2.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between">
                      <p className="text-[13px] font-semibold text-ink">Book New Appointment</p>
                      <button aria-label="Close" type="button" onClick={() => setShowApptModal(false)} className="text-ink-3 hover:text-ink">
                        <X aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      placeholder="Appointment title (e.g. Discovery Call)…"
                      value={apptTitle}
                      onChange={e => setApptTitle(e.target.value)}
                      required
                      className="w-full border border-line-2 bg-surface-1 text-ink rounded-lg px-2.5 py-1.5 text-[13px] outline-none bg-surface-1 focus-visible:ring-1 focus-visible:ring-primary"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-ink-3 block mb-0.5">Date</label>
                        <input
                          type="date"
                          value={apptDate}
                          onChange={e => setApptDate(e.target.value)}
                          required
                          className="w-full border border-line-2 bg-surface-1 text-ink rounded-lg px-2 py-1 text-[13px] outline-none bg-surface-1 focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-ink-3 block mb-0.5">Time</label>
                        <input
                          type="time"
                          value={apptTime}
                          onChange={e => setApptTime(e.target.value)}
                          className="w-full border border-line-2 bg-surface-1 text-ink rounded-lg px-2 py-1 text-[13px] outline-none bg-surface-1 focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-ink-3 block mb-0.5">Duration</label>
                        <select
                          value={apptDuration}
                          onChange={e => setApptDuration(e.target.value)}
                          className="w-full border border-line-2 bg-surface-1 text-ink rounded-lg px-2 py-1 text-[13px] outline-none bg-surface-1 focus-visible:ring-1 focus-visible:ring-primary"
                        >
                          <option value="15">15 mins</option>
                          <option value="30">30 mins</option>
                          <option value="45">45 mins</option>
                          <option value="60">60 mins</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] text-ink-3 block mb-0.5">Notes</label>
                        <input
                          placeholder="Optional notes…"
                          value={apptNotes}
                          onChange={e => setApptNotes(e.target.value)}
                          className="w-full border border-line-2 bg-surface-1 text-ink rounded-lg px-2 py-1 text-[13px] outline-none bg-surface-1 focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowApptModal(false)}
                        className="px-2.5 py-1 text-[13px] border border-line rounded-lg hover:bg-surface-3 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3.5 py-1 text-[13px] bg-primary text-white font-semibold rounded-lg hover:bg-primary/90  cursor-pointer"
                      >
                        Save Appointment
                      </button>
                    </div>
                  </form>
                )}

                {/* Appointments List */}
                <div className="space-y-2">
                  {appointments.length === 0 ? (
                    <div className="text-center py-12 text-ink-3 text-[13px] space-y-1">
                      <Calendar aria-hidden="true" className="w-8 h-8 text-ink-3/40 mx-auto mb-1" />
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
                            "border rounded-xl p-3 bg-surface-1 space-y-1.5  transition-colors",
                            isCompleted ? "border-emerald-500/30 bg-emerald-500/5" : isCancelled ? "border-line opacity-60" : "border-line"
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-semibold text-[13px] text-ink">{a.title}</p>
                              <p className="text-[11px] text-ink-3 flex items-center gap-1 mt-0.5">
                                <Calendar aria-hidden="true" className="w-3 h-3 text-blue-400 flex-shrink-0" />
                                <span className="tabular-nums">
                                  {a.date
                                    ? `${a.date} at ${a.time || ""}${a.duration ? ` (${a.duration}m)` : ""}`
                                    : a.start_time
                                      ? new Date(a.start_time).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
                                      : "No time set"}
                                </span>
                              </p>
                            </div>
                            <span
                              className={cn(
                                "text-[11px] font-semibold px-2 py-0.5 rounded capitalize",
                                isCompleted
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : isCancelled
                                  ? "bg-red-500/15 text-red-300"
                                  : "bg-blue-500/15 text-blue-300"
                              )}
                            >
                              {a.status}
                            </span>
                          </div>

                          {a.notes && (
                            <p className="text-[11px] text-ink-3 bg-surface-3/30 p-1.5 rounded text-[13px] leading-relaxed">
                              {a.notes}
                            </p>
                          )}

                          <div className="flex items-center justify-end gap-1 pt-1 border-t border-line text-[13px]">
                            {!isCompleted && !isCancelled && (
                              <button
                                type="button"
                                onClick={() => handleUpdateApptStatus(a.id, "completed")}
                                className="px-2 py-0.5 text-[11px] text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/15 font-semibold rounded cursor-pointer"
                              >
                                Mark Completed
                              </button>
                            )}
                            {!isCancelled && !isCompleted && (
                              <button
                                type="button"
                                onClick={() => handleUpdateApptStatus(a.id, "cancelled")}
                                className="px-2 py-0.5 text-[11px] text-amber-300 bg-amber-500/10 hover:bg-amber-500/15 font-semibold rounded cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                            <button aria-label="Delete appointment"
                              type="button"
                              onClick={() => handleDeleteAppt(a.id)}
                              className="p-1 text-ink-3 hover:text-red-400 rounded cursor-pointer"
                              title="Delete Appointment"
                            >
                              <Trash2 aria-hidden="true" className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* WORKFLOWS PANEL */}
            {rightPanel === "Workflows" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-[13px] font-semibold text-ink">Workflows</h3>
                    <p className="text-[11.5px] text-ink-3">Automations and drip sequences for this contact.</p>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => setShowAddWorkflowModal(true)}
                    className="flex items-center gap-1.5"
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>Add to Workflow</span>
                  </Button>
                </div>

                {/* Add to Workflow Modal */}
                {showAddWorkflowModal && (
                  <div className="panel p-4 border border-primary/30 bg-surface-2/60 space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-[13px] font-semibold text-ink">Enroll in Workflow</p>
                      <button
                        type="button"
                        onClick={() => setShowAddWorkflowModal(false)}
                        className="text-ink-4 hover:text-ink text-[12px]"
                      >
                        <X aria-hidden="true" className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[12px] font-medium text-ink-2">Select Active Workflow</label>
                      <select
                        value={selectedWorkflowId}
                        onChange={(e) => setSelectedWorkflowId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink focus:outline-none focus:ring-1 focus:ring-primary/40"
                      >
                        <option value="">Choose a workflow…</option>
                        {availableWorkflows.map((w) => (
                          <option key={w.id} value={w.id}>{w.name || w.title || "Untitled Workflow"}</option>
                        ))}
                      </select>
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setShowAddWorkflowModal(false)}
                        disabled={enrollingWorkflow}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleEnrollWorkflow}
                        disabled={enrollingWorkflow || !selectedWorkflowId}
                      >
                        {enrollingWorkflow ? "Enrolling…" : "Enroll Contact"}
                      </Button>
                    </div>
                  </div>
                )}

                {/* Active Workflows Section */}
                <div className="space-y-2">
                  <h4 className="text-[12px] font-semibold uppercase tracking-wider text-ink-3">Active Workflows</h4>
                  {workflowRuns.filter((r) => r.status === "active" || r.status === "running" || r.status === "waiting").length === 0 ? (
                    <div className="rounded-lg border border-line bg-surface-1 p-4 text-center text-[12.5px] text-ink-4">
                      No active workflows for this contact.
                    </div>
                  ) : (
                    workflowRuns
                      .filter((r) => r.status === "active" || r.status === "running" || r.status === "waiting")
                      .map((run) => (
                        <div key={run.id} className="rounded-xl border border-line bg-surface-1 p-3.5 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5">
                              <div className="w-7 h-7 rounded-lg bg-blue-500/10 text-blue-400 flex items-center justify-center shrink-0 mt-0.5">
                                <Zap aria-hidden="true" className="w-3.5 h-3.5" />
                              </div>
                              <div>
                                <p className="font-semibold text-[13px] text-ink">{run.automation_name}</p>
                                <p className="text-[11.5px] text-ink-3">
                                  Enrolled {run.created_at ? new Date(run.created_at).toLocaleDateString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "recently"}
                                </p>
                              </div>
                            </div>
                            <StatusPill tone="blue" className="capitalize">{run.status}</StatusPill>
                          </div>
                          <div className="flex items-center justify-between border-t border-line/60 pt-2 text-[12px]">
                            <span className="text-ink-4">Step: {run.current_step_name || run.current_node_id || "In progress"}</span>
                            <button
                              type="button"
                              onClick={() => handleCancelWorkflowRun(run.id)}
                              disabled={workflowBusyId === run.id}
                              className="text-red-400 hover:text-red-300 text-[11.5px] font-medium"
                            >
                              {workflowBusyId === run.id ? "Removing…" : "Remove from workflow"}
                            </button>
                          </div>
                        </div>
                      ))
                  )}
                </div>

                {/* Past Workflows Section */}
                <div className="space-y-2 pt-2">
                  <h4 className="text-[12px] font-semibold uppercase tracking-wider text-ink-3">Past Workflows</h4>
                  {workflowRuns.filter((r) => r.status === "completed" || r.status === "failed" || r.status === "cancelled" || r.status === "partial").length === 0 ? (
                    <div className="rounded-lg border border-line bg-surface-1 p-4 text-center text-[12.5px] text-ink-4">
                      No past workflow history.
                    </div>
                  ) : (
                    workflowRuns
                      .filter((r) => r.status === "completed" || r.status === "failed" || r.status === "cancelled" || r.status === "partial")
                      .map((run) => (
                        <div key={run.id} className="rounded-xl border border-line bg-surface-1 p-3.5 space-y-1.5 opacity-80 hover:opacity-100 transition-opacity">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-medium text-[13px] text-ink">{run.automation_name}</p>
                              <p className="text-[11.5px] text-ink-3">
                                Ended {run.updated_at ? new Date(run.updated_at).toLocaleDateString([], { month: "short", day: "numeric" }) : ""}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <StatusPill
                                tone={run.status === "completed" ? "green" : run.status === "failed" ? "red" : "neutral"}
                                className="capitalize"
                              >
                                {run.status}
                              </StatusPill>
                              {(run.status === "failed" || run.status === "partial") && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryWorkflowRun(run.id)}
                                  disabled={workflowBusyId === run.id}
                                  title="Retry failed step"
                                  className="grid h-6 w-6 place-items-center rounded bg-surface-2 text-ink-3 hover:text-ink hover:bg-surface-3"
                                >
                                  <RotateCw aria-hidden="true" className={cn("w-3 h-3", workflowBusyId === run.id && "animate-spin")} />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ))
                  )}
                </div>
              </div>
            )}

            {/* 6. DOCUMENTS */}
            {rightPanel === "Documents" && (
              <div className="space-y-3.5">
                <ContactContracts accountId={accountId} contactId={contactId} contact={mergedContact} />
                <div className="flex items-center justify-between border-t border-line pt-3.5">
                  <span className="text-[13px] font-semibold text-ink">
                    Documents & Files ({documents.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowDocModal(true)}
                    className="flex items-center gap-1 px-2.5 py-1 bg-primary text-white rounded-lg text-[13px] font-semibold hover:bg-primary/90 transition-colors cursor-pointer "
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Document
                  </button>
                </div>

                {/* Add Document Box */}
                {showDocModal && (
                  <form onSubmit={handleAddDocument} className="panel space-y-3 p-4">
                    <div className="flex items-center justify-between">
                      <p className="text-[13px] font-semibold text-ink">Add Document</p>
                      <Segmented
                        items={[{ key: "file", label: "Upload File" }, { key: "link", label: "Link" }]}
                        value={docMode}
                        onChange={setDocMode}
                      />
                    </div>
                    {docMode === "file" ? (
                      <div>
                        <label htmlFor="doc-file" className="mb-1 block text-[12.5px] font-medium text-ink-2">File</label>
                        <input
                          key="doc-file"
                          id="doc-file"
                          type="file"
                          onChange={e => {
                            const f = e.target.files?.[0] || null;
                            setDocFile(f);
                            if (f && !docTitle.trim()) setDocTitle(f.name.replace(/\.[^.]+$/, ""));
                          }}
                          className="block w-full text-[13px] text-ink-2 file:mr-3 file:h-8 file:rounded-lg file:border file:border-line-2 file:bg-surface-2 file:px-3 file:text-[13px] file:text-ink hover:file:bg-surface-3"
                        />
                        <p className="mt-1 text-[12px] text-ink-4">Up to 25 MB. Stored privately for this sub-account.</p>
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="doc-url" className="mb-1 block text-[12.5px] font-medium text-ink-2">Link / URL</label>
                        <input
                          key="doc-url"
                          id="doc-url"
                          type="url"
                          inputMode="url"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="https://drive.google.com/…"
                          value={docUrl}
                          onChange={e => setDocUrl(e.target.value)}
                          className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                        />
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="doc-title" className="mb-1 block text-[12.5px] font-medium text-ink-2">Title</label>
                        <input
                          id="doc-title"
                          placeholder="e.g. Signed Agreement"
                          value={docTitle}
                          onChange={e => setDocTitle(e.target.value)}
                          className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                        />
                      </div>
                      <div>
                        <label htmlFor="doc-category" className="mb-1 block text-[12.5px] font-medium text-ink-2">Category</label>
                        <select
                          id="doc-category"
                          value={docCategory}
                          onChange={e => setDocCategory(e.target.value)}
                          className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13.5px] text-ink focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                        >
                          <option value="Contract">Contract</option>
                          <option value="Proposal">Proposal</option>
                          <option value="Invoice">Invoice</option>
                          <option value="ID Verification">ID Verification</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                    </div>
                    <input
                      aria-label="Notes"
                      placeholder="Optional notes…"
                      value={docNotes}
                      onChange={e => setDocNotes(e.target.value)}
                      className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                    />
                    {docUploading && docMode === "file" && (
                      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={docProgress} aria-valuemin={0} aria-valuemax={100} aria-label="Upload progress">
                        <div className="h-full bg-primary transition-[width]" style={{ width: `${docProgress}%` }} />
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => setShowDocModal(false)} disabled={docUploading}>Cancel</Button>
                      <Button type="submit" size="sm" disabled={docUploading}>
                        {docUploading ? (docMode === "file" ? `Uploading… ${docProgress}%` : "Saving…") : docMode === "file" ? "Upload File" : "Save Link"}
                      </Button>
                    </div>
                  </form>
                )}

                {/* Documents List */}
                <div className="space-y-2">
                  {documents.length === 0 ? (
                    <div className="text-center py-12 text-ink-3 text-[13px] space-y-1">
                      <FileText aria-hidden="true" className="w-8 h-8 text-ink-3/40 mx-auto mb-1" />
                      <p>No documents uploaded for this contact.</p>
                    </div>
                  ) : (
                    documents.map(d => (
                      <div
                        key={d.id}
                        className="border border-line rounded-xl p-3 bg-surface-1 space-y-1  hover:border-primary/40 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2">
                            <div className="w-7 h-7 rounded-lg bg-blue-500/10 text-blue-400 flex items-center justify-center flex-shrink-0 mt-0.5">
                              <FileText aria-hidden="true" className="w-3.5 h-3.5" />
                            </div>
                            <div>
                              <p className="font-semibold text-[13px] text-ink">{d.title}</p>
                              <div className="flex items-center gap-2 mt-0.5 text-[11px] text-ink-3">
                                <span className="bg-surface-3 px-1.5 py-0.2 rounded font-medium">{d.category}</span>
                                <span>{new Date(d.created_date).toLocaleDateString()}</span>
                                {d.size_bytes ? <span className="tabular-nums">{d.size_bytes >= 1048576 ? `${(d.size_bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(d.size_bytes / 1024))} KB`}</span> : null}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1">
                            {d.url && d.url !== "#" && (
                              <a
                                href={d.url.startsWith("http") ? d.url : `https://${d.url}`}
                                target="_blank"
                                rel="noreferrer"
                                className="p-1 text-blue-400 hover:bg-primary/10 rounded"
                                title={d.storage_path ? "Open File" : "Open Link"}
                                aria-label={d.storage_path ? `Open ${d.title}` : `Open link for ${d.title}`}
                              >
                                <ExternalLink aria-hidden="true" className="w-3.5 h-3.5" />
                              </a>
                            )}
                            <button aria-label="Delete document"
                              type="button"
                              onClick={() => handleDeleteDoc(d.id)}
                              className="p-1 text-ink-3 hover:text-red-400 rounded cursor-pointer"
                              title="Delete Document"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {d.notes && (
                          <p className="text-[11px] text-ink-3 pl-9 leading-relaxed">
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
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-ink">Invoices & Payments</span>
                  <Link
                    to={`/account/${accountId}/payments`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
                  >
                    <Plus aria-hidden="true" className="h-3.5 w-3.5" /> Create Invoice
                  </Link>
                </div>

                {payData.loading ? (
                  <p className="py-8 text-center text-[13px] text-ink-3" role="status">Loading payments…</p>
                ) : payData.error ? (
                  <div className="panel"><EmptyState icon={DollarSign} title="Payments Unavailable" body={payData.error} /></div>
                ) : payData.invoices.length === 0 && payData.transactions.length === 0 && payments.length === 0 ? (
                  <div className="panel">
                    <EmptyState
                      icon={DollarSign}
                      title="No Invoices or Payments"
                      body="Invoices sent to this contact and the payments they make show up here."
                    />
                  </div>
                ) : (
                  <>
                    {payData.invoices.length > 0 && (
                      <section className="panel overflow-hidden" aria-label="Invoices">
                        <h3 className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-ink-3">Invoices</h3>
                        <ul className="divide-y divide-line">
                          {payData.invoices.map(inv => (
                            <li key={inv.id} className="flex items-center gap-3 px-4 py-2.5">
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px] font-medium text-ink">{inv.title}{inv.number ? <span className="ml-1.5 font-mono text-[11.5px] text-ink-4">{inv.number}</span> : null}</p>
                                <p className="text-[12px] text-ink-3 tabular-nums">
                                  {inv.created_at ? new Date(inv.created_at).toLocaleDateString() : ""}
                                  {inv.due_date ? ` · Due ${inv.due_date}` : ""}
                                </p>
                              </div>
                              <StatusPill tone={inv.status === "paid" ? "green" : inv.status === "void" ? "neutral" : inv.status === "draft" ? "neutral" : "amber"} className="capitalize">{inv.status}</StatusPill>
                              <span className="w-24 text-right text-[13px] font-medium text-ink tabular-nums">{formatMinor(inv.total_cents, inv.currency || currencyForAccount(subAccountData))}</span>
                              {inv.public_token ? (
                                <a href={`/pay/invoice/${inv.public_token}`} target="_blank" rel="noreferrer" aria-label={`Open invoice ${inv.number || inv.title}`} title="Open invoice" className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                                </a>
                              ) : (
                                <Link to={`/account/${accountId}/payments`} aria-label={`Open ${inv.title} in Payments`} title="Open in Payments" className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                                </Link>
                              )}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {payData.transactions.length > 0 && (
                      <section className="panel overflow-hidden" aria-label="Transactions">
                        <h3 className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-ink-3">Transactions</h3>
                        <ul className="divide-y divide-line">
                          {payData.transactions.map(tx => (
                            <li key={tx.id} className="flex items-center gap-3 px-4 py-2.5">
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px] font-medium text-ink">{tx.description}</p>
                                <p className="text-[12px] text-ink-3 tabular-nums">
                                  {tx.created_at ? new Date(tx.created_at).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
                                  {tx.method ? ` · ${String(tx.method).replace(/_/g, " ")}` : ""}
                                </p>
                              </div>
                              <StatusPill tone={tx.status === "succeeded" ? "green" : tx.status === "failed" ? "red" : tx.status === "refunded" ? "neutral" : "amber"} className="capitalize">{tx.status}</StatusPill>
                              <span className="w-24 text-right text-[13px] font-medium text-ink tabular-nums">{formatMinor(tx.amount_cents, tx.currency || currencyForAccount(subAccountData))}</span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {payments.length > 0 && (
                      <section className="panel overflow-hidden" aria-label="Earlier payment records">
                        <h3 className="border-b border-line px-4 py-2.5 text-[12.5px] font-medium text-ink-3">Earlier Records <span className="text-ink-4">(read-only)</span></h3>
                        <ul className="divide-y divide-line">
                          {payments.map(p => {
                            // Legacy Payment docs: method / payment_method, paid / completed, Timestamp or ISO dates (lib/paymentDisplay.js).
                            const v = paymentRecordView(p);
                            const cur = p.currency || currencyForAccount(subAccountData);
                            return (
                            <li key={p.id} className="flex items-center gap-3 px-4 py-2.5">
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px] font-medium text-ink">{p.description || "Payment"}</p>
                                <p className="text-[12px] text-ink-3 tabular-nums">{v.method}{v.date ? ` · ${v.date.toLocaleDateString()}` : ""}</p>
                              </div>
                              <StatusPill tone={v.paid ? "green" : "amber"} className="capitalize">{v.status}</StatusPill>
                              <span className="w-24 text-right text-[13px] font-medium text-ink tabular-nums">{formatMinor(toMinor(Number(p.amount) || 0, cur), cur)}</span>
                            </li>
                            );
                          })}
                        </ul>
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

          </div>
          </div>
          </div>
        )}
        </ResizablePanel>

        {showRightPanel && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={32} minSize={22} maxSize={45} className="h-full min-h-0">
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
                onAuditLogs={() => setShowAuditLogs(true)}
                onVerifyEmail={usesPostgres(accountId) ? handleVerifyEmail : null}
                verifyingEmail={verifyingEmail}
                onSave={handleSaveContact}
                saving={saving}
              />
            </ResizablePanel>
          </>
        )}

      </ResizablePanelGroup>

      {showAuditLogs && (
        <ContactAuditLogDialog accountId={accountId} contactId={contactId} contactName={fullName} onClose={() => setShowAuditLogs(false)} />
      )}
    </div>
  );
}

/** Facts of this contact for the AI summary when the sub-account is still on Firestore (Postgres loads its own). */
function aiContactRecords(contact, activities = [], appointments = []) {
  const c = contact || {};
  return {
    contact: { name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.full_name || c.name || "", company: c.company || c.company_name, job_title: c.job_title, status: c.status, source: c.source, tags: c.tags, created_at: c.created_date || c.created_at, last_activity_at: c.last_activity_at },
    recent_activity: (activities || []).slice(0, 40).map((a) => ({ type: a.type, direction: a.direction, title: a.title, text: String(a.description || a.body || "").slice(0, 600), at: a.created_date || a.created_at })),
    appointments: (appointments || []).slice(0, 10).map((a) => ({ title: a.title, status: a.status, start_time: a.start_time || a.start })),
  };
}
