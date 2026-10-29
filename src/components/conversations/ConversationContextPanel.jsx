import { useState, useEffect, useMemo } from "react";
import {
  X, ChevronDown, Plus, Tag, Phone, Mail, MessageSquare,
  StickyNote, Trash2, Search, BellOff,
  ExternalLink, Check, Building2, Globe,
  Unlink, CheckCircle2, User, SlidersHorizontal, Calendar
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  collection, query, where, getDocs, addDoc, updateDoc, deleteDoc, doc
} from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { requestDialer } from "@/lib/dialerStore";
import PhoneInput from "@/components/ui/phone-input";

const SOURCE_OPTIONS = [
  { value: "website", label: "Website" },
  { value: "referral", label: "Referral" },
  { value: "social_media", label: "Social Media" },
  { value: "cold_outreach", label: "Cold Outreach" },
  { value: "paid_ads", label: "Paid Ads" },
  { value: "event", label: "Event" },
  { value: "other", label: "Other" },
];

const TYPE_OPTIONS = [
  { value: "lead", label: "Lead" },
  { value: "prospect", label: "Prospect" },
  { value: "customer", label: "Customer" },
  { value: "churned", label: "Churned" },
  { value: "unqualified", label: "Unqualified" },
];

/* ── helpers ─────────────────────────────────────── */

function CardSection({ title, children, defaultOpen = true, count, extra }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden shadow-2xs">
      <div className="w-full flex items-center justify-between px-3.5 py-2.5 bg-muted/40 dark:bg-muted/20 hover:bg-muted/60 transition-colors">
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          className="flex-1 flex items-center justify-between text-left"
        >
          <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
            {title}
            {typeof count === "number" && (
              <span className="text-[10px] font-bold text-muted-foreground bg-muted rounded-full px-1.5">{count}</span>
            )}
          </span>
          <ChevronDown className={cn("w-3.5 h-3.5 text-muted-foreground transition-transform mr-2", !open && "-rotate-90")} />
        </button>
        {extra}
      </div>
      {open && <div className="px-3.5 pb-3 pt-2 space-y-3">{children}</div>}
    </div>
  );
}

function InlineField({ label, value, onChange, onBlur, type = "text", placeholder, disabled = false, rightElement, required = false }) {
  return (
    <div>
      <div className="flex items-center justify-between">
        <label className="block text-[10px] text-muted-foreground mb-0.5 font-medium">
          {label} {required && <span className="text-red-500">*</span>}
        </label>
        {rightElement}
      </div>
      {type === "tel" ? (
        <PhoneInput
          value={value || ""}
          onChange={e => {
            const v = e?.target ? e.target.value : e;
            onChange(v);
            onBlur?.(v);
          }}
          disabled={disabled}
          placeholder={placeholder || label}
          size="sm"
          className="mt-1"
        />
      ) : (
        <input
          type={type}
          disabled={disabled}
          value={value || ""}
          onChange={e => onChange(e.target.value)}
          onBlur={e => onBlur?.(e.target.value)}
          placeholder={placeholder || label}
          className="w-full border-0 border-b border-border/60 bg-transparent px-0 py-1 text-xs font-medium text-foreground outline-none focus:border-primary disabled:opacity-60 transition-colors"
        />
      )}
    </div>
  );
}

function InlineSelectField({ label, value, onChange, onBlur, options = [], placeholder, rightElement, required = false }) {
  return (
    <div>
      <div className="flex items-center justify-between">
        <label className="block text-[10px] text-muted-foreground mb-0.5 font-medium">
          {label} {required && <span className="text-red-500">*</span>}
        </label>
        {rightElement}
      </div>
      <select
        value={value || ""}
        onChange={e => {
          onChange(e.target.value);
          onBlur?.(e.target.value);
        }}
        className="w-full border-0 border-b border-border/60 bg-transparent px-0 py-1 text-xs font-medium text-foreground outline-none focus:border-primary transition-colors cursor-pointer"
      >
        <option value="" className="bg-card text-foreground">{placeholder || "-- Select option --"}</option>
        {options.map(o => {
          const val = typeof o === "object" ? o.value : o;
          const lbl = typeof o === "object" ? o.label : o;
          return (
            <option key={val} value={val} className="bg-card text-foreground">
              {lbl}
            </option>
          );
        })}
      </select>
    </div>
  );
}

/* ── main component ──────────────────────────────── */

