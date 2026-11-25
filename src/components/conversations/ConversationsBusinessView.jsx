import { useEffect, useState, useMemo } from "react";
import {
  Building2,
  Plus,
  Users,
  MessageSquare,
  Phone,
  Globe,
  MapPin,
  Pencil,
  Link2,
} from "lucide-react";
import { toast } from "sonner";
import { collection, addDoc, updateDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { requestDialer } from "@/lib/dialerStore";
import PhoneInput from "@/components/ui/phone-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  Page, PageHeader, Section, Toolbar, SearchInput, EmptyState, StatusPill, StatGrid, StatCard, Field, FormDialog,
} from "@/components/app/kit";
import { conversationReadState } from "@/lib/conversationReadModel";
import useContactSearch from "@/components/conversations/useContactSearch";
import { contactsOfCompany } from "@/components/conversations/companyContacts";

/** Businesses drawn at a time, and contacts offered at a time in the pickers. */
const ROWS_STEP = 100;
const PICKER_ROWS = 100;

const contactText = (c) => `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""} ${c.email || ""} ${c.company || ""}`.toLowerCase();

const th = "h-9 px-4 text-left text-[12px] font-medium text-ink-3";
const td = "px-4 py-2.5 align-top";

export default function ConversationsBusinessView({
  accountId,
  contacts = [],
  contactsComplete = true, // false: these are only the loaded contacts of many; searching asks the server
  onContactsFound, // (contacts) => contacts found on the server, to be added to `contacts`
  messages = {},
  // (contactId) => unread messages, from the inbox (same receipts as its badge); else the shared read model.
  unreadOf = null,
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
  const [shown, setShown] = useState(ROWS_STEP);
  const [pickSearch, setPickSearch] = useState("");

  const { results: searchHits } = useContactSearch(accountId, search, { enabled: !contactsComplete, max: 50 });
  const { results: pickHits } = useContactSearch(accountId, pickSearch, { enabled: !contactsComplete && (showAddModal || Boolean(showAddContactModal)), max: 50 });
  useEffect(() => { if (searchHits.length) onContactsFound?.(searchHits); }, [searchHits, onContactsFound]);
  useEffect(() => { if (pickHits.length) onContactsFound?.(pickHits); }, [pickHits, onContactsFound]);
  useEffect(() => { setPickSearch(""); }, [showAddModal, showAddContactModal]);
  useEffect(() => { setShown(ROWS_STEP); }, [search]);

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

      // Same rule as the inbox badge (lib/conversationReadModel.js). Counting every inbound message without read: true
      // kept answered calls and anything older than the last mark-read window unread here for ever.
      existing.unreadCount += unreadOf ? unreadOf(c.id) : conversationReadState(thread).unreadMessages;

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
  }, [contacts, messages, unreadOf]);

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

  // Contacts offered in the pickers: the ones matching what was typed, the ticked ones first.
  const pickTerm = pickSearch.trim().toLowerCase();
  const matchesPick = (c) => !pickTerm || contactText(c).includes(pickTerm) || pickHits.some((h) => h.id === c.id);
  const ticked = new Set(bForm.selectedContactIds);
  const assignable = showAddModal
    ? [...contacts.filter((c) => ticked.has(c.id)), ...contacts.filter((c) => !ticked.has(c.id) && matchesPick(c))].slice(0, Math.max(PICKER_ROWS, ticked.size))
    : [];
  const linkable = showAddContactModal ? unlinkedContacts.filter(matchesPick).slice(0, PICKER_ROWS) : [];
  const showPickSearch = !contactsComplete || contacts.length > PICKER_ROWS;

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
  const handleOpenEditModal = async (known) => {
    let b = known;
    if (!contactsComplete) {
      // Everyone who works there, also contacts that are not loaded: renaming a business renames it on all of them.
      try {
        const rest = await contactsOfCompany(accountId, known.name, 500);
        onContactsFound?.(rest);
        b = { ...known, contacts: [...new Map([...rest, ...known.contacts].map((c) => [c.id, c])).values()] };
      } catch (err) {
        console.warn("Contacts of this business:", err?.code || err?.message);
        toast.error("Could not load this business's contacts. Check your connection and try again.");
        return;
      }
    }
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


  const setField = (key) => (e) => setBForm((prev) => ({ ...prev, [key]: e.target.value }));

  return (
    <Page>
      <PageHeader
        as="h2"
        title="Business Accounts"
        description="Browse companies, the contacts who work there, and their conversation history."
        actions={
          <Button type="button" onClick={handleOpenAddModal}>
            <Plus aria-hidden="true" /> Add Business
          </Button>
        }
      />

      <StatGrid>
        <StatCard label="Total Businesses" value={metrics.totalBiz} icon={Building2} />
        <StatCard label="Contacts in Businesses" value={metrics.totalContactsLinked} icon={Users} />
        <StatCard label="Active Conversations" value={metrics.activeBizConversations} icon={MessageSquare} />
        <StatCard label="Unread Incoming" value={metrics.totalUnread} />
      </StatGrid>

      <Section flush>
        <Toolbar className="px-5 py-3 border-b border-line">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search businesses, contacts…"
            className="w-72"
          />
          <p className="ml-auto text-[12.5px] text-ink-3 tabular-nums">
            {businessList.length} {businessList.length === 1 ? "business" : "businesses"}
          </p>
        </Toolbar>

        {filteredBusinesses.length === 0 ? (
          search ? (
            <EmptyState
              icon={Building2}
              title="No businesses match your search"
              body={`Nothing matches “${search}”. Try a business name, industry, city or contact name.`}
              action={<Button type="button" variant="outline" onClick={() => setSearch("")}>Clear Search</Button>}
            />
          ) : (
            <EmptyState
              icon={Building2}
              title="No businesses yet"
              body="Add a business to group contacts and conversations by company."
              action={<Button type="button" onClick={handleOpenAddModal}><Plus aria-hidden="true" /> Add Business</Button>}
            />
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-[13px]">
              <thead className="border-b border-line">
                <tr>
                  <th className={th}>Business</th>
                  <th className={th}>Contacts</th>
                  <th className={th}>Website and Phone</th>
                  <th className={th}>Latest Activity</th>
                  <th className={`${th} text-right`}>Unread</th>
                  <th className="h-9 px-4"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredBusinesses.slice(0, shown).map((b) => {
                  const primaryContact = b.contacts[0];
                  return (
                    <tr key={b.name} className="transition-colors hover:bg-surface-2">
                      {/* Business */}
                      <td className={`${td} min-w-[200px]`}>
                        <p className="truncate font-medium text-ink">{b.name}</p>
                        {(b.industry || b.city || b.state) && (
                          <p className="mt-0.5 flex items-center gap-2 text-[12px] text-ink-3">
                            {b.industry ? <span className="truncate">{b.industry}</span> : null}
                            {(b.city || b.state) && (
                              <span className="flex items-center gap-1 truncate">
                                <MapPin aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
                                {[b.city, b.state].filter(Boolean).join(", ")}
                              </span>
                            )}
                          </p>
                        )}
                      </td>

                      {/* Contacts */}
                      <td className={`${td} max-w-[300px]`}>
                        <div className="flex max-h-28 flex-wrap items-center gap-1 overflow-y-auto">
                          {b.contacts.map((c) => {
                            const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => onSelectContact?.(c)}
                                title={c.job_title ? `${cName} · ${c.job_title}` : `Open conversation with ${cName}`}
                                className="inline-flex h-6 max-w-[160px] items-center rounded-full border border-line-2 bg-surface-3 px-2 text-[12px] text-ink-2 transition-colors hover:border-primary/40 hover:text-ink"
                              >
                                <span className="truncate">{cName}</span>
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => setShowAddContactModal(b.name)}
                            aria-label={`Add contact to ${b.name}`}
                            className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[12px] font-medium text-blue-300 transition-colors hover:text-blue-400"
                          >
                            <Plus aria-hidden="true" className="h-3 w-3" /> Add
                          </button>
                        </div>
                      </td>

                      {/* Website + phone */}
                      <td className={`${td} max-w-[220px] text-[12.5px]`}>
                        {b.website || b.phone ? (
                          <div className="flex flex-col items-start gap-1">
                            {b.website && (
                              <a
                                href={b.website.startsWith("http") ? b.website : `https://${b.website}`}
                                target="_blank"
                                rel="noreferrer"
                                className="flex max-w-full items-center gap-1.5 text-ink-2 hover:text-blue-300"
                              >
                                <Globe aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
                                <span className="truncate">{b.website.replace(/^https?:\/\//, "")}</span>
                              </a>
                            )}
                            {b.phone && (
                              <button
                                type="button"
                                onClick={() => requestDialer(b.phone, true)}
                                className="flex items-center gap-1.5 text-ink-2 tabular-nums hover:text-blue-300"
                              >
                                <Phone aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />
                                <span>{b.phone}</span>
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-ink-4">—</span>
                        )}
                      </td>

                      {/* Latest activity */}
                      <td className={`${td} max-w-[260px]`}>
                        {b.lastMessage ? (
                          <>
                            <p className="text-[12px] text-ink-3 tabular-nums">
                              {new Date(b.lastMessage.timestamp).toLocaleDateString([], { month: "short", day: "numeric" })}
                            </p>
                            <p className="line-clamp-1 text-[12.5px] text-ink-2">“{b.lastMessage.text || "Message thread active"}”</p>
                          </>
                        ) : (
                          <span className="text-[12.5px] text-ink-4">No messages yet</span>
                        )}
                      </td>

                      {/* Unread */}
                      <td className={`${td} text-right`}>
                        {b.unreadCount > 0 ? (
                          <StatusPill tone="blue" className="tabular-nums">{b.unreadCount}</StatusPill>
                        ) : (
                          <span className="tabular-nums text-ink-4">0</span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className={`${td} whitespace-nowrap text-right`}>
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => primaryContact && onSelectContact?.(primaryContact)}
                          >
                            <MessageSquare aria-hidden="true" /> View Conversations
                          </Button>
                          {b.phone && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-ink-3 hover:text-ink"
                              aria-label={`Call ${b.name}`}
                              title="Call Business"
                              onClick={() => requestDialer(b.phone, true)}
                            >
                              <Phone aria-hidden="true" className="!size-3.5" />
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-ink-3 hover:text-ink"
                            aria-label={`Edit ${b.name}`}
                            title="Edit Business"
                            onClick={() => handleOpenEditModal(b)}
                          >
                            <Pencil aria-hidden="true" className="!size-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filteredBusinesses.length > shown && (
              <div className="border-t border-line px-4 py-2 text-center">
                <Button type="button" variant="ghost" size="sm" onClick={() => setShown((n) => n + ROWS_STEP)}>Show more businesses</Button>
              </div>
            )}
          </div>
        )}
        {!contactsComplete && (
          <p className="border-t border-line px-5 py-2.5 text-[12.5px] text-ink-3">
            Businesses of the contacts in your inbox are listed. Search to find any other business.
          </p>
        )}
      </Section>

      {/* ── Add / Edit Business ── */}
      <FormDialog
        open={showAddModal}
        onOpenChange={setShowAddModal}
        title={editingBusiness ? `Edit ${editingBusiness.name}` : "Add Business"}
        description="Business details are saved on every contact you assign to it."
        onSubmit={handleSaveBusiness}
        submitText={saving ? "Saving…" : "Save Business"}
        submitting={saving}
        size="lg"
      >
        <div className="space-y-4">
          <Field label="Business Name" required>
            <Input
              required
              autoComplete="organization"
              value={bForm.name}
              onChange={setField("name")}
              placeholder="e.g. Apex Global Solutions"
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Industry">
              <Input value={bForm.industry} onChange={setField("industry")} placeholder="e.g. SaaS, Real Estate, Health" autoComplete="off" />
            </Field>
            <Field label="Website">
              <Input
                type="text"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                value={bForm.website}
                onChange={setField("website")}
                placeholder="https://example.com"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Business Phone">
              <PhoneInput
                value={bForm.phone}
                onChange={(e) => setBForm((prev) => ({ ...prev, phone: e.target.value }))}
                size="sm"
              />
            </Field>
            <Field label="Business Email">
              <Input
                type="email"
                autoComplete="email"
                spellCheck={false}
                value={bForm.email}
                onChange={setField("email")}
                placeholder="info@business.com"
              />
            </Field>
          </div>

          <Field label="Street Address">
            <Input value={bForm.address} onChange={setField("address")} placeholder="123 Business St, Suite 400" autoComplete="street-address" />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="City">
              <Input value={bForm.city} onChange={setField("city")} placeholder="San Francisco" autoComplete="address-level2" />
            </Field>
            <Field label="State">
              <Input value={bForm.state} onChange={setField("state")} placeholder="CA" autoComplete="address-level1" />
            </Field>
            <Field label="Postal Code">
              <Input value={bForm.postal_code} onChange={setField("postal_code")} placeholder="94103" autoComplete="postal-code" />
            </Field>
          </div>

          <fieldset>
            <legend className="mb-1.5 flex w-full items-center justify-between text-[12.5px] font-medium text-ink-2">
              <span>Assign Contacts</span>
              <span className="text-[12px] font-normal text-ink-3 tabular-nums">{bForm.selectedContactIds.length} selected</span>
            </legend>
            {showPickSearch && (
              <SearchInput size="sm" className="mb-1.5" value={pickSearch} onChange={setPickSearch} placeholder="Search contacts…" aria-label="Search contacts to assign" />
            )}
            <div className="max-h-44 overflow-y-auto rounded-lg border border-line-2 bg-surface-1">
              {assignable.length === 0 ? (
                <p className="px-3 py-3 text-[12.5px] text-ink-3">
                  {contacts.length === 0 && contactsComplete ? "No contacts in this account yet. Add contacts first, then assign them here." : "No contacts match. Search by name, phone or email."}
                </p>
              ) : (
                <div className="divide-y divide-line">
                  {assignable.map((c) => {
                    const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                    const isChecked = ticked.has(c.id);
                    return (
                      <label
                        key={c.id}
                        className="flex h-9 cursor-pointer items-center justify-between gap-3 px-3 transition-colors hover:bg-surface-2"
                      >
                        <span className="flex min-w-0 items-center gap-2">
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
                            className="h-3.5 w-3.5 accent-primary"
                          />
                          <span className="truncate text-[13px] text-ink">{cName}</span>
                        </span>
                        <span className="shrink-0 truncate text-[12px] text-ink-3">
                          {c.company ? c.company : "Unassigned"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </fieldset>
        </div>
      </FormDialog>

      {/* ── Link an existing contact to a business ── */}
      <Dialog open={!!showAddContactModal} onOpenChange={(o) => { if (!o) setShowAddContactModal(null); }}>
        <DialogContent className="flex max-h-[88vh] max-w-md flex-col gap-0 p-0">
          <div className="border-b border-line px-5 py-4 pr-12">
            <DialogTitle className="text-[15px] font-semibold text-ink">Add Contact to {showAddContactModal}</DialogTitle>
            <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">Pick an existing contact to link to this business.</DialogDescription>
          </div>
          {showPickSearch && (
            <div className="border-b border-line px-5 py-3">
              <SearchInput size="sm" value={pickSearch} onChange={setPickSearch} placeholder="Search contacts…" aria-label="Search contacts to link" />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {linkable.length === 0 ? (
              <EmptyState
                compact
                icon={Users}
                title={pickTerm || !contactsComplete ? "No contacts match" : "No unassigned contacts"}
                body={pickTerm || !contactsComplete ? "Search by name, phone or email. Only contacts without a business are listed." : "Every contact already belongs to a business. Edit a business to move contacts between them."}
              />
            ) : (
              linkable.map((c) => {
                const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "Contact";
                return (
                  <div
                    key={c.id}
                    className="flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-surface-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-ink">{cName}</p>
                      <p className="truncate text-[12px] text-ink-3 tabular-nums">{c.phone || c.email || "No details"}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleLinkContactToBusiness(c.id, showAddContactModal)}
                    >
                      <Link2 aria-hidden="true" /> Link Contact
                    </Button>
                  </div>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button type="button" variant="outline" onClick={() => setShowAddContactModal(null)}>Cancel</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
