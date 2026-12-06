import { useState, useEffect, useMemo, useId } from "react";
import {
  X, ChevronDown, Plus, Tag, Phone, Mail, MessageSquare,
  StickyNote, Trash2, Search, BellOff,
  ExternalLink, Check, Building2, Globe,
  Unlink, CheckCircle2, User, SlidersHorizontal,
  MessagesSquare, Facebook, Instagram, Star
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { createCompany, updateContact } from "@/lib/contactsWrite";
import { auth } from "@/lib/firebase";
import { addNote as pgAddNote, deleteNote as pgDeleteNote, listNotes as pgListNotes } from "@/lib/conversationsApi";
import { requestDialer } from "@/lib/dialerStore";
import PhoneInput from "@/components/ui/phone-input";
import { listAssignees } from "@/lib/crmApi";
import { assigneeUid, resolveAssignee } from "@/lib/assignees";
import { fetchDeals, formatMoney, isRestrictedUser } from "@/lib/pipelineOps";
import { useAuth } from "@/lib/AuthContext";
import ContactChannels from "@/components/conversations/ContactChannels";
import useContactSearch from "@/components/conversations/useContactSearch";
import { contactsOfCompany } from "@/components/conversations/companyContacts";
import { CHAT_DND_TOGGLES, hasContactChannels } from "@/lib/conversationChannels";
import { defaultCurrency, phoneExampleE164 } from "@/lib/localeDefaults";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { addTagsCaseInsensitive } from "@/utils/validation";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

const memberKey = (m) => (m ? m.id || m.uid || m.email : null);

// Saved values (English, lower-case); the labels are context.source.* / context.type.* in the person's language.
const SOURCE_OPTIONS = ["website", "referral", "social_media", "cold_outreach", "paid_ads", "event", "other"];
const TYPE_OPTIONS = ["lead", "prospect", "customer", "churned", "unqualified"];

/* ── helpers ─────────────────────────────────────── */

function CardSection({ title, children, defaultOpen = true, count, extra }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="panel overflow-hidden">
      <div className="flex w-full items-center justify-between gap-2 px-3.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
          className="flex h-10 flex-1 items-center justify-between text-left"
        >
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            {title}
            {typeof count === "number" && (
              <span className="font-normal text-ink-4 tabular-nums">{count}</span>
            )}
          </span>
          <ChevronDown aria-hidden="true" className={cn("mr-1 h-3.5 w-3.5 text-ink-4 transition-transform", !open && "-rotate-90")} />
        </button>
        {extra}
      </div>
      {open && <div className="space-y-3 border-t border-line px-3.5 pb-3.5 pt-3">{children}</div>}
    </section>
  );
}

function InlineField({ label, value, onChange, onBlur, type = "text", placeholder, disabled = false, rightElement, required = false }) {
  const fieldId = useId();
  return (
    <div>
      <div className="flex items-center justify-between">
        <label htmlFor={fieldId} className="mb-1 block text-[12px] font-medium text-ink-3">
          {label} {required && <span className="text-red-400" aria-hidden="true">*</span>}
        </label>
        {rightElement}
      </div>
      {type === "tel" ? (
        <PhoneInput
          id={fieldId}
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
          id={fieldId}
          type={type}
          disabled={disabled}
          value={value || ""}
          onChange={e => onChange(e.target.value)}
          onBlur={e => onBlur?.(e.target.value)}
          placeholder={placeholder || label}
          className="h-8 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-60"
        />
      )}
    </div>
  );
}