export default function ConversationContextPanel({
  contact,
  accountId,
  onContactUpdated,
  onClose,
  visible = true,
  allContacts = [],
  teamMembers = [],
  currentUser = null,
  onDelete,
  onOpenContact,
  onSelectContact,
  activeTab: controlledTab,
  onTabChange,
  onCall,
  onEmail,
  onSms,
}) {
  const [internalTab, setInternalTab] = useState("Contact");
  const tab = controlledTab !== undefined ? controlledTab : internalTab;
  const setTab = (newTab) => {
    if (onTabChange) onTabChange(newTab);
    else setInternalTab(newTab);
  };

  const [form, setForm] = useState({});
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState("");
  const [showTagInput, setShowTagInput] = useState(false);
  const [showFollowersMenu, setShowFollowersMenu] = useState(false);
  const [fieldSearch, setFieldSearch] = useState("");
  const [notes, setNotes] = useState([]);
  const [newNote, setNewNote] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [opportunities, setOpportunities] = useState([]);
  const [saving, setSaving] = useState(false);
  const [internalTeamMembers, setInternalTeamMembers] = useState([]);

  // Self-heal team members if empty
  useEffect(() => {
    if (teamMembers && teamMembers.length > 0) return;
    Promise.all([
      getDocs(collection(db, "Users")).catch(() => ({ docs: [] })),
      getDocs(collection(db, "User")).catch(() => ({ docs: [] })),
    ]).then(([s1, s2]) => {
      const list = [
        ...(s1.docs || []).map(d => ({ id: d.id, ...d.data() })),
        ...(s2.docs || []).map(d => ({ id: d.id, ...d.data() })),
      ];
      if (list.length > 0) setInternalTeamMembers(list);
    }).catch(() => {});
  }, [teamMembers?.length]);

  const allTeamMembers = useMemo(() => {
    const list = [...(teamMembers || []), ...(internalTeamMembers || [])];
    const u = currentUser || auth.currentUser;
    if (u && !list.some(x => x.id === u.uid || x.email === u.email)) {
      list.push({
        id: u.uid || "me",
        email: u.email || "",
        name: u.displayName || u.email?.split("@")[0] || "Myself",
        full_name: u.displayName || u.email?.split("@")[0] || "Myself",
        role: "Admin"
      });
    }
    const seen = new Set();
    const result = [];
    list.forEach(m => {
      const key = m.email || m.id;
      if (!key || seen.has(key)) return;
      seen.add(key);
      const computedName = m.full_name || m.name || m.display_name || (m.first_name ? `${m.first_name} ${m.last_name || ""}`.trim() : m.email);
      result.push({
        ...m,
        name: computedName,
        full_name: computedName,
      });
    });
    return result;
  }, [teamMembers, internalTeamMembers, currentUser]);

  // Business state
  const [showBusinessDialog, setShowBusinessDialog] = useState(false);
  const [businessSearchQuery, setBusinessSearchQuery] = useState("");
  const [businessMode, setBusinessMode] = useState("existing"); // "existing" | "new"
  const [newBusinessForm, setNewBusinessForm] = useState({
    name: "",
    job_title: "",
    website: "",
    phone: "",
    email: "",
    industry: "",
    address: "",
    city: "",
    state: "",
    postal_code: "",
    country: "",
  });

  // DND state
  const [dnd, setDnd] = useState({ all: false, email: false, sms: false, calls: false, whatsapp: false });

  // Sync form when contact changes
  useEffect(() => {
    if (!contact) return;
    setForm({
      first_name: contact.first_name || "",
      last_name: contact.last_name || "",
      email: contact.email || "",
      phone: contact.phone || "",
      company: contact.company || contact.business_name || "",
      business_name: contact.business_name || contact.company || "",
      job_title: contact.job_title || contact.designation || "",
      assigned_to: contact.assigned_to || "",
      followers: Array.isArray(contact.followers) ? contact.followers : [],
      date_of_birth: contact.date_of_birth || "",
      address: contact.address || contact.street_address || "",
      city: contact.city || "",
      state: contact.state || "",
      postal_code: contact.postal_code || "",
      country: contact.country || "",
      website: contact.website || "",
      business_phone: contact.business_phone || "",
      business_email: contact.business_email || "",
      industry: contact.industry || "",
      business_description: contact.business_description || contact.description || "",
      source: contact.source || contact.contact_source || "",
      contact_type: contact.contact_type || contact.type || contact.status || "",
    });
    setTags(Array.isArray(contact.tags) ? [...contact.tags] : []);
    setDnd(contact.dnd || contact.dnd_settings || { all: false, email: false, sms: false, calls: false, whatsapp: false });
    setShowBusinessDialog(false);
  }, [
    contact?.id,
    contact?.first_name,
    contact?.last_name,
    contact?.email,
    contact?.phone,
    contact?.company,
    contact?.business_name,
    contact?.job_title,
    contact?.assigned_to,
    contact?.followers,
    contact?.date_of_birth,
    contact?.source,
    contact?.contact_source,
    contact?.status,
    contact?.contact_type,
    contact?.address,
    contact?.city,
    contact?.state,
    contact?.postal_code,
    contact?.country,
    contact?.website,
    contact?.business_phone,
    contact?.business_email,
    contact?.industry,
    contact?.updated_at
  ]);

  // Load notes and opportunities when contact changes
  useEffect(() => {
    if (!contact?.id || !accountId) return;

    // Load internal notes
    const loadNotes = async () => {
      try {
        const q = query(
          collection(db, "Activity"),
          where("contact_id", "==", contact.id),
          where("sub_account_id", "==", accountId),
          where("type", "==", "note")
        );
        const snap = await getDocs(q);
        const noteList = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => new Date(b.created_date || 0).getTime() - new Date(a.created_date || 0).getTime());
        setNotes(noteList);
      } catch (err) {
        console.warn("Failed to load notes:", err);
      }
    };

    // Load opportunities
    const loadOpportunities = async () => {
      try {
        const q = query(
          collection(db, "Opportunity"),
          where("contact_id", "==", contact.id),
          where("sub_account_id", "==", accountId)
        );
        const snap = await getDocs(q);
        setOpportunities(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch {
        setOpportunities([]);
      }
    };

    loadNotes();
    loadOpportunities();
  }, [contact?.id, accountId]);

  /* ── Derived Business & Colleagues Data ────── */

  const currentCompanyName = (form.company || form.business_name || "").trim();

  // List of existing companies in account
  const existingCompanies = useMemo(() => {
    if (!allContacts || allContacts.length === 0) return [];
    const map = new Map();
    allContacts.forEach((c) => {
      const bName = (c.company || c.business_name || "").trim();
      if (!bName) return;
      const key = bName.toLowerCase();
      const item = map.get(key) || {
        name: bName,
        count: 0,
        website: c.website || "",
        phone: c.business_phone || c.phone || "",
        email: c.business_email || c.email || "",
        address: c.address || c.street_address || "",
        city: c.city || "",
        state: c.state || "",
        country: c.country || "",
        industry: c.industry || "",
      };
      item.count += 1;
      if (!item.website && c.website) item.website = c.website;
      if (!item.address && c.address) item.address = c.address;
      map.set(key, item);
    });
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [allContacts]);

  // Filtered existing companies for autocomplete / search
  const filteredExistingCompanies = useMemo(() => {
    if (!businessSearchQuery.trim()) return existingCompanies;
    const q = businessSearchQuery.trim().toLowerCase();
    return existingCompanies.filter((b) => b.name.toLowerCase().includes(q));
  }, [existingCompanies, businessSearchQuery]);

  // Colleagues belonging to this same company
  const colleagues = useMemo(() => {
    if (!currentCompanyName || !allContacts || allContacts.length === 0) return [];
    const lower = currentCompanyName.toLowerCase();
    return allContacts.filter(
      (c) => c.id !== contact?.id && (c.company || c.business_name || "").trim().toLowerCase() === lower
    );
  }, [allContacts, currentCompanyName, contact?.id]);

  /* ── Field persistence ────────────── */

  const persistField = async (key, value) => {
    if (!contact?.id) return;
    try {
      const updates = { [key]: value, updated_at: new Date().toISOString() };
      // Keep company & business_name aligned
      if (key === "company") updates.business_name = value;
      if (key === "business_name") updates.company = value;
      // Keep source & contact_source aligned
      if (key === "source") updates.contact_source = value;
      if (key === "contact_source") updates.source = value;
      // Keep contact_type & status aligned
      if (key === "contact_type") updates.status = value;
      if (key === "status") updates.contact_type = value;

      await updateDoc(doc(db, "Contact", contact.id), updates);
      onContactUpdated?.({ ...contact, ...updates });
    } catch (err) {
      console.error("Failed to update field:", err);
    }
  };

  const handleFieldChange = (key, value) => {
    setForm(prev => {
      const next = { ...prev, [key]: value };
      if (key === "company") next.business_name = value;
      if (key === "business_name") next.company = value;
      if (key === "source") next.contact_source = value;
      if (key === "contact_source") next.source = value;
      if (key === "contact_type") next.status = value;
      if (key === "status") next.contact_type = value;
      return next;
    });
  };

  /* ── Link Existing Business ────────────── */

  const linkExistingBusiness = async (biz) => {
    if (!contact?.id) return;
    try {
      const updates = {
        company: biz.name,
        business_name: biz.name,
        website: biz.website || form.website || "",
        business_phone: biz.phone || form.business_phone || "",
        business_email: biz.email || form.business_email || "",
        address: biz.address || form.address || "",
        city: biz.city || form.city || "",
        state: biz.state || form.state || "",
        country: biz.country || form.country || "",
        industry: biz.industry || form.industry || "",
        updated_at: new Date().toISOString(),
      };

      setForm(prev => ({ ...prev, ...updates }));
      await updateDoc(doc(db, "Contact", contact.id), updates);
      onContactUpdated?.({ ...contact, ...updates });
      setShowBusinessDialog(false);
      setBusinessSearchQuery("");
      toast.success(`Linked to business: ${biz.name}`);
    } catch (err) {
      toast.error("Failed to link business");
    }
  };

  /* ── Create New Business & Link ────────────── */

  const createAndLinkNewBusiness = async (e) => {
    e?.preventDefault();
    if (!contact?.id) return;
    const bName = newBusinessForm.name.trim();
    if (!bName) {
      toast.error("Please enter a Business Name");
      return;
    }

    try {
      const updates = {
        company: bName,
        business_name: bName,
        job_title: newBusinessForm.job_title || form.job_title || "",
        website: newBusinessForm.website || "",
        business_phone: newBusinessForm.phone || "",
        business_email: newBusinessForm.email || "",
        industry: newBusinessForm.industry || "",
        address: newBusinessForm.address || "",
        city: newBusinessForm.city || "",
        state: newBusinessForm.state || "",
        postal_code: newBusinessForm.postal_code || "",
        country: newBusinessForm.country || "",
        updated_at: new Date().toISOString(),
      };

      setForm(prev => ({ ...prev, ...updates }));
      await updateDoc(doc(db, "Contact", contact.id), updates);

      // Also persist to Company collection
      try {
        await addDoc(collection(db, "Company"), {
          name: bName,
          sub_account_id: accountId,
          ...updates,
          created_at: new Date().toISOString(),
        });
      } catch (err) {
        console.warn("Company collection save fallback:", err);
      }

      onContactUpdated?.({ ...contact, ...updates });
      setShowBusinessDialog(false);
      setNewBusinessForm({
        name: "",
        job_title: "",
        website: "",
        phone: "",
        email: "",
        industry: "",
        address: "",
        city: "",
        state: "",
        postal_code: "",
        country: "",
      });
      toast.success(`Created & linked business "${bName}"`);
    } catch (err) {
      toast.error("Failed to create business");
    }
  };

  /* ── Unlink Business ────────────── */

  const unlinkBusiness = async () => {
    if (!contact?.id) return;
    try {
      const updates = {
        company: "",
        business_name: "",
        updated_at: new Date().toISOString(),
      };
      setForm(prev => ({ ...prev, company: "", business_name: "" }));
      await updateDoc(doc(db, "Contact", contact.id), updates);
      onContactUpdated?.({ ...contact, ...updates });
      toast.success("Business unlinked from contact");
    } catch (err) {
      toast.error("Failed to unlink business");
    }
  };

  /* ── Tags ────────────── */

  const addTag = async (e) => {
    if (e.key !== "Enter") return;
    const tag = tagInput.trim();
    if (!tag || tags.includes(tag)) return;
    const nextTags = [...tags, tag];
    setTags(nextTags);
    setTagInput("");
    try {
      await updateDoc(doc(db, "Contact", contact.id), { tags: nextTags, updated_at: new Date().toISOString() });
      onContactUpdated?.({ ...contact, tags: nextTags });
    } catch (err) {
      toast.error("Failed to add tag");
    }
  };

  const removeTag = async (tag) => {
    const nextTags = tags.filter(t => t !== tag);
    setTags(nextTags);
    try {
      await updateDoc(doc(db, "Contact", contact.id), { tags: nextTags, updated_at: new Date().toISOString() });
      onContactUpdated?.({ ...contact, tags: nextTags });
    } catch (err) {
      toast.error("Failed to remove tag");
    }
  };

  /* ── DND ────────────── */

  const toggleDnd = async (channel, checked) => {
    const next = channel === "all"
      ? { all: checked, email: checked, sms: checked, calls: checked, whatsapp: checked }
      : { ...dnd, [channel]: checked };
    setDnd(next);
    try {
      await updateDoc(doc(db, "Contact", contact.id), { dnd: next, updated_at: new Date().toISOString() });
      onContactUpdated?.({ ...contact, dnd: next });
    } catch (err) {
      toast.error("Failed to update DND settings");
    }
  };

  /* ── Notes ────────────── */

  const addNote = async () => {
    if (!newNote.trim() || noteSaving) return;
    setNoteSaving(true);
    try {
      const u = auth.currentUser;
      const noteDoc = {
        type: "note",
        title: "Internal Note",
        description: newNote.trim(),
        contact_id: contact.id,
        contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.phone || "",
        sub_account_id: accountId,
        owner_email: u?.email || "",
        visibility: "internal",
        direction: "internal",
        status: "completed",
        created_date: new Date().toISOString(),
      };
      const ref = await addDoc(collection(db, "Activity"), noteDoc);
      setNotes(prev => [{ id: ref.id, ...noteDoc }, ...prev]);
      setNewNote("");
      toast.success("Note added");
    } catch (err) {
      toast.error("Failed to add note");
    } finally {
      setNoteSaving(false);
    }
  };

  const deleteNote = async (noteId) => {
    try {
      await deleteDoc(doc(db, "Activity", noteId));
      setNotes(prev => prev.filter(n => n.id !== noteId));
      toast.success("Note deleted");
    } catch (err) {
      toast.error("Failed to delete note");
    }
  };

  /* ── Save all ────────────── */

  const saveAll = async () => {
    if (!contact?.id) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, "Contact", contact.id), {
        ...form,
        tags,
        dnd,
        updated_at: new Date().toISOString(),
      });
      onContactUpdated?.({ ...contact, ...form, tags, dnd });
      toast.success("Contact and Business details updated");
    } catch (err) {
      toast.error("Failed to save contact");
    } finally {
      setSaving(false);
    }
  };

  if (!visible || !contact) return null;

  const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.phone || "Contact";
  const initials = name.split(/\s+/).map(n => n[0]).join("").slice(0, 2).toUpperCase() || "?";
  const businessInitials = currentCompanyName ? currentCompanyName.slice(0, 2).toUpperCase() : "";

  return (
    <div className="h-full w-full border-l border-border bg-slate-50 dark:bg-slate-950/30 flex flex-col overflow-hidden select-none">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-card border-b border-border flex-shrink-0">
        <span className="text-xs font-bold text-foreground">Contact Details</span>
        <div className="flex items-center gap-1">
          {onOpenContact && (
            <button
              type="button"
              onClick={onOpenContact}
              className="p-1 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title="Open Full Contact Page"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="p-1 hover:bg-destructive/15 rounded-lg text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
              title="Delete Contact"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            title="Close Panel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Identity Card */}
      <div className="px-4 pt-3 pb-3 bg-card border-b border-border flex-shrink-0 space-y-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center flex-shrink-0 shadow-xs">
            {initials}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-foreground truncate">{name}</p>
            <p className="text-[11px] text-muted-foreground truncate">
              {contact.phone || ""} {contact.email ? `• ${contact.email}` : ""}
            </p>
            {currentCompanyName && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary mt-0.5">
                <Building2 className="w-2.5 h-2.5" /> {currentCompanyName}
              </span>
            )}
          </div>
        </div>

        {/* Owner & Followers Grid - Matching Contacts Page */}
        <div className="grid grid-cols-2 gap-2.5 pt-0.5">
          <div>
            <p className="text-[10px] text-muted-foreground mb-1 font-medium">Owner</p>
            <div className="flex items-center gap-1.5 border border-border rounded-lg px-2 py-1.5 bg-background">
              <User className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
              <select
                value={form.assigned_to || ""}
                onChange={e => {
                  handleFieldChange("assigned_to", e.target.value);
                  persistField("assigned_to", e.target.value);
                }}
                className="w-full text-xs outline-none bg-transparent border-0 cursor-pointer text-foreground font-medium truncate"
              >
                <option value="">Unassigned</option>
                {allTeamMembers.map(u => {
                  const val = u.full_name || u.name || u.email;
                  return (
                    <option key={u.id || u.email} value={val}>
                      {val}
                    </option>
                  );
                })}
                {form.assigned_to && !allTeamMembers.some(u => (u.full_name === form.assigned_to || u.name === form.assigned_to || u.email === form.assigned_to)) && (
                  <option value={form.assigned_to}>{form.assigned_to}</option>
                )}
              </select>
            </div>
          </div>

          <div className="relative">
            <p className="text-[10px] text-muted-foreground mb-1 font-medium">Followers ({form.followers?.length || 0})</p>
            <button
              type="button"
              onClick={() => setShowFollowersMenu(o => !o)}
              className="w-full flex items-center justify-between border border-border rounded-lg px-2 py-1.5 text-xs text-foreground bg-background hover:bg-muted/40 cursor-pointer"
            >
              <span className="flex items-center gap-1 truncate">
                <User className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                <span className="truncate">{form.followers?.length ? `${form.followers.length} assigned` : "None"}</span>
              </span>
              <ChevronDown className="w-3 h-3 text-muted-foreground flex-shrink-0" />
            </button>
            {showFollowersMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowFollowersMenu(false)} />
                <div className="absolute top-full right-0 mt-1 z-50 w-48 bg-card border border-border rounded-xl shadow-xl p-2 max-h-48 overflow-y-auto">
                  <p className="text-[10px] font-bold text-muted-foreground px-1 pb-1 uppercase tracking-wider">Select Followers</p>
                  {allTeamMembers.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground p-1">No team members</p>
                  ) : (
                    allTeamMembers.map(u => {
                      const uName = u.full_name || u.name || u.email;
                      const isChecked = (form.followers || []).includes(uName);
                      return (
                        <label key={u.id || u.email} className="flex items-center gap-2 px-1.5 py-1 text-xs hover:bg-muted/60 rounded cursor-pointer text-foreground">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={e => {
                              const next = e.target.checked
                                ? [...(form.followers || []), uName]
                                : (form.followers || []).filter(x => x !== uName);
                              handleFieldChange("followers", next);
                              persistField("followers", next);
                            }}
                            className="rounded text-primary h-3.5 w-3.5 border-input cursor-pointer"
                          />
                          <span className="truncate">{uName}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Tags */}
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <p className="text-[10px] font-medium text-muted-foreground">Tags ({tags.length})</p>
            <button
              type="button"
              onClick={() => setShowTagInput(s => !s)}
              className="text-primary hover:opacity-80 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {tags.map(t => (
              <span key={t} className="flex items-center gap-0.5 text-[10px] bg-muted text-foreground px-1.5 py-0.5 rounded font-medium">
                <Tag className="w-2.5 h-2.5 text-muted-foreground" />{t}
                <button type="button" onClick={() => removeTag(t)} className="ml-0.5 hover:text-red-500">
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
            {tags.length === 0 && !showTagInput && (
              <span className="text-[10px] text-muted-foreground italic">No tags</span>
            )}
          </div>
          {showTagInput && (
            <input
              autoFocus
              value={tagInput}
              onChange={e => setTagInput(e.target.value)}
              onKeyDown={addTag}
              placeholder="Tag name + Enter"
              className="mt-1.5 w-full border border-input rounded-md px-2 py-1 text-[11px] outline-none focus:ring-1 focus:ring-primary bg-background"
            />
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-4 bg-card border-b border-border flex-shrink-0">
        {[
          { key: "Contact", label: "Contact" },
          { key: "Business", label: "Business" },
          { key: "Notes", label: "Notes" },
          { key: "DND", label: "DND" },
        ].map(({ key, label }) => {
          const isActive = tab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                "py-2 text-[11px] font-bold border-b-2 transition-colors cursor-pointer text-center",
                isActive
                  ? "border-primary text-foreground bg-muted/40"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
              {key === "Business" && currentCompanyName && (
                <span className="ml-1 w-1.5 h-1.5 rounded-full bg-blue-600 inline-block align-middle" />
              )}
              {key === "Notes" && notes.length > 0 && (
                <span className="ml-1 text-[9px] bg-amber-100 dark:bg-amber-900 text-amber-700 dark:text-amber-300 rounded-full px-1">
                  {notes.length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">

        {/* ── Contact Tab ── */}
        {tab === "Contact" && (
          <>
            {/* Search fields and folders */}
            <div className="flex items-center gap-2 bg-card border border-border rounded-lg px-2.5 py-1.5">
              <Search className="w-3.5 h-3.5 text-muted-foreground" />
              <input
                value={fieldSearch}
                onChange={e => setFieldSearch(e.target.value)}
                placeholder="Search fields and folders"
                className="flex-1 text-xs outline-none bg-transparent text-foreground placeholder:text-muted-foreground"
              />
              <SlidersHorizontal className="w-3.5 h-3.5 text-muted-foreground" />
            </div>

            <CardSection title="Contact">
              {(!fieldSearch.trim() || "first name".includes(fieldSearch.toLowerCase())) && (
                <InlineField label="First name" required value={form.first_name} onChange={v => handleFieldChange("first_name", v)} onBlur={v => persistField("first_name", v)} />
              )}
              {(!fieldSearch.trim() || "last name".includes(fieldSearch.toLowerCase())) && (
                <InlineField label="Last name" value={form.last_name} onChange={v => handleFieldChange("last_name", v)} onBlur={v => persistField("last_name", v)} />
              )}
              {(!fieldSearch.trim() || "email".includes(fieldSearch.toLowerCase())) && (
                <InlineField label="Email (Primary)" value={form.email} onChange={v => handleFieldChange("email", v)} onBlur={v => persistField("email", v)} type="email" />
              )}
              {(!fieldSearch.trim() || "phone".includes(fieldSearch.toLowerCase())) && (
                <InlineField label="Phone" value={form.phone} onChange={v => handleFieldChange("phone", v)} onBlur={v => persistField("phone", v)} type="tel" />
              )}
              {(!fieldSearch.trim() || "date of birth".includes(fieldSearch.toLowerCase())) && (
                <InlineField label="Date of birth" value={form.date_of_birth} onChange={v => handleFieldChange("date_of_birth", v)} onBlur={v => persistField("date_of_birth", v)} type="date" />
              )}
              {(!fieldSearch.trim() || "contact source".includes(fieldSearch.toLowerCase()) || "source".includes(fieldSearch.toLowerCase())) && (
                <InlineSelectField
                  label="Contact source"
                  value={form.source?.toLowerCase()}
                  onChange={v => handleFieldChange("source", v)}
                  onBlur={v => persistField("source", v)}
                  options={SOURCE_OPTIONS}
                  placeholder="-- Select Source --"
                />
              )}
              {(!fieldSearch.trim() || "contact type".includes(fieldSearch.toLowerCase()) || "type".includes(fieldSearch.toLowerCase()) || "status".includes(fieldSearch.toLowerCase())) && (
                <InlineSelectField
                  label="Contact type"
                  value={(form.contact_type || form.status)?.toLowerCase()}
                  onChange={v => { handleFieldChange("contact_type", v); handleFieldChange("status", v); }}
                  onBlur={v => { persistField("contact_type", v); persistField("status", v); }}
                  options={TYPE_OPTIONS}
                  placeholder="-- Select Type --"
                />
              )}
              {(!fieldSearch.trim() || "contact owner".includes(fieldSearch.toLowerCase()) || "owner".includes(fieldSearch.toLowerCase())) && (
                <InlineSelectField
                  label="Contact Owner"
                  value={form.assigned_to || ""}
                  onChange={v => handleFieldChange("assigned_to", v)}
                  onBlur={v => persistField("assigned_to", v)}
                  options={allTeamMembers.map(u => ({ value: u.full_name || u.name || u.email, label: u.full_name || u.name || u.email }))}
                  placeholder="Unassigned"
                />
              )}
            </CardSection>

            {opportunities.length > 0 && (
              <CardSection title="Opportunities" count={opportunities.length} defaultOpen={false}>
                <div className="space-y-2">
                  {opportunities.map(opp => (
                    <div key={opp.id} className="flex items-center justify-between p-2 rounded-lg border border-border bg-card">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground truncate">{opp.name || opp.title || "Opportunity"}</p>
                        <p className="text-[10px] text-muted-foreground">{opp.stage || opp.pipeline_stage || "—"}</p>
                      </div>
                      {opp.value && (
                        <span className="text-xs font-bold text-emerald-600 flex-shrink-0">
                          ₹{Number(opp.value).toLocaleString()}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </CardSection>
            )}
          </>
        )}

        {/* ── Business Tab (GoHighLevel-style Business Management) ── */}
        {tab === "Business" && (
          <div className="space-y-3">
            {currentCompanyName ? (
              /* Case A: Business IS associated */
              <>
                {/* Business Banner Card */}
                <div className="p-3 rounded-xl border border-primary/20 bg-primary/5 dark:bg-primary/10 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary font-bold text-xs flex items-center justify-center flex-shrink-0">
                        {businessInitials || <Building2 className="w-4 h-4" />}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-bold text-foreground truncate">{currentCompanyName}</h4>
                        <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                          <CheckCircle2 className="w-2.5 h-2.5" /> Linked Business
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => { setShowBusinessDialog(true); setBusinessMode("existing"); }}
                        className="px-2 py-1 bg-card hover:bg-muted text-foreground text-[10px] font-bold border border-border rounded-lg transition-colors cursor-pointer"
                        title="Change Linked Business"
                      >
                        Change
                      </button>
                      <button
                        type="button"
                        onClick={unlinkBusiness}
                        className="p-1 hover:bg-destructive/10 text-muted-foreground hover:text-destructive rounded-lg transition-colors cursor-pointer"
                        title="Unlink Business"
                      >
                        <Unlink className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {form.website && (
                    <a
                      href={form.website.startsWith("http") ? form.website : `https://${form.website}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline font-medium truncate"
                    >
                      <Globe className="w-3 h-3" />
                      {form.website.replace(/^https?:\/\//, "")}
                      <ExternalLink className="w-2.5 h-2.5 ml-0.5 opacity-60" />
                    </a>
                  )}
                </div>

                {/* Editable Business Details Card */}
                <CardSection title="Business Information" defaultOpen={true}>
                  <InlineField
                    label="Business / Company Name"
                    value={form.company}
                    onChange={v => handleFieldChange("company", v)}
                    onBlur={v => persistField("company", v)}
                  />
                  <InlineField
                    label="Job Title / Designation"
                    value={form.job_title}
                    onChange={v => handleFieldChange("job_title", v)}
                    onBlur={v => persistField("job_title", v)}
                    placeholder="e.g. Managing Director, Operations"
                  />
                  <InlineField
                    label="Business Website"
                    value={form.website}
                    onChange={v => handleFieldChange("website", v)}
                    onBlur={v => persistField("website", v)}
                    placeholder="https://company.com"
                  />
                  <InlineField
                    label="Business Phone"
                    value={form.business_phone}
                    onChange={v => handleFieldChange("business_phone", v)}
                    onBlur={v => persistField("business_phone", v)}
                    placeholder="+1 (555) 000-0000"
                    type="tel"
                    rightElement={
                      form.business_phone ? (
                        <button
                          type="button"
                          onClick={() => requestDialer(form.business_phone, true)}
                          className="text-[10px] text-emerald-600 hover:underline flex items-center gap-0.5 cursor-pointer"
                        >
                          <Phone className="w-2.5 h-2.5" /> Call
                        </button>
                      ) : null
                    }
                  />
                  <InlineField
                    label="Business Email"
                    value={form.business_email}
                    onChange={v => handleFieldChange("business_email", v)}
                    onBlur={v => persistField("business_email", v)}
                    placeholder="contact@company.com"
                    type="email"
                  />
                  <InlineField
                    label="Industry / Category"
                    value={form.industry}
                    onChange={v => handleFieldChange("industry", v)}
                    onBlur={v => persistField("industry", v)}
                    placeholder="e.g. SaaS, Consulting, Logistics"
                  />
                  <InlineField
                    label="Street Address"
                    value={form.address}
                    onChange={v => handleFieldChange("address", v)}
                    onBlur={v => persistField("address", v)}
                    placeholder="123 Business Way"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <InlineField
                      label="City"
                      value={form.city}
                      onChange={v => handleFieldChange("city", v)}
                      onBlur={v => persistField("city", v)}
                    />
                    <InlineField
                      label="State / Province"
                      value={form.state}
                      onChange={v => handleFieldChange("state", v)}
                      onBlur={v => persistField("state", v)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <InlineField
                      label="Postal Code"
                      value={form.postal_code}
                      onChange={v => handleFieldChange("postal_code", v)}
                      onBlur={v => persistField("postal_code", v)}
                    />
                    <InlineField
                      label="Country"
                      value={form.country}
                      onChange={v => handleFieldChange("country", v)}
                      onBlur={v => persistField("country", v)}
                    />
                  </div>
                </CardSection>

                {/* Colleagues at this Business */}
                <CardSection
                  title="Team at this Business"
                  count={colleagues.length}
                  defaultOpen={true}
                >
                  {colleagues.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic py-1">
                      No other contacts currently linked to {currentCompanyName}.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {colleagues.map((c) => {
                        const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Colleague";
                        const cInitials = cName.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
                        return (
                          <div
                            key={c.id}
                            onClick={() => onSelectContact?.(c)}
                            className="flex items-center justify-between p-2 rounded-lg border border-border hover:border-primary/50 hover:bg-muted/50 transition-all cursor-pointer group"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="w-6 h-6 rounded-full bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-[10px] font-bold flex items-center justify-center flex-shrink-0">
                                {cInitials}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                                  {cName}
                                </p>
                                {c.job_title && (
                                  <p className="text-[10px] text-muted-foreground truncate">{c.job_title}</p>
                                )}
                              </div>
                            </div>
                            <span className="text-[10px] text-primary font-bold opacity-0 group-hover:opacity-100 transition-opacity">
                              Chat →
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardSection>
              </>
            ) : (
              /* Case B: NO Business Associated Empty State */
              <div className="rounded-xl border border-dashed border-border bg-card p-6 text-center space-y-3">
                <div className="w-10 h-10 rounded-xl bg-muted flex items-center justify-center mx-auto text-muted-foreground">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-foreground">No Business Associated</h4>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-xs mx-auto">
                    Link this contact to an existing company or create a new business profile.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { setShowBusinessDialog(true); setBusinessMode("existing"); }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-bold hover:bg-primary/90 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Business
                </button>
              </div>
            )}

            {/* Link / Add Business Drawer / Dialog */}
            {showBusinessDialog && (
              <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-md animate-in fade-in-50 duration-150">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <span className="text-xs font-bold text-foreground">
                    {currentCompanyName ? "Change Business" : "Add Business"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowBusinessDialog(false)}
                    className="p-0.5 hover:bg-muted rounded text-muted-foreground"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Switcher Mode: Link Existing vs Create New */}
                <div className="grid grid-cols-2 p-0.5 bg-muted rounded-lg text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setBusinessMode("existing")}
                    className={cn(
                      "py-1 rounded-md transition-colors",
                      businessMode === "existing" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Select Existing
                  </button>
                  <button
                    type="button"
                    onClick={() => setBusinessMode("new")}
                    className={cn(
                      "py-1 rounded-md transition-colors",
                      businessMode === "new" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Create New
                  </button>
                </div>

                {businessMode === "existing" ? (
                  /* Option 1: Select Existing Business */
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-3 h-3 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        autoFocus
                        value={businessSearchQuery}
                        onChange={e => setBusinessSearchQuery(e.target.value)}
                        placeholder="Search existing companies..."
                        className="w-full pl-7 pr-3 py-1.5 bg-background border border-input rounded-lg text-xs outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>

                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {filteredExistingCompanies.length === 0 ? (
                        <div className="text-center py-4 text-[11px] text-muted-foreground">
                          {existingCompanies.length === 0
                            ? "No companies found in this account yet."
                            : "No companies matching your search."}
                          <button
                            type="button"
                            onClick={() => {
                              setBusinessMode("new");
                              setNewBusinessForm(prev => ({ ...prev, name: businessSearchQuery }));
                            }}
                            className="block mx-auto mt-1.5 text-primary font-bold hover:underline"
                          >
                            + Create "{businessSearchQuery || "New Business"}"
                          </button>
                        </div>
                      ) : (
                        filteredExistingCompanies.map((b) => (
                          <div
                            key={b.name}
                            onClick={() => linkExistingBusiness(b)}
                            className="flex items-center justify-between p-2 rounded-lg border border-border/80 hover:border-primary/50 hover:bg-muted/60 transition-colors cursor-pointer group"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary">
                                {b.name}
                              </p>
                              <p className="text-[10px] text-muted-foreground">
                                {b.count} contact{b.count > 1 ? "s" : ""} {b.industry ? `• ${b.industry}` : ""}
                              </p>
                            </div>
                            <span className="text-[10px] text-primary font-bold">Link</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  /* Option 2: Create New Business Form */
                  <form onSubmit={createAndLinkNewBusiness} className="space-y-2.5">
                    <div>
                      <label className="text-[10px] font-bold text-foreground block mb-0.5">
                        Business Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        required
                        autoFocus
                        value={newBusinessForm.name}
                        onChange={e => setNewBusinessForm(prev => ({ ...prev, name: e.target.value }))}
                        placeholder="e.g. Apex Dynamics Ltd"
                        className="w-full px-2.5 py-1.5 bg-background border border-input rounded-lg text-xs outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">Contact Role</label>
                        <input
                          value={newBusinessForm.job_title}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, job_title: e.target.value }))}
                          placeholder="e.g. Founder / VP"
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus:ring-1 focus:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">Website</label>
                        <input
                          value={newBusinessForm.website}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, website: e.target.value }))}
                          placeholder="https://..."
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus:ring-1 focus:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">Business Phone</label>
                        <PhoneInput
                          value={newBusinessForm.phone}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, phone: e.target.value }))}
                          placeholder="555..."
                          size="sm"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">Industry</label>
                        <input
                          value={newBusinessForm.industry}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, industry: e.target.value }))}
                          placeholder="e.g. Tech, Retail"
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus:ring-1 focus:ring-primary"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setShowBusinessDialog(false)}
                        className="px-2.5 py-1 text-[11px] font-medium border border-border rounded-md hover:bg-muted text-foreground"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 bg-primary text-primary-foreground text-[11px] font-bold rounded-md hover:bg-primary/90"
                      >
                        Save & Link
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Notes Tab ── */}
        {tab === "Notes" && (
          <>
            <div className="space-y-2">
              <textarea
                value={newNote}
                onChange={e => setNewNote(e.target.value)}
                placeholder="Write a private team note..."
                rows={3}
                className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-amber-400 bg-amber-50/50 dark:bg-amber-950/20 text-foreground placeholder:text-muted-foreground resize-none"
              />
              <button
                type="button"
                onClick={addNote}
                disabled={!newNote.trim() || noteSaving}
                className="w-full py-2 rounded-xl bg-amber-500 text-white text-xs font-bold hover:bg-amber-600 disabled:opacity-40 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <StickyNote className="w-3.5 h-3.5" />
                {noteSaving ? "Saving..." : "Add Note"}
              </button>
            </div>

            {notes.length === 0 ? (
              <div className="text-center py-6">
                <StickyNote className="w-8 h-8 text-muted-foreground/30 mx-auto mb-2" />
                <p className="text-xs text-muted-foreground">No internal notes yet</p>
              </div>
            ) : (
              <div className="space-y-2">
                {notes.map(note => (
                  <div key={note.id} className="p-2.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 space-y-1.5">
                    <p className="text-xs text-foreground whitespace-pre-wrap">{note.description}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">
                        {note.owner_email?.split("@")[0] || "Team"} • {note.created_date ? new Date(note.created_date).toLocaleDateString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}
                      </span>
                      <button type="button" onClick={() => deleteNote(note.id)} className="p-0.5 text-muted-foreground hover:text-red-500">
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ── DND Tab ── */}
        {tab === "DND" && (
          <div className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
            <label className="flex items-center gap-2 text-xs font-bold text-foreground cursor-pointer">
              <input type="checkbox" checked={dnd.all} onChange={e => toggleDnd("all", e.target.checked)} className="rounded text-primary h-3.5 w-3.5" />
              <BellOff className="w-3.5 h-3.5 text-muted-foreground" />
              DND all channels
            </label>
            <div className="pl-6 space-y-2 pt-2 border-t border-border">
              {[
                { key: "email", label: "Emails", icon: Mail },
                { key: "sms", label: "Text messages (SMS)", icon: MessageSquare },
                { key: "calls", label: "Calls & voicemail", icon: Phone },
                { key: "whatsapp", label: "WhatsApp", icon: MessageSquare },
              ].map(({ key, label, icon: Icon }) => (
                <label key={key} className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                  <input type="checkbox" checked={dnd[key] || dnd.all} onChange={e => toggleDnd(key, e.target.checked)} className="rounded text-primary h-3 w-3" />
                  <Icon className="w-3 h-3 text-muted-foreground" />
                  {label}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="px-3 py-2.5 border-t border-border bg-card flex-shrink-0 space-y-2 relative z-20">
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { label: "Call", icon: Phone, onClick: onCall, color: "text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950" },
            { label: "Email", icon: Mail, onClick: onEmail, color: "text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-950" },
            { label: "SMS", icon: MessageSquare, onClick: onSms, color: "text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950" },
          ].map(({ label, icon: Icon, onClick, color }) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              className={cn("flex items-center justify-center gap-1 py-1.5 rounded-lg border border-border text-[11px] font-bold transition-colors cursor-pointer", color)}
            >
              <Icon className="w-3 h-3 pointer-events-none" /> {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={saveAll}
          disabled={saving}
          className="w-full py-2.5 bg-primary text-primary-foreground rounded-lg text-xs font-bold hover:bg-primary/90 disabled:opacity-60 flex items-center justify-center gap-1.5 cursor-pointer shadow-xs select-none relative z-10"
        >
          {saving ? (
            "Saving..."
          ) : (
            <span className="inline-flex items-center gap-1.5 pointer-events-none">
              <Check className="w-3.5 h-3.5 pointer-events-none" /> Save All Details
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
