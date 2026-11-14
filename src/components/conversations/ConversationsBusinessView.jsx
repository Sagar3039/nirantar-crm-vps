import { useState, useMemo } from "react";
import {
  Building2,
  Search,
  Plus,
  Users,
  MessageSquare,
  Phone,
  Globe,
  MapPin,
  ChevronRight,
  X,
  Check,
  Edit3
} from "lucide-react";
import { toast } from "sonner";
import { collection, addDoc, updateDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { requestDialer } from "@/lib/dialerStore";
import PhoneInput from "@/components/ui/phone-input";

export default function ConversationsBusinessView({
  accountId,
  contacts = [],
  messages = {},
  onSelectContact,
  onContactUpdated,
  onRefresh,
}) {
  const [search, setSearch] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingBusiness, setEditingBusiness] = useState(null);
  const [showAddContactModal, setShowAddContactModal] = useState(null); // businessName

  // Form state for Add/Edit Business Modal
  const [bForm, setBForm] = useState({
    name: "",
    website: "",
    phone: "",
    email: "",
    industry: "",
    address: "",
    city: "",
    state: "",
    postal_code: "",
    country: "",
    selectedContactIds: [],
  });
  const [saving, setSaving] = useState(false);

  // Group contacts by Business / Company
  const businessList = useMemo(() => {
    const map = new Map();

    contacts.forEach((c) => {
      const bName = (c.company || c.business_name || "").trim();
      if (!bName) return;

      const existing = map.get(bName.toLowerCase()) || {
        name: bName,
        contacts: [],
        website: c.website || "",
        phone: c.business_phone || c.phone || "",
        email: c.business_email || c.email || "",
        address: c.address || c.street_address || "",
        city: c.city || "",
        state: c.state || "",
        country: c.country || "",
        postal_code: c.postal_code || "",
        industry: c.industry || "",
        totalMessages: 0,
        unreadCount: 0,
        lastMessage: null,
      };

      existing.contacts.push(c);

      // Inherit details if missing
      if (!existing.website && c.website) existing.website = c.website;
      if (!existing.phone && (c.business_phone || c.phone)) existing.phone = c.business_phone || c.phone;
      if (!existing.email && (c.business_email || c.email)) existing.email = c.business_email || c.email;
      if (!existing.address && (c.address || c.street_address)) existing.address = c.address || c.street_address;
      if (!existing.city && c.city) existing.city = c.city;
      if (!existing.state && c.state) existing.state = c.state;
      if (!existing.industry && c.industry) existing.industry = c.industry;

      // Messages with this contact
      const thread = messages[c.id] || [];
      existing.totalMessages += thread.length;

      const unreadMsgs = thread.filter((m) => (m.from === "contact" || m.direction === "inbound") && m.type !== "note" && !m.read);
      existing.unreadCount += unreadMsgs.length;

      const lastMsg = thread[thread.length - 1];
      if (lastMsg) {
        if (!existing.lastMessage || lastMsg.timestamp > existing.lastMessage.timestamp) {
          existing.lastMessage = lastMsg;
        }
      }

      map.set(bName.toLowerCase(), existing);
    });

    return Array.from(map.values()).sort((a, b) => {
      const timeA = a.lastMessage?.timestamp || 0;
      const timeB = b.lastMessage?.timestamp || 0;
      if (timeB !== timeA) return timeB - timeA;
      return b.contacts.length - a.contacts.length;
    });
  }, [contacts, messages]);

  // Filter businesses
  const filteredBusinesses = useMemo(() => {
    if (!search.trim()) return businessList;
    const q = search.trim().toLowerCase();
    return businessList.filter((b) => {
      if (b.name.toLowerCase().includes(q)) return true;
      if (b.industry?.toLowerCase().includes(q)) return true;
      if (b.city?.toLowerCase().includes(q)) return true;
      if (b.contacts.some((c) => `${c.first_name || ""} ${c.last_name || ""} ${c.email || ""}`.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [businessList, search]);

  // Overall metrics
  const metrics = useMemo(() => {
    const totalBiz = businessList.length;
    const totalContactsLinked = businessList.reduce((acc, b) => acc + b.contacts.length, 0);
    const activeBizConversations = businessList.filter((b) => b.totalMessages > 0).length;
    const totalUnread = businessList.reduce((acc, b) => acc + b.unreadCount, 0);
    return { totalBiz, totalContactsLinked, activeBizConversations, totalUnread };
  }, [businessList]);

  // Contacts not yet linked to any business
  const unlinkedContacts = useMemo(() => {
    return contacts.filter((c) => !(c.company || c.business_name || "").trim());
  }, [contacts]);

  // Open modal for creating new business
  const handleOpenAddModal = () => {
    setBForm({
      name: "",
      website: "",
      phone: "",
      email: "",
      industry: "",
      address: "",
      city: "",
      state: "",
      postal_code: "",
      country: "",
      selectedContactIds: [],
    });
    setEditingBusiness(null);
    setShowAddModal(true);
  };

  // Open modal for editing business
  const handleOpenEditModal = (b) => {
    setEditingBusiness(b);
    setBForm({
      name: b.name,
      website: b.website || "",
      phone: b.phone || "",
      email: b.email || "",
      industry: b.industry || "",
      address: b.address || "",
      city: b.city || "",
      state: b.state || "",
      postal_code: b.postal_code || "",
      country: b.country || "",
      selectedContactIds: b.contacts.map((c) => c.id),
    });
    setShowAddModal(true);
  };

  // Save Add/Edit Business
  const handleSaveBusiness = async (e) => {
    e?.preventDefault();
    const bName = bForm.name.trim();
    if (!bName) {
      toast.error("Business Name is required");
      return;
    }

    setSaving(true);
    try {
      const now = new Date().toISOString();
      const updates = {
        company: bName,
        business_name: bName,
        website: bForm.website.trim(),
        business_phone: bForm.phone.trim(),
        business_email: bForm.email.trim(),
        industry: bForm.industry.trim(),
        address: bForm.address.trim(),
        city: bForm.city.trim(),
        state: bForm.state.trim(),
        postal_code: bForm.postal_code.trim(),
        country: bForm.country.trim(),
        updated_at: now,
      };

      // Also create or update in Company collection
      try {
        await addDoc(collection(db, "Company"), {
          name: bName,
          sub_account_id: accountId,
          ...updates,
          created_at: now,
        });
      } catch (companyErr) {
        console.warn("Company collection save fallback:", companyErr);
      }

      // Update selected contacts in Contact collection
      const targetContactIds = bForm.selectedContactIds;
      if (targetContactIds.length > 0) {
        await Promise.all(
          targetContactIds.map(async (cid) => {
            await updateDoc(doc(db, "Contact", cid), updates);
            const found = contacts.find((c) => c.id === cid);
            if (found) onContactUpdated?.({ ...found, ...updates });
          })
        );
      }

      // If editing an existing business name, update any contact that had the old name
      if (editingBusiness && editingBusiness.name !== bName) {
        const oldContacts = editingBusiness.contacts.filter((c) => !targetContactIds.includes(c.id));
        await Promise.all(
          oldContacts.map(async (c) => {
            await updateDoc(doc(db, "Contact", c.id), updates);
            onContactUpdated?.({ ...c, ...updates });
          })
        );
      }

      toast.success(editingBusiness ? "Business details updated" : `Business "${bName}" created successfully`);
      setShowAddModal(false);
      onRefresh?.();
    } catch (err) {
      console.error("Failed to save business:", err);
      toast.error("Failed to save business details");
    } finally {
      setSaving(false);
    }
  };

  // Quick link contact to a business
  const handleLinkContactToBusiness = async (contactId, businessName) => {
    try {
      const bObj = businessList.find((b) => b.name.toLowerCase() === businessName.toLowerCase());
      const updates = {
        company: businessName,
        business_name: businessName,
        website: bObj?.website || "",
        business_phone: bObj?.phone || "",
        address: bObj?.address || "",
        city: bObj?.city || "",
        state: bObj?.state || "",
        updated_at: new Date().toISOString(),
      };
      await updateDoc(doc(db, "Contact", contactId), updates);
      const c = contacts.find((item) => item.id === contactId);
      if (c) onContactUpdated?.({ ...c, ...updates });
      toast.success(`Linked ${c?.first_name || "Contact"} to ${businessName}`);
      setShowAddContactModal(null);
    } catch (err) {
      toast.error("Failed to link contact to business");
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background overflow-hidden select-none">
      {/* Top Banner */}
      <div className="p-5 border-b border-border bg-card flex-shrink-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-400 flex items-center justify-center">
                <Building2 aria-hidden="true" className="w-4 h-4" />
              </div>
              <h1 className="text-lg font-semibold text-foreground tracking-tight">Business Accounts</h1>
              <span className="text-xs font-semibold bg-primary/10 text-primary border border-primary/20 px-2.5 py-0.5 rounded-full">
                {businessList.length} Businesses
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Browse companies, associated team contacts, and conversation history
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Search Input */}
            <div className="relative w-64">
              <Search aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search businesses, contacts…"
                className="w-full bg-muted/60 border border-input rounded-xl pl-8 pr-8 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary focus:bg-background transition"
              />
              {search && (
                <button aria-label="Clear search"
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden="true" className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Add Business Button */}
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-primary-foreground rounded-xl text-xs font-semibold hover:bg-primary/90 transition cursor-pointer"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
              <span>Add Business</span>
            </button>
          </div>
        </div>

        {/* Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
          <div className="p-3 rounded-xl border border-border bg-background/50">
            <p className="text-[11px] font-semibold text-muted-foreground">Total Businesses</p>
            <p className="text-lg font-semibold text-foreground mt-0.5">{metrics.totalBiz}</p>
          </div>
          <div className="p-3 rounded-xl border border-border bg-background/50">
            <p className="text-[11px] font-semibold text-muted-foreground">Contacts in Businesses</p>
            <p className="text-lg font-semibold text-blue-400 dark:text-blue-400 mt-0.5">{metrics.totalContactsLinked}</p>
          </div>
          <div className="p-3 rounded-xl border border-border bg-background/50">
            <p className="text-[11px] font-semibold text-muted-foreground">Active Conversations</p>
            <p className="text-lg font-semibold text-emerald-400 dark:text-emerald-400 mt-0.5">{metrics.activeBizConversations}</p>
          </div>
          <div className="p-3 rounded-xl border border-border bg-background/50">
            <p className="text-[11px] font-semibold text-muted-foreground">Unread Incoming</p>
            <p className="text-lg font-semibold text-red-400 dark:text-red-400 mt-0.5">{metrics.totalUnread}</p>
          </div>
        </div>
      </div>

      {/* Main Businesses Content */}
      <div className="flex-1 overflow-y-auto p-5">
        {filteredBusinesses.length === 0 ? (
          <div className="border border-dashed border-border rounded-xl p-12 text-center max-w-md mx-auto my-8 space-y-3 bg-card">
            <div className="w-12 h-12 rounded-xl bg-muted flex items-center justify-center mx-auto text-muted-foreground">
              <Building2 aria-hidden="true" className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-semibold text-foreground">No Businesses Found</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {search
                ? `No businesses matching "${search}". Try another keyword.`
                : "Organize contacts and conversations by company by adding your first business."}
            </p>
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-xl text-xs font-semibold hover:bg-primary/90 transition-colors cursor-pointer"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
              Add Business
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredBusinesses.map((b) => {
              const primaryContact = b.contacts[0];
              const initials = b.name.slice(0, 2).toUpperCase();

              return (
                <div
                  key={b.name}
                  className="rounded-xl border border-border bg-card p-4 hover:border-primary/40 hover:shadow-md transition flex flex-col justify-between space-y-3 group"
                >
                  {/* Business Header */}
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-400 dark:text-blue-400 font-semibold text-sm flex items-center justify-center flex-shrink-0">
                          {initials}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                            {b.name}
                          </h3>
                          <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                            {b.industry ? (
                              <span className="bg-muted px-1.5 py-0.2 rounded font-medium text-[10px]">
                                {b.industry}
                              </span>
                            ) : null}
                            {(b.city || b.state) && (
                              <span className="flex items-center gap-0.5 truncate">
                                <MapPin aria-hidden="true" className="w-2.5 h-2.5 flex-shrink-0" />
                                {[b.city, b.state].filter(Boolean).join(", ")}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Edit Button */}
                      <button aria-label="Edit Business"
                        type="button"
                        onClick={() => handleOpenEditModal(b)}
                        className="p-1 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors"
                        title="Edit Business"
                      >
                        <Edit3 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Contact & Web Info */}
                    <div className="flex items-center gap-3 text-[11px] text-muted-foreground mt-3 pt-2.5 border-t border-border/60">
                      {b.website && (
                        <a
                          href={b.website.startsWith("http") ? b.website : `https://${b.website}`}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 hover:text-primary truncate"
                        >
                          <Globe aria-hidden="true" className="w-3 h-3" />
                          <span>{b.website.replace(/^https?:\/\//, "")}</span>
                        </a>
                      )}
                      {b.phone && (
                        <button
                          type="button"
                          onClick={() => requestDialer(b.phone, true)}
                          className="flex items-center gap-1 hover:text-emerald-400"
                        >
                          <Phone aria-hidden="true" className="w-3 h-3 text-emerald-400" />
                          <span>{b.phone}</span>
                        </button>
                      )}
                    </div>

                    {/* Associated Contacts List */}
                    <div className="mt-3 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Users aria-hidden="true" className="w-3 h-3" /> Contacts ({b.contacts.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowAddContactModal(b.name)}
                          className="text-[10px] text-primary hover:underline font-semibold"
                        >
                          + Add Contact
                        </button>
                      </div>

                      <div className="space-y-1 max-h-28 overflow-y-auto pr-1">
                        {b.contacts.map((c) => {
                          const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                          const cInitials = cName.split(/\s+/).map((n) => n[0]).join("").slice(0, 2).toUpperCase();
                          return (
                            <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                              key={c.id}
                              onClick={() => onSelectContact?.(c)}
                              className="flex items-center justify-between p-1.5 rounded-lg hover:bg-muted/70 cursor-pointer transition-colors group/c"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <div className="w-6 h-6 rounded-full bg-muted text-foreground text-[10px] font-semibold flex items-center justify-center flex-shrink-0">
                                  {cInitials}
                                </div>
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-foreground truncate group-hover/c:text-primary">
                                    {cName}
                                  </p>
                                  {c.job_title && (
                                    <p className="text-[10px] text-muted-foreground truncate">{c.job_title}</p>
                                  )}
                                </div>
                              </div>
                              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground group-hover/c:text-primary group-hover/c:translate-x-0.5 transition" />
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Last Message Preview */}
                    {b.lastMessage ? (
                      <div className="mt-3 p-2 rounded-xl bg-muted/40 border border-border/50 text-[11px] text-muted-foreground">
                        <div className="flex items-center justify-between font-semibold mb-0.5 text-[10px]">
                          <span className="flex items-center gap-1 text-foreground">
                            <MessageSquare aria-hidden="true" className="w-3 h-3 text-primary" /> Latest Activity
                          </span>
                          <span>{new Date(b.lastMessage.timestamp).toLocaleDateString([], { month: "short", day: "numeric" })}</span>
                        </div>
                        <p className="line-clamp-1 italic text-foreground/80">"{b.lastMessage.text || "Message thread active"}"</p>
                      </div>
                    ) : null}
                  </div>

                  {/* Card Bottom Actions */}
                  <div className="pt-2 border-t border-border flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => primaryContact && onSelectContact?.(primaryContact)}
                      className="flex-1 py-1.5 px-3 bg-primary/10 hover:bg-primary/20 text-primary rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <MessageSquare aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>View Conversations</span>
                    </button>
                    {b.phone && (
                      <button aria-label="Call Business"
                        type="button"
                        onClick={() => requestDialer(b.phone, true)}
                        className="p-1.5 border border-border rounded-xl text-emerald-400 hover:bg-emerald-500/10 dark:hover:bg-emerald-950 transition-colors"
                        title="Call Business"
                      >
                        <Phone aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── MODAL 1: Add / Edit Business Modal ── */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40]">
          <div className="bg-card rounded-xl w-[520px] max-h-[85vh] flex flex-col shadow-2xl border border-border animate-in zoom-in-95 duration-150 overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-card">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
                  <Building2 aria-hidden="true" className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-semibold text-foreground">
                  {editingBusiness ? `Edit Business: ${editingBusiness.name}` : "Add New Business Account"}
                </h3>
              </div>
              <button aria-label="Close"
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSaveBusiness} className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <label className="text-xs font-semibold text-foreground mb-1 block">
                  Business / Company Name <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  value={bForm.name}
                  onChange={(e) => setBForm((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g. Apex Global Solutions"
                  className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Industry</label>
                  <input
                    value={bForm.industry}
                    onChange={(e) => setBForm((prev) => ({ ...prev, industry: e.target.value }))}
                    placeholder="e.g. SaaS, Real Estate, Health"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Website</label>
                  <input
                    value={bForm.website}
                    onChange={(e) => setBForm((prev) => ({ ...prev, website: e.target.value }))}
                    placeholder="https://example.com"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Business Phone</label>
                  <PhoneInput
                    value={bForm.phone}
                    onChange={(e) => setBForm((prev) => ({ ...prev, phone: e.target.value }))}
                    placeholder="555 000-0000"
                    size="sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Business Email</label>
                  <input spellCheck={false}
                    type="email"
                    value={bForm.email}
                    onChange={(e) => setBForm((prev) => ({ ...prev, email: e.target.value }))}
                    placeholder="info@business.com"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-foreground mb-1 block">Street Address</label>
                <input
                  value={bForm.address}
                  onChange={(e) => setBForm((prev) => ({ ...prev, address: e.target.value }))}
                  placeholder="123 Business St, Suite 400"
                  className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">City</label>
                  <input
                    value={bForm.city}
                    onChange={(e) => setBForm((prev) => ({ ...prev, city: e.target.value }))}
                    placeholder="San Francisco"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">State</label>
                  <input
                    value={bForm.state}
                    onChange={(e) => setBForm((prev) => ({ ...prev, state: e.target.value }))}
                    placeholder="CA"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground mb-1 block">Postal Code</label>
                  <input
                    value={bForm.postal_code}
                    onChange={(e) => setBForm((prev) => ({ ...prev, postal_code: e.target.value }))}
                    placeholder="94103"
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary bg-background text-foreground"
                  />
                </div>
              </div>

              {/* Link Existing Contacts Selection */}
              <div>
                <label className="text-xs font-semibold text-foreground mb-1.5 flex items-center justify-between">
                  <span>Assign Contacts to this Business</span>
                  <span className="text-[10px] text-muted-foreground font-normal">
                    {bForm.selectedContactIds.length} selected
                  </span>
                </label>
                <div className="max-h-36 overflow-y-auto border border-input rounded-xl p-2 divide-y divide-border/60 bg-muted/20">
                  {contacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground p-2">No contacts in account</p>
                  ) : (
                    contacts.map((c) => {
                      const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                      const isChecked = bForm.selectedContactIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between py-1.5 px-1 cursor-pointer hover:bg-muted rounded"
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                setBForm((prev) => ({
                                  ...prev,
                                  selectedContactIds: e.target.checked
                                    ? [...prev.selectedContactIds, c.id]
                                    : prev.selectedContactIds.filter((id) => id !== c.id),
                                }));
                              }}
                              className="rounded text-primary h-3.5 w-3.5"
                            />
                            <span className="text-xs font-medium text-foreground">{cName}</span>
                          </div>
                          <span className="text-[10px] text-muted-foreground">
                            {c.company ? `(${c.company})` : "Unassigned"}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-border rounded-xl text-xs font-medium hover:bg-muted text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-primary text-primary-foreground rounded-xl text-xs font-semibold hover:bg-primary/90 disabled:opacity-60 flex items-center gap-1.5"
                >
                  {saving ? "Saving…" : <><Check aria-hidden="true" className="w-3.5 h-3.5" /> Save Business</>}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 2: Add Contact to Specific Business Modal ── */}
      {showAddContactModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40]">
          <div className="bg-card rounded-xl w-[440px] max-h-[80vh] flex flex-col shadow-2xl border border-border animate-in zoom-in-95 duration-150 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-card">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Add Contact to {showAddContactModal}</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Select an existing contact to link to this business</p>
              </div>
              <button aria-label="Close"
                type="button"
                onClick={() => setShowAddContactModal(null)}
                className="p-1 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 divide-y divide-border/60">
              {unlinkedContacts.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-6">
                  All current contacts already have a business assigned!
                </p>
              ) : (
                unlinkedContacts.map((c) => {
                  const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                  return (
                    <div
                      key={c.id}
                      className="flex items-center justify-between py-2 px-2 hover:bg-muted rounded-lg transition-colors"
                    >
                      <div>
                        <p className="text-xs font-semibold text-foreground">{cName}</p>
                        <p className="text-[10px] text-muted-foreground">{c.phone || c.email || "No details"}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleLinkContactToBusiness(c.id, showAddContactModal)}
                        className="px-3 py-1 bg-primary/10 hover:bg-primary/20 text-primary text-xs font-semibold rounded-lg transition-colors"
                      >
                        Link
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