function InlineSelectField({ label, value, onChange, onBlur, options = [], placeholder, rightElement, required = false }) {
  const { t } = useTranslation("conversations");
  const fieldId = useId();
  return (
    <div>
      <div className="flex items-center justify-between">
        <label htmlFor={fieldId} className="mb-1 block text-[12px] font-medium text-ink-3">
          {label} {required && <span className="text-red-400" aria-hidden="true">*</span>}
        </label>
        {rightElement}
      </div>
      <select
        id={fieldId}
        value={value || ""}
        onChange={e => {
          onChange(e.target.value);
          onBlur?.(e.target.value);
        }}
        className="h-8 w-full cursor-pointer rounded-lg border border-line bg-surface-2 px-2 text-[13px] text-ink transition-colors hover:border-line-2 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <option value="" className="bg-card text-foreground">{placeholder || t("context.select_option")}</option>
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
  contactsComplete = true, // false: allContacts are only the loaded ones of many; look businesses up on the server
  onContactsFound, // (contacts) => contacts found on the server, to be added to allContacts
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
  chatChannels = [], // "live_chat" | "facebook" | "instagram" the contact can be answered on
  onReplyOn, // (composer channel "Chat" | "Facebook" | "Instagram") => switch the composer to it
}) {
  const { t } = useTranslation("conversations");
  const { user } = useAuth();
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
  const { tags: knownTags } = useAccountTags(showTagInput ? accountId || contact?.sub_account_id : null);
  const [showFollowersMenu, setShowFollowersMenu] = useState(false);
  const [fieldSearch, setFieldSearch] = useState("");
  const [notes, setNotes] = useState([]);
  const [newNote, setNewNote] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [opportunities, setOpportunities] = useState([]);
  const [saving, setSaving] = useState(false);
  const [internalTeamMembers, setInternalTeamMembers] = useState([]);

  // Self-heal team members if empty: the sub-account's team (crmListAssignees).
  useEffect(() => {
    if (teamMembers && teamMembers.length > 0) return;
    if (!accountId) return;
    let cancelled = false;
    listAssignees(accountId)
      .then(list => { if (!cancelled && list?.length > 0) setInternalTeamMembers(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [teamMembers?.length, accountId]);

  const allTeamMembers = useMemo(() => {
    const list = [...(teamMembers || []), ...(internalTeamMembers || [])];
    const u = currentUser || auth.currentUser;
    if (u && !list.some(x => x.id === u.uid || x.email === u.email)) {
      list.push({
        id: u.uid || "me",
        email: u.email || "",
        name: u.displayName || u.email?.split("@")[0] || t("context.myself"),
        full_name: u.displayName || u.email?.split("@")[0] || t("context.myself"),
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
  }, [teamMembers, internalTeamMembers, currentUser, t]);

  // Owner choices keyed by uid; an unresolvable legacy owner stays selectable so it is not lost.
  const ownerOptions = useMemo(() => {
    const opts = allTeamMembers.map(u => ({ value: memberKey(u), label: u.full_name || u.name || u.email }));
    if (form.assigned_to && !resolveAssignee(form.assigned_to, allTeamMembers)) {
      opts.push({ value: form.assigned_to, label: form.assigned_to });
    }
    return opts;
  }, [allTeamMembers, form.assigned_to]);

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
  const [dnd, setDnd] = useState({ all: false, email: false, sms: false, calls: false, whatsapp: false, live_chat: false, facebook: false, instagram: false });

  // Sync form when contact changes
  useEffect(() => {
    if (!contact) return;
    setForm({
      first_name: contact.first_name || "",
      last_name: contact.last_name || "",
      email: contact.email || "",
      phone: contact.phone || "",
      additional_emails: Array.isArray(contact.additional_emails)
        ? contact.additional_emails
        : (contact.secondary_email ? [contact.secondary_email] : []),
      additional_phones: Array.isArray(contact.additional_phones)
        ? contact.additional_phones
        : (contact.secondary_phone ? [contact.secondary_phone] : []),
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
    // dnd_settings is what sending, workflows and bulk messaging enforce; `dnd` is a legacy copy this panel used to write.
    setDnd({ all: false, email: false, sms: false, calls: false, whatsapp: false, live_chat: false, facebook: false, instagram: false, ...(contact.dnd || {}), ...(contact.dnd_settings || {}) });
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
        setNotes(await pgListNotes(accountId, contact.id));
      } catch (err) {
        console.warn("Failed to load notes:", err);
      }
    };

    // Load opportunities
    // The contact's opportunities: Deal docs (restricted staff only see their own) plus not-yet-migrated legacy
    // Opportunity docs, which only unrestricted users may read.
    const loadOpportunities = async () => {
      try {
        const restricted = isRestrictedUser(user, accountId);
        // legacy Opportunity docs are deals on the VPS (importer step opportunities)
        setOpportunities(await fetchDeals({ accountId, uid: user?.uid, restricted, conds: [["contact_id", contact.id]] }));
      } catch {
        setOpportunities([]);
      }
    };

    loadNotes();
    loadOpportunities();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the person or contact changes
  }, [contact?.id, accountId, user?.uid]);

  /* ── Derived Business & Colleagues Data ────── */

  const currentCompanyName = (form.company || form.business_name || "").trim();

  // A large sub-account: the businesses and colleagues to offer come from the server.
  const { results: companyHits } = useContactSearch(accountId, businessSearchQuery, { enabled: !contactsComplete && showBusinessDialog, max: 50 });
  useEffect(() => { if (companyHits.length) onContactsFound?.(companyHits); }, [companyHits, onContactsFound]);
  useEffect(() => {
    if (contactsComplete || tab !== "Business" || !currentCompanyName) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      contactsOfCompany(accountId, currentCompanyName)
        .then((list) => { if (alive) onContactsFound?.(list); })
        .catch((err) => console.warn("Team at this business:", err?.code || err?.message));
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [accountId, contactsComplete, currentCompanyName, tab, onContactsFound]);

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
      if (key === "additional_emails" && Array.isArray(value)) updates.secondary_email = value[0] || "";
      if (key === "additional_phones" && Array.isArray(value)) updates.secondary_phone = value[0] || "";

      await updateContact(accountId, contact.id, updates);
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

  const handleSetDefaultEmail = async (index) => {
    const targetEmail = form.additional_emails?.[index];
    if (!targetEmail) return;
    const currentPrimary = form.email || "";
    const nextAdditionals = [...(form.additional_emails || [])];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    setForm(p => ({ ...p, email: targetEmail, additional_emails: nextAdditionals }));
    await persistField("email", targetEmail);
    await persistField("additional_emails", nextAdditionals);
    toast.success(t("context.toasts.default_email_updated"));
  };

  const handleSetDefaultPhone = async (index) => {
    const targetPhone = form.additional_phones?.[index];
    if (!targetPhone) return;
    const currentPrimary = form.phone || "";
    const nextAdditionals = [...(form.additional_phones || [])];
    if (currentPrimary) {
      nextAdditionals[index] = currentPrimary;
    } else {
      nextAdditionals.splice(index, 1);
    }
    setForm(p => ({ ...p, phone: targetPhone, additional_phones: nextAdditionals }));
    await persistField("phone", targetPhone);
    await persistField("additional_phones", nextAdditionals);
    toast.success(t("context.toasts.default_phone_updated"));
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
      await updateContact(accountId, contact.id, updates);
      onContactUpdated?.({ ...contact, ...updates });
      setShowBusinessDialog(false);
      setBusinessSearchQuery("");
      toast.success(t("context.toasts.linked_business", { name: biz.name }));
    } catch (err) {
      toast.error(t("context.toasts.link_business_failed"));
    }
  };

  /* ── Create New Business & Link ────────────── */

  const createAndLinkNewBusiness = async (e) => {
    e?.preventDefault();
    if (!contact?.id) return;
    const bName = newBusinessForm.name.trim();
    if (!bName) {
      toast.error(t("context.toasts.business_name_required"));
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
      await updateContact(accountId, contact.id, updates);

      // Also persist to Company collection
      try {
        await createCompany(accountId, {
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
      toast.success(t("context.toasts.business_created_linked", { name: bName }));
    } catch (err) {
      toast.error(t("context.toasts.create_business_failed"));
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
      await updateContact(accountId, contact.id, updates);
      onContactUpdated?.({ ...contact, ...updates });
      toast.success(t("context.toasts.business_unlinked"));
    } catch (err) {
      toast.error(t("context.toasts.unlink_business_failed"));
    }
  };

  /* ── Tags ────────────── */

  // Enter / comma / a picked suggestion (TagSuggestInput hands over the sub-account's spelling). "Lead" on the
  // contact already: typing "lead " adds nothing (it used to add a second, lower-case copy).
  const addTag = async (text) => {
    const nextTags = addTagsCaseInsensitive(text, tags);
    setTagInput("");
    if (nextTags.length === tags.length) return;
    setTags(nextTags);
    try {
      await updateContact(accountId, contact.id, { tags: nextTags, updated_at: new Date().toISOString() });
      onContactUpdated?.({ ...contact, tags: nextTags });
    } catch (err) {
      toast.error(t("context.toasts.add_tag_failed"));
    }
  };

  const removeTag = async (tag) => {
    const nextTags = tags.filter((x) => x !== tag);
    setTags(nextTags);
    try {
      await updateContact(accountId, contact.id, { tags: nextTags, updated_at: new Date().toISOString() });
      onContactUpdated?.({ ...contact, tags: nextTags });
    } catch (err) {
      toast.error(t("context.toasts.remove_tag_failed"));
    }
  };

  /* ── DND ────────────── */

  const toggleDnd = async (channel, checked) => {
    const next = channel === "all"
      ? { all: checked, email: checked, sms: checked, calls: checked, whatsapp: checked, live_chat: checked, facebook: checked, instagram: checked }
      : { ...dnd, [channel]: checked, ...(checked ? {} : { all: false }) };
    setDnd(next);
    try {
      await updateContact(accountId, contact.id, { dnd_settings: next, dnd: next, updated_at: new Date().toISOString() });
      onContactUpdated?.({ ...contact, dnd_settings: next, dnd: next });
    } catch (err) {
      toast.error(t("context.toasts.dnd_failed"));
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
        title: "Internal Note", // i18n-ignore (record data)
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
      const saved = await pgAddNote(accountId, contact.id, noteDoc.description);
      setNotes(prev => [saved, ...prev]);
      setNewNote("");
      toast.success(t("context.toasts.note_added"));
    } catch (err) {
      toast.error(t("context.toasts.add_note_failed"));
    } finally {
      setNoteSaving(false);
    }
  };

  const deleteNote = async (noteId) => {
    try {
      await pgDeleteNote(accountId, noteId);
      setNotes(prev => prev.filter(n => n.id !== noteId));
      toast.success(t("context.toasts.note_deleted"));
    } catch (err) {
      toast.error(t("context.toasts.delete_note_failed"));
    }
  };

  /* ── Save all ────────────── */

  const saveAll = async () => {
    if (!contact?.id) return;
    setSaving(true);
    try {
      const cleaned = {
        ...form,
        additional_emails: Array.isArray(form.additional_emails) ? form.additional_emails.map(e => (typeof e === "string" ? e.trim() : "")).filter(Boolean) : [],
        additional_phones: Array.isArray(form.additional_phones) ? form.additional_phones.map(p => (typeof p === "string" ? p.trim() : "")).filter(Boolean) : [],
        secondary_email: form.additional_emails?.[0] || "",
        secondary_phone: form.additional_phones?.[0] || "",
        tags,
        dnd,
        dnd_settings: dnd,
        updated_at: new Date().toISOString(),
      };
      await updateContact(accountId, contact.id, cleaned);
      onContactUpdated?.({ ...contact, ...cleaned });
      toast.success(t("context.toasts.saved"));
    } catch (err) {
      toast.error(t("context.toasts.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  if (!visible || !contact) return null;

  const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.phone || t("context.contact");
  // The field search matches the label on screen and its English name.
  const q = fieldSearch.trim().toLowerCase();
  const showField = (label, ...english) => !q || [String(label).toLowerCase(), ...english].some((x) => x.includes(q));
  const initials = name.split(/\s+/).map(n => n[0]).join("").slice(0, 2).toUpperCase() || "?";
  const businessInitials = currentCompanyName ? currentCompanyName.slice(0, 2).toUpperCase() : "";

  return (
    <aside aria-label={t("context.aria_contact_details")} className="h-full w-full border-l border-line bg-canvas flex flex-col overflow-hidden select-none">
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-line px-4 flex-shrink-0">
        <h2 className="text-[13px] font-semibold text-ink">{t("context.details")}</h2>
        <div className="flex items-center gap-0.5 text-ink-3">
          {onOpenContact && (
            <button aria-label={t("context.open_contact_page")}
              type="button"
              onClick={onOpenContact}
              className="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-surface-3 hover:text-ink"
              title={t("context.open_contact_page")}
            >
              <ExternalLink aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}
          {onDelete && (
            <button aria-label={t("context.delete_conversation")}
              type="button"
              onClick={onDelete}
              className="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-red-500/10 hover:text-red-300"
              title={t("context.delete_conversation")}
            >
              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}
          <button aria-label={t("context.close_panel")}
            type="button"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-surface-3 hover:text-ink"
            title={t("context.close_panel")}
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Identity Card */}
      <div className="px-4 pt-4 pb-4 border-b border-line flex-shrink-0 space-y-4">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-4 text-[13px] font-semibold text-ink-2">
            {initials}
          </div>
          <div className="min-w-0 flex-1">
            {/* Full name, then the company (owner's request: no phone / e-mail under the name; they are in the fields below). */}
            <p className="truncate text-[14px] font-semibold text-ink">{name}</p>
            {(currentCompanyName || contact.job_title) && (
              <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[12px] text-ink-2">
                <Building2 aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
                <span className="truncate">{[currentCompanyName, contact.job_title].filter(Boolean).join(" · ")}</span>
              </p>
            )}
          </div>
        </div>

        {/* Owner & Followers Grid - Matching Contacts Page */}
        <div className="grid grid-cols-2 gap-2.5 pt-0.5">
          <div>
            <label htmlFor="ctx-owner" className="mb-1 block text-[12px] font-medium text-ink-3">{t("context.owner")}</label>
            <div className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2 transition-colors hover:border-line-2 focus-within:border-primary/60">
              <User aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
              {/* Owner is stored as the member's uid; legacy email / name values resolve to the member. */}
              <select
                id="ctx-owner"
                value={assigneeUid(form.assigned_to, allTeamMembers)}
                onChange={e => {
                  handleFieldChange("assigned_to", e.target.value);
                  persistField("assigned_to", e.target.value);
                }}
                className="w-full cursor-pointer truncate border-0 bg-transparent text-[13px] text-ink focus-visible:outline-none"
              >
                <option value="">{t("context.unassigned")}</option>
                {ownerOptions.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="relative">
            <p className="mb-1 text-[12px] font-medium text-ink-3">{t("context.followers")}</p>
            <button
              type="button"
              aria-haspopup="true"
              aria-expanded={showFollowersMenu}
              onClick={() => setShowFollowersMenu(o => !o)}
              className="flex h-8 w-full items-center justify-between rounded-lg border border-line bg-surface-2 px-2 text-[13px] text-ink transition-colors hover:border-line-2"
            >
              <span className="flex items-center gap-1.5 truncate">
                <User aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
                <span className="truncate">{form.followers?.length ? t("context.followers_assigned", { count: form.followers.length }) : t("context.none")}</span>
              </span>
              <ChevronDown aria-hidden="true" className="w-3 h-3 text-muted-foreground flex-shrink-0" />
            </button>
            {showFollowersMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowFollowersMenu(false)} />
                <div className="absolute top-full right-0 mt-1 z-50 w-52 rounded-xl border border-line-2 bg-surface-2 p-1.5 shadow-xl max-h-56 overflow-y-auto">
                  <p className="eyebrow px-1.5 pb-1 pt-0.5">{t("context.followers")}</p>
                  {allTeamMembers.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground p-1">{t("context.no_team_members")}</p>
                  ) : (
                    allTeamMembers.map(u => {
                      const uName = u.full_name || u.name || u.email;
                      const uId = memberKey(u);
                      // Followers are stored as uids; legacy name / email entries still count.
                      const isFollowerEntry = (x) => x === uId || memberKey(resolveAssignee(x, allTeamMembers)) === uId;
                      const isChecked = (form.followers || []).some(isFollowerEntry);
                      return (
                        <label key={uId} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={e => {
                              const rest = (form.followers || []).filter(x => !isFollowerEntry(x));
                              const next = e.target.checked ? [...rest, uId] : rest;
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
            <p className="text-[12px] font-medium text-ink-3">{t("context.tags")} <span className="text-ink-4 tabular-nums">{tags.length}</span></p>
            <button aria-label={t("context.add_tag")}
              type="button"
              onClick={() => setShowTagInput(s => !s)}
              className="ml-auto grid h-6 w-6 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {tags.map((tag) => (
              <span key={tag} className="flex items-center gap-1 rounded-md border border-line bg-surface-2 py-0.5 pl-1.5 pr-1 text-[12px] text-ink-2">
                <Tag aria-hidden="true" className="h-3 w-3 text-ink-4" />{tag}
                <button aria-label={t("context.remove_tag", { tag })} type="button" onClick={() => removeTag(tag)} className="grid h-4 w-4 place-items-center rounded text-ink-4 hover:text-red-300">
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              </span>
            ))}
            {tags.length === 0 && !showTagInput && (
              <span className="text-[12px] text-ink-4">{t("context.no_tags")}</span>
            )}
          </div>
          {showTagInput && (
            <TagSuggestInput
              autoFocus
              className="mt-2"
              value={tagInput}
              onChange={setTagInput}
              onCommit={addTag}
              suggestions={knownTags}
              exclude={tags}
              aria-label={t("context.new_tag")}
              placeholder={t("context.new_tag_placeholder")}
              inputClassName="h-8 w-full rounded-lg border border-line-2 bg-surface-2 px-2.5 text-[13px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
          )}
        </div>
      </div>

      {/* Tabs */}
      <div role="tablist" className="flex gap-1 border-b border-line px-2 flex-shrink-0">
        {[
          { key: "Contact", label: t("context.tabs.contact") },
          { key: "Business", label: t("context.tabs.business") },
          { key: "Notes", label: t("context.tabs.notes") },
          { key: "DND", label: "DND" },
        ].map(({ key, label }) => {
          const isActive = tab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setTab(key)}
              className={cn(
                "relative -mb-px inline-flex h-9 items-center gap-1 px-2 text-[13px] font-medium transition-colors",
                "after:absolute after:inset-x-1.5 after:bottom-0 after:h-[2px] after:rounded-full",
                isActive
                  ? "text-ink after:bg-primary"
                  : "text-ink-3 hover:text-ink-2 after:bg-transparent"
              )}
            >
              {label}
              {key === "Business" && currentCompanyName && (
                <span aria-label={t("context.has_business")} className="h-1.5 w-1.5 rounded-full bg-blue-400" />
              )}
              {key === "Notes" && notes.length > 0 && (
                <span className="text-[11px] text-ink-4 tabular-nums">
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
            <div className="flex h-8 items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-2.5 focus-within:border-primary/60">
              <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
              <input
                value={fieldSearch}
                onChange={e => setFieldSearch(e.target.value)}
                aria-label={t("context.search_fields")}
                placeholder={t("context.search_fields")}
                className="flex-1 text-xs outline-none bg-transparent text-foreground placeholder:text-muted-foreground"
              />
              <SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground" />
            </div>

            <CardSection title={t("context.sections.contact")}>
              {showField(t("context.fields.first_name"), "first name") && (
                <InlineField label={t("context.fields.first_name")} required value={form.first_name} onChange={v => handleFieldChange("first_name", v)} onBlur={v => persistField("first_name", v)} />
              )}
              {showField(t("context.fields.last_name"), "last name") && (
                <InlineField label={t("context.fields.last_name")} value={form.last_name} onChange={v => handleFieldChange("last_name", v)} onBlur={v => persistField("last_name", v)} />
              )}
              {showField(t("context.fields.email_primary"), "email") && (
                <div>
                  <InlineField
                    label={t("context.fields.email_primary")}
                    value={form.email}
                    onChange={v => handleFieldChange("email", v)}
                    onBlur={v => persistField("email", v)}
                    type="email"
                    rightElement={
                      <div className="flex items-center gap-1.5">
                        {(form.additional_emails || []).length > 0 && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                            <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("context.default")}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const next = [...(form.additional_emails || []), ""];
                            handleFieldChange("additional_emails", next);
                          }}
                          title={t("context.add_email")}
                          aria-label={t("context.add_email")}
                          className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                        >
                          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    }
                  />
                  {(form.additional_emails || []).map((item, idx) => (
                    <div key={idx} className="mt-2 flex items-center gap-1.5">
                      <input
                        type="email"
                        value={item || ""}
                        onChange={e => {
                          const next = [...(form.additional_emails || [])];
                          next[idx] = e.target.value;
                          handleFieldChange("additional_emails", next);
                        }}
                        onBlur={e => {
                          const next = [...(form.additional_emails || [])];
                          next[idx] = e.target.value;
                          persistField("additional_emails", next);
                        }}
                        placeholder={t("context.additional_email")}
                        className="h-8 w-full flex-1 rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                      />
                      <button
                        type="button"
                        onClick={() => handleSetDefaultEmail(idx)}
                        title={t("context.make_default_email")}
                        aria-label={t("context.make_default_email")}
                        className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                      >
                        <Star aria-hidden="true" className="h-3 w-3" />
                        <span>{t("context.default")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (form.additional_emails || []).filter((_, i) => i !== idx);
                          handleFieldChange("additional_emails", next);
                          persistField("additional_emails", next);
                        }}
                        title={t("context.remove_email")}
                        aria-label={t("context.remove_email")}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 hover:bg-surface-3 hover:text-red-400 transition-colors"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {showField(t("context.fields.phone"), "phone") && (
                <div>
                  <InlineField
                    label={t("context.fields.phone")}
                    value={form.phone}
                    onChange={v => handleFieldChange("phone", v)}
                    onBlur={v => persistField("phone", v)}
                    type="tel"
                    rightElement={
                      <div className="flex items-center gap-1.5">
                        {(form.additional_phones || []).length > 0 && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300">
                            <Star aria-hidden="true" className="h-2.5 w-2.5 fill-amber-400 text-amber-400" /> {t("context.default")}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const next = [...(form.additional_phones || []), ""];
                            handleFieldChange("additional_phones", next);
                          }}
                          title={t("context.add_phone")}
                          aria-label={t("context.add_phone")}
                          className="grid h-5 w-5 place-items-center rounded text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
                        >
                          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    }
                  />
                  {(form.additional_phones || []).map((item, idx) => (
                    <div key={idx} className="mt-2 flex items-center gap-1.5">
                      <div className="flex-1">
                        <PhoneInput
                          value={item || ""}
                          onChange={e => {
                            const val = e?.target ? e.target.value : e;
                            const next = [...(form.additional_phones || [])];
                            next[idx] = val;
                            handleFieldChange("additional_phones", next);
                            persistField("additional_phones", next);
                          }}
                          placeholder={t("context.additional_phone")}
                          size="sm"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSetDefaultPhone(idx)}
                        title={t("context.make_default_phone")}
                        aria-label={t("context.make_default_phone")}
                        className="inline-flex items-center gap-1 rounded-lg border border-line-2 bg-surface-2 px-2 py-1.5 text-[11px] font-medium text-ink-3 transition-colors hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-300 shrink-0"
                      >
                        <Star aria-hidden="true" className="h-3 w-3" />
                        <span>{t("context.default")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (form.additional_phones || []).filter((_, i) => i !== idx);
                          handleFieldChange("additional_phones", next);
                          persistField("additional_phones", next);
                        }}
                        title={t("context.remove_phone")}
                        aria-label={t("context.remove_phone")}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-4 hover:bg-surface-3 hover:text-red-400 transition-colors"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {showField(t("context.fields.date_of_birth"), "date of birth") && (
                <InlineField label={t("context.fields.date_of_birth")} value={form.date_of_birth} onChange={v => handleFieldChange("date_of_birth", v)} onBlur={v => persistField("date_of_birth", v)} type="date" />
              )}
              {showField(t("context.fields.source"), "contact source", "source") && (
                <InlineSelectField
                  label={t("context.fields.source")}
                  value={form.source?.toLowerCase()}
                  onChange={v => handleFieldChange("source", v)}
                  onBlur={v => persistField("source", v)}
                  options={SOURCE_OPTIONS.map((value) => ({ value, label: t(`context.source.${value}`) }))}
                  placeholder={t("context.select_source")}
                />
              )}
              {showField(t("context.fields.type"), "contact type", "type", "status") && (
                <InlineSelectField
                  label={t("context.fields.type")}
                  value={(form.contact_type || form.status)?.toLowerCase()}
                  onChange={v => { handleFieldChange("contact_type", v); handleFieldChange("status", v); }}
                  onBlur={v => { persistField("contact_type", v); persistField("status", v); }}
                  options={TYPE_OPTIONS.map((value) => ({ value, label: t(`context.type.${value}`) }))}
                  placeholder={t("context.select_type")}
                />
              )}
              {showField(t("context.fields.owner"), "contact owner", "owner") && (
                <InlineSelectField
                  label={t("context.fields.owner")}
                  value={assigneeUid(form.assigned_to, allTeamMembers)}
                  onChange={v => handleFieldChange("assigned_to", v)}
                  onBlur={v => persistField("assigned_to", v)}
                  options={ownerOptions}
                  placeholder={t("context.unassigned")}
                />
              )}
            </CardSection>

            {hasContactChannels(contact, chatChannels) && (
              <CardSection title={t("context.sections.channels")}>
                <ContactChannels contact={contact} chatChannels={chatChannels} onReplyOn={onReplyOn} />
              </CardSection>
            )}

            {opportunities.length > 0 && (
              <CardSection title={t("context.sections.opportunities")} count={opportunities.length} defaultOpen={false}>
                <div className="space-y-2">
                  {opportunities.map(opp => (
                    <div key={opp.id} className="flex items-center justify-between p-2 rounded-lg border border-border bg-card">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground truncate">{opp.name || opp.title || t("context.opportunity")}</p>
                        <p className="text-[10px] text-muted-foreground">{opp.stage || opp.stage_name || opp.pipeline_stage || "—"}</p>
                      </div>
                      {/* The deal's own currency (was a hard-coded ₹); a 0 value no longer prints a stray "0". */}
                      {Number(opp.value ?? opp.monetary_value) > 0 && (
                        <span className="text-xs font-semibold text-emerald-400 flex-shrink-0">
                          {formatMoney(Number(opp.value ?? opp.monetary_value), opp.currency || defaultCurrency())}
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
                      <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary font-semibold text-xs flex items-center justify-center flex-shrink-0">
                        {businessInitials || <Building2 aria-hidden="true" className="w-4 h-4" />}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-semibold text-foreground truncate">{currentCompanyName}</h4>
                        <span className="text-[10px] text-emerald-400 dark:text-emerald-400 font-semibold flex items-center gap-1">
                          <CheckCircle2 aria-hidden="true" className="w-2.5 h-2.5" /> {t("context.business.linked")}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => { setShowBusinessDialog(true); setBusinessMode("existing"); }}
                        className="px-2 py-1 bg-card hover:bg-muted text-foreground text-[10px] font-semibold border border-border rounded-lg transition-colors cursor-pointer"
                        title={t("context.business.change_linked")}
                      >
                        {t("context.business.change")}
                      </button>
                      <button aria-label={t("context.business.unlink")}
                        type="button"
                        onClick={unlinkBusiness}
                        className="p-1 hover:bg-destructive/10 text-muted-foreground hover:text-destructive rounded-lg transition-colors cursor-pointer"
                        title={t("context.business.unlink")}
                      >
                        <Unlink aria-hidden="true" className="w-3 h-3" />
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
                      <Globe aria-hidden="true" className="w-3 h-3" />
                      {form.website.replace(/^https?:\/\//, "")}
                      <ExternalLink aria-hidden="true" className="w-2.5 h-2.5 ml-0.5 opacity-60" />
                    </a>
                  )}
                </div>

                {/* Editable Business Details Card */}
                <CardSection title={t("context.business.information")} defaultOpen={true}>
                  <InlineField
                    label={t("context.business.fields.company")}
                    value={form.company}
                    onChange={v => handleFieldChange("company", v)}
                    onBlur={v => persistField("company", v)}
                  />
                  <InlineField
                    label={t("context.business.fields.job_title")}
                    value={form.job_title}
                    onChange={v => handleFieldChange("job_title", v)}
                    onBlur={v => persistField("job_title", v)}
                    placeholder={t("context.business.job_title_placeholder")}
                  />
                  <InlineField
                    label={t("context.business.fields.website")}
                    value={form.website}
                    onChange={v => handleFieldChange("website", v)}
                    onBlur={v => persistField("website", v)}
                    placeholder="https://company.com"
                  />
                  <InlineField
                    label={t("context.business.fields.phone")}
                    value={form.business_phone}
                    onChange={v => handleFieldChange("business_phone", v)}
                    onBlur={v => persistField("business_phone", v)}
                    placeholder={phoneExampleE164()}
                    type="tel"
                    rightElement={
                      form.business_phone ? (
                        <button
                          type="button"
                          onClick={() => requestDialer(form.business_phone, true)}
                          className="text-[10px] text-emerald-400 hover:underline flex items-center gap-0.5 cursor-pointer"
                        >
                          <Phone className="w-2.5 h-2.5" /> {t("context.call")}
                        </button>
                      ) : null
                    }
                  />
                  <InlineField
                    label={t("context.business.fields.email")}
                    value={form.business_email}
                    onChange={v => handleFieldChange("business_email", v)}
                    onBlur={v => persistField("business_email", v)}
                    placeholder="contact@company.com"
                    type="email"
                  />
                  <InlineField
                    label={t("context.business.fields.industry")}
                    value={form.industry}
                    onChange={v => handleFieldChange("industry", v)}
                    onBlur={v => persistField("industry", v)}
                    placeholder={t("context.business.industry_placeholder")}
                  />
                  <InlineField
                    label={t("context.business.fields.address")}
                    value={form.address}
                    onChange={v => handleFieldChange("address", v)}
                    onBlur={v => persistField("address", v)}
                    placeholder={t("context.business.address_placeholder")}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <InlineField
                      label={t("context.business.fields.city")}
                      value={form.city}
                      onChange={v => handleFieldChange("city", v)}
                      onBlur={v => persistField("city", v)}
                    />
                    <InlineField
                      label={t("context.business.fields.state")}
                      value={form.state}
                      onChange={v => handleFieldChange("state", v)}
                      onBlur={v => persistField("state", v)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <InlineField
                      label={t("context.business.fields.postal_code")}
                      value={form.postal_code}
                      onChange={v => handleFieldChange("postal_code", v)}
                      onBlur={v => persistField("postal_code", v)}
                    />
                    <InlineField
                      label={t("context.business.fields.country")}
                      value={form.country}
                      onChange={v => handleFieldChange("country", v)}
                      onBlur={v => persistField("country", v)}
                    />
                  </div>
                </CardSection>

                {/* Colleagues at this Business */}
                <CardSection
                  title={t("context.business.team")}
                  count={colleagues.length}
                  defaultOpen={true}
                >
                  {colleagues.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic py-1">
                      {t("context.business.no_colleagues", { name: currentCompanyName })}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {colleagues.map((c) => {
                        const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("context.business.colleague");
                        const cInitials = cName.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
                        return (
                          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                            key={c.id}
                            onClick={() => onSelectContact?.(c)}
                            className="flex items-center justify-between p-2 rounded-lg border border-border hover:border-primary/50 hover:bg-muted/50 transition cursor-pointer group"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="w-6 h-6 rounded-full bg-blue-500/15 dark:bg-blue-950 text-blue-300 dark:text-blue-300 text-[10px] font-semibold flex items-center justify-center flex-shrink-0">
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
                            <span className="text-[10px] text-primary font-semibold opacity-0 group-hover:opacity-100 transition-opacity">
                              {t("context.business.chat")}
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
                  <Building2 aria-hidden="true" className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-foreground">{t("context.business.none_title")}</h4>
                  <p className="text-[11px] text-muted-foreground mt-1 max-w-xs mx-auto">
                    {t("context.business.none_body")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { setShowBusinessDialog(true); setBusinessMode("existing"); }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-semibold hover:bg-primary/90 transition-colors cursor-pointer"
                >
                  <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                  {t("context.business.add")}
                </button>
              </div>
            )}

            {/* Link / Add Business Drawer / Dialog */}
            {showBusinessDialog && (
              <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-md animate-in fade-in-50 duration-150">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <span className="text-xs font-semibold text-foreground">
                    {currentCompanyName ? t("context.business.change_business") : t("context.business.add")}
                  </span>
                  <button aria-label={t("common:actions.close")}
                    type="button"
                    onClick={() => setShowBusinessDialog(false)}
                    className="p-0.5 hover:bg-muted rounded text-muted-foreground"
                  >
                    <X aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Switcher Mode: Link Existing vs Create New */}
                <div className="grid grid-cols-2 p-0.5 bg-muted rounded-lg text-[10px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setBusinessMode("existing")}
                    className={cn(
                      "py-1 rounded-md transition-colors",
                      businessMode === "existing" ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {t("context.business.select_existing")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBusinessMode("new")}
                    className={cn(
                      "py-1 rounded-md transition-colors",
                      businessMode === "new" ? "bg-card text-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {t("context.business.create_new")}
                  </button>
                </div>

                {businessMode === "existing" ? (
                  /* Option 1: Select Existing Business */
                  <div className="space-y-2">
                    <div className="relative">
                      <Search aria-hidden="true" className="w-3 h-3 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        autoFocus
                        value={businessSearchQuery}
                        onChange={e => setBusinessSearchQuery(e.target.value)}
                        placeholder={t("context.business.search_companies")}
                        className="w-full pl-7 pr-3 py-1.5 bg-background border border-input rounded-lg text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                      />
                    </div>

                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {filteredExistingCompanies.length === 0 ? (
                        <div className="text-center py-4 text-[11px] text-muted-foreground">
                          {existingCompanies.length === 0
                            ? (contactsComplete ? t("context.business.no_companies") : t("context.business.type_to_find"))
                            : t("context.business.no_companies_match")}
                          <button
                            type="button"
                            onClick={() => {
                              setBusinessMode("new");
                              setNewBusinessForm(prev => ({ ...prev, name: businessSearchQuery }));
                            }}
                            className="block mx-auto mt-1.5 text-primary font-semibold hover:underline"
                          >
                            {t("context.business.create_named", { name: businessSearchQuery || t("context.business.new_business") })}
                          </button>
                        </div>
                      ) : (
                        filteredExistingCompanies.map((b) => (
                          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                            key={b.name}
                            onClick={() => linkExistingBusiness(b)}
                            className="flex items-center justify-between p-2 rounded-lg border border-border/80 hover:border-primary/50 hover:bg-muted/60 transition-colors cursor-pointer group"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary">
                                {b.name}
                              </p>
                              <p className="text-[10px] text-muted-foreground">
                                {t("context.business.contact_count", { count: b.count })} {b.industry ? `• ${b.industry}` : ""}
                              </p>
                            </div>
                            <span className="text-[10px] text-primary font-semibold">{t("context.business.link")}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  /* Option 2: Create New Business Form */
                  <form onSubmit={createAndLinkNewBusiness} className="space-y-2.5">
                    <div>
                      <label className="text-[10px] font-semibold text-foreground block mb-0.5">
                        {t("context.business.fields.name")} <span className="text-red-500">*</span>
                      </label>
                      <input
                        required
                        autoFocus
                        value={newBusinessForm.name}
                        onChange={e => setNewBusinessForm(prev => ({ ...prev, name: e.target.value }))}
                        placeholder={t("context.business.name_placeholder")}
                        className="w-full px-2.5 py-1.5 bg-background border border-input rounded-lg text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.contact_role")}</label>
                        <input
                          value={newBusinessForm.job_title}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, job_title: e.target.value }))}
                          placeholder={t("context.business.role_placeholder")}
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.fields.website_short")}</label>
                        <input
                          value={newBusinessForm.website}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, website: e.target.value }))}
                          placeholder="https://..."
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.fields.phone")}</label>
                        <PhoneInput
                          value={newBusinessForm.phone}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, phone: e.target.value }))}
                          placeholder="555…"
                          size="sm"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium text-muted-foreground block mb-0.5">{t("context.business.fields.industry_short")}</label>
                        <input
                          value={newBusinessForm.industry}
                          onChange={e => setNewBusinessForm(prev => ({ ...prev, industry: e.target.value }))}
                          placeholder={t("context.business.industry_short_placeholder")}
                          className="w-full px-2 py-1 bg-background border border-input rounded-md text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setShowBusinessDialog(false)}
                        className="px-2.5 py-1 text-[11px] font-medium border border-border rounded-md hover:bg-muted text-foreground"
                      >
                        {t("common:actions.cancel")}
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 bg-primary text-primary-foreground text-[11px] font-semibold rounded-md hover:bg-primary/90"
                      >
                        {t("context.business.save_link")}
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
                placeholder={t("context.notes.placeholder")}
                rows={3}
                className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-amber-400 bg-amber-500/5 dark:bg-amber-950/20 text-foreground placeholder:text-muted-foreground resize-none"
              />
              <button
                type="button"
                onClick={addNote}
                disabled={!newNote.trim() || noteSaving}
                className="w-full py-2 rounded-xl bg-amber-500 text-white text-xs font-semibold hover:bg-amber-600 disabled:opacity-40 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <StickyNote aria-hidden="true" className="w-3.5 h-3.5" />
                {noteSaving ? t("common:status.saving") : t("context.notes.add")}
              </button>
            </div>

            {notes.length === 0 ? (
              <div className="text-center py-6">
                <StickyNote aria-hidden="true" className="w-8 h-8 text-muted-foreground/30 mx-auto mb-2" />
                <p className="text-xs text-muted-foreground">{t("context.notes.empty")}</p>
              </div>
            ) : (
              <div className="space-y-2">
                {notes.map(note => (
                  <div key={note.id} className="p-2.5 rounded-xl border border-amber-500/30 dark:border-amber-800 bg-amber-500/5 dark:bg-amber-950/20 space-y-1.5">
                    <p className="text-xs text-foreground whitespace-pre-wrap">{note.description}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">
                        {note.owner_email?.split("@")[0] || t("context.notes.team")} • {note.created_date ? formatDateTime(note.created_date, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}
                      </span>
                      <button aria-label={t("context.notes.delete")} type="button" onClick={() => deleteNote(note.id)} className="p-0.5 text-muted-foreground hover:text-red-500">
                        <Trash2 aria-hidden="true" className="w-3 h-3" />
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
            <label className="flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer">
              <input type="checkbox" checked={dnd.all} onChange={e => toggleDnd("all", e.target.checked)} className="rounded text-primary h-3.5 w-3.5" />
              <BellOff aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground" />
              {t("context.dnd.all")}
            </label>
            <div className="pl-6 space-y-2 pt-2 border-t border-border">
              {[
                { key: "email", label: t("context.dnd.email"), icon: Mail },
                { key: "sms", label: t("context.dnd.sms"), icon: MessageSquare },
                { key: "calls", label: t("context.dnd.calls"), icon: Phone },
                { key: "whatsapp", label: "WhatsApp", icon: MessageSquare },
                ...CHAT_DND_TOGGLES.map((toggle) => ({
                  ...toggle,
                  label: toggle.key === "live_chat" ? t("context.dnd.live_chat") : toggle.key === "instagram" ? t("context.dnd.instagram") : toggle.label,
                  icon: toggle.key === "live_chat" ? MessagesSquare : toggle.key === "facebook" ? Facebook : Instagram,
                })),
              ].map(({ key, label, icon: Icon }) => (
                <label key={key} className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                  <input type="checkbox" checked={dnd[key] || dnd.all} onChange={e => toggleDnd(key, e.target.checked)} className="rounded text-primary h-3 w-3" />
                  <Icon aria-hidden="true" className="w-3 h-3 text-muted-foreground" />
                  {label}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="relative z-20 flex flex-shrink-0 items-center gap-1.5 border-t border-line px-3 py-2.5">
        {[
          { key: "call", label: t("context.call"), hint: t("context.call_contact"), icon: Phone, onClick: onCall },
          { key: "email", label: t("context.email"), hint: t("context.email_contact"), icon: Mail, onClick: onEmail },
          { key: "sms", label: "SMS", hint: t("context.sms_contact"), icon: MessageSquare, onClick: onSms },
        ].map(({ key, label, hint, icon: Icon, onClick }) => (
          <button
            key={key}
            type="button"
            onClick={onClick}
            aria-label={hint}
            title={hint}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <Icon aria-hidden="true" className="pointer-events-none h-3.5 w-3.5 text-ink-3" /> {label}
          </button>
        ))}
        <button
          type="button"
          onClick={saveAll}
          disabled={saving}
          className="relative z-10 ml-auto inline-flex h-8 select-none items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6] disabled:opacity-60"
        >
          {saving ? (
            t("common:status.saving")
          ) : (
            <span className="pointer-events-none inline-flex items-center gap-1.5">
              <Check aria-hidden="true" className="pointer-events-none h-3.5 w-3.5" /> {t("context.save_details")}
            </span>
          )}
        </button>
      </div>
    </aside>
  );
}
