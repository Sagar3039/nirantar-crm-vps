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
import { createCompany, updateContact } from "@/lib/contactsWrite";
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
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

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
  const { t } = useTranslation("conversations");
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
        toast.error(t("tools.business.contacts_load_failed"));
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
      toast.error(t("tools.business.name_required"));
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
        await createCompany(accountId, {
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
            await updateContact(accountId, cid, updates);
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
            await updateContact(accountId, c.id, updates);
            onContactUpdated?.({ ...c, ...updates });
          })
        );
      }

      toast.success(editingBusiness ? t("tools.business.updated") : t("tools.business.created", { name: bName }));
      setShowAddModal(false);
      onRefresh?.();
    } catch (err) {
      console.error("Failed to save business:", err);
      toast.error(t("tools.business.save_failed"));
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
      await updateContact(accountId, contactId, updates);
      const c = contacts.find((item) => item.id === contactId);
      if (c) onContactUpdated?.({ ...c, ...updates });
      toast.success(t("tools.business.linked", { name: c?.first_name || t("tools.business.contact"), business: businessName }));
      setShowAddContactModal(null);
    } catch (err) {
      toast.error(t("tools.business.link_failed"));
    }
  };


  const setField = (key) => (e) => setBForm((prev) => ({ ...prev, [key]: e.target.value }));

  return (
    <Page>
      <PageHeader
        as="h2"
        title={t("tools.business.title")}
        description={t("tools.business.description")}
        actions={
          <Button type="button" onClick={handleOpenAddModal}>
            <Plus aria-hidden="true" /> {t("tools.business.add")}
          </Button>
        }
      />

      <StatGrid>
        <StatCard label={t("tools.business.total_businesses")} value={metrics.totalBiz} icon={Building2} />
        <StatCard label={t("tools.business.contacts_in_businesses")} value={metrics.totalContactsLinked} icon={Users} />
        <StatCard label={t("tools.business.active_conversations")} value={metrics.activeBizConversations} icon={MessageSquare} />
        <StatCard label={t("tools.business.unread_incoming")} value={metrics.totalUnread} />
      </StatGrid>

      <Section flush>
        <Toolbar className="px-5 py-3 border-b border-line">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder={t("tools.business.search_placeholder")}
            className="w-72"
          />
          <p className="ml-auto text-[12.5px] text-ink-3 tabular-nums">
            {t("tools.business.count", { count: businessList.length })}
          </p>
        </Toolbar>

        {filteredBusinesses.length === 0 ? (
          search ? (
            <EmptyState
              icon={Building2}
              title={t("tools.business.no_match_title")}
              body={t("tools.business.no_match_body", { search })}
              action={<Button type="button" variant="outline" onClick={() => setSearch("")}>{t("tools.business.clear_search")}</Button>}
            />
          ) : (
            <EmptyState
              icon={Building2}
              title={t("tools.business.empty_title")}
              body={t("tools.business.empty_body")}
              action={<Button type="button" onClick={handleOpenAddModal}><Plus aria-hidden="true" /> {t("tools.business.add")}</Button>}
            />
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-[13px]">
              <thead className="border-b border-line">
                <tr>
                  <th className={th}>{t("tools.business.col_business")}</th>
                  <th className={th}>{t("tools.business.col_contacts")}</th>
                  <th className={th}>{t("tools.business.col_website_phone")}</th>
                  <th className={th}>{t("tools.business.col_latest_activity")}</th>
                  <th className={`${th} text-right`}>{t("tools.business.col_unread")}</th>
                  <th className="h-9 px-4"><span className="sr-only">{t("tools.business.col_actions")}</span></th>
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
                            const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("tools.business.contact");
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => onSelectContact?.(c)}
                                title={c.job_title ? `${cName} · ${c.job_title}` : t("tools.business.open_conversation_with", { name: cName })}
                                className="inline-flex h-6 max-w-[160px] items-center rounded-full border border-line-2 bg-surface-3 px-2 text-[12px] text-ink-2 transition-colors hover:border-primary/40 hover:text-ink"
                              >
                                <span className="truncate">{cName}</span>
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => setShowAddContactModal(b.name)}
                            aria-label={t("tools.business.add_contact_to", { name: b.name })}
                            className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[12px] font-medium text-blue-300 transition-colors hover:text-blue-400"
                          >
                            <Plus aria-hidden="true" className="h-3 w-3" /> {t("common:actions.add")}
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
                              {formatDate(b.lastMessage.timestamp, { month: "short", day: "numeric" })}
                            </p>
                            <p className="line-clamp-1 text-[12.5px] text-ink-2">“{b.lastMessage.text || t("tools.business.thread_active")}”</p>
                          </>
                        ) : (
                          <span className="text-[12.5px] text-ink-4">{t("tools.business.no_messages")}</span>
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
                            <MessageSquare aria-hidden="true" /> {t("tools.business.view_conversations")}
                          </Button>
                          {b.phone && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-ink-3 hover:text-ink"
                              aria-label={t("tools.business.call_named", { name: b.name })}
                              title={t("tools.business.call_business")}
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
                            aria-label={t("tools.business.edit_named", { name: b.name })}
                            title={t("tools.business.edit_business")}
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
                <Button type="button" variant="ghost" size="sm" onClick={() => setShown((n) => n + ROWS_STEP)}>{t("tools.business.show_more")}</Button>
              </div>
            )}
          </div>
        )}
        {!contactsComplete && (
          <p className="border-t border-line px-5 py-2.5 text-[12.5px] text-ink-3">
            {t("tools.business.partial_note")}
          </p>
        )}
      </Section>

      {/* ── Add / Edit Business ── */}
      <FormDialog
        open={showAddModal}
        onOpenChange={setShowAddModal}
        title={editingBusiness ? t("tools.business.edit_named", { name: editingBusiness.name }) : t("tools.business.add")}
        description={t("tools.business.dialog_description")}
        onSubmit={handleSaveBusiness}
        submitText={saving ? t("common:status.saving") : t("tools.business.save")}
        submitting={saving}
        size="lg"
      >
        <div className="space-y-4">
          <Field label={t("tools.business.field_name")} required>
            <Input
              required
              autoComplete="organization"
              value={bForm.name}
              onChange={setField("name")}
              placeholder={t("tools.business.name_placeholder")}
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t("tools.business.field_industry")}>
              <Input value={bForm.industry} onChange={setField("industry")} placeholder={t("tools.business.industry_placeholder")} autoComplete="off" />
            </Field>
            <Field label={t("tools.business.field_website")}>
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
            <Field label={t("tools.business.field_phone")}>
              <PhoneInput
                value={bForm.phone}
                onChange={(e) => setBForm((prev) => ({ ...prev, phone: e.target.value }))}
                size="sm"
              />
            </Field>
            <Field label={t("tools.business.field_email")}>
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

          <Field label={t("tools.business.field_address")}>
            <Input value={bForm.address} onChange={setField("address")} placeholder={t("tools.business.address_placeholder")} autoComplete="street-address" />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label={t("tools.business.field_city")}>
              <Input value={bForm.city} onChange={setField("city")} placeholder={t("tools.business.city_placeholder")} autoComplete="address-level2" />
            </Field>
            <Field label={t("tools.business.field_state")}>
              <Input value={bForm.state} onChange={setField("state")} placeholder="CA" autoComplete="address-level1" />
            </Field>
            <Field label={t("tools.business.field_postal_code")}>
              <Input value={bForm.postal_code} onChange={setField("postal_code")} placeholder="94103" autoComplete="postal-code" />
            </Field>
          </div>

          <fieldset>
            <legend className="mb-1.5 flex w-full items-center justify-between text-[12.5px] font-medium text-ink-2">
              <span>{t("tools.business.assign_contacts")}</span>
              <span className="text-[12px] font-normal text-ink-3 tabular-nums">{t("tools.business.selected", { count: bForm.selectedContactIds.length })}</span>
            </legend>
            {showPickSearch && (
              <SearchInput size="sm" className="mb-1.5" value={pickSearch} onChange={setPickSearch} placeholder={t("tools.business.search_contacts_placeholder")} aria-label={t("tools.business.search_contacts_assign")} />
            )}
            <div className="max-h-44 overflow-y-auto rounded-lg border border-line-2 bg-surface-1">
              {assignable.length === 0 ? (
                <p className="px-3 py-3 text-[12.5px] text-ink-3">
                  {contacts.length === 0 && contactsComplete ? t("tools.business.assign_none") : t("tools.business.assign_no_match")}
                </p>
              ) : (
                <div className="divide-y divide-line">
                  {assignable.map((c) => {
                    const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("tools.business.contact");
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
                          {c.company ? c.company : t("tools.business.unassigned")}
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
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("tools.business.link_title", { name: showAddContactModal })}</DialogTitle>
            <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{t("tools.business.link_description")}</DialogDescription>
          </div>
          {showPickSearch && (
            <div className="border-b border-line px-5 py-3">
              <SearchInput size="sm" value={pickSearch} onChange={setPickSearch} placeholder={t("tools.business.search_contacts_placeholder")} aria-label={t("tools.business.search_contacts_link")} />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {linkable.length === 0 ? (
              <EmptyState
                compact
                icon={Users}
                title={pickTerm || !contactsComplete ? t("tools.business.link_no_match_title") : t("tools.business.link_none_title")}
                body={pickTerm || !contactsComplete ? t("tools.business.link_no_match_body") : t("tools.business.link_none_body")}
              />
            ) : (
              linkable.map((c) => {
                const cName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("tools.business.contact");
                return (
                  <div
                    key={c.id}
                    className="flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-surface-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-ink">{cName}</p>
                      <p className="truncate text-[12px] text-ink-3 tabular-nums">{c.phone || c.email || t("tools.business.no_details")}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleLinkContactToBusiness(c.id, showAddContactModal)}
                    >
                      <Link2 aria-hidden="true" /> {t("tools.business.link_contact")}
                    </Button>
                  </div>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button type="button" variant="outline" onClick={() => setShowAddContactModal(null)}>{t("common:actions.cancel")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
