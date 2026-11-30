import { useState, useEffect } from "react";
import {
  UserSearch,
  Search,
  MapPin,
  Phone,
  Mail,
  Building2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  collection,
  query,
  where,
  limit,
  getDocs,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/app/kit";
import { toast } from "sonner";
import { forgetContactCount, searchContacts } from "@/lib/contactsData";
import { createContact, deleteContact } from "@/lib/contactsWrite";
import { countContactsWhere } from "@/lib/accountStats";

const PROSPECT_SOURCE = "Marketing Prospecting";
/** At most this many prospects are listed; above that the search box asks Firestore. */
const PROSPECTS_MAX = 1000;

export default function MarketingProspectingView({ accountId }) {
  const [prospects, setProspects] = useState([]);
  const [total, setTotal] = useState(null); // how many there are when not all are listed
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);

  // Form State
  const [newName, setNewName] = useState("");
  const [newCompany, setNewCompany] = useState("");
  const [newCategory, setNewCategory] = useState("Technology & SaaS");
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newCity, setNewCity] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    loadProspects();
  }, [accountId]);

  const loadProspects = async () => {
    setLoading(true);
    try {
      if (accountOnVps(accountId)) {
        // VPS: the contacts list filtered by source (first page + total)
        const r = await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query: { source: PROSPECT_SOURCE, limit: PROSPECTS_MAX, total: "1" } });
        setTotal(r.nextCursor ? r.total ?? null : null);
        setProspects(r.contacts || []);
        return;
      }
      const q = query(
        collection(db, "Contact"),
        where("sub_account_id", "==", accountId),
        where("source", "==", PROSPECT_SOURCE),
        limit(PROSPECTS_MAX + 1)
      );
      const snap = await getDocs(q);
      const more = snap.docs.length > PROSPECTS_MAX;
      setTotal(more ? await countContactsWhere(accountId, where("source", "==", PROSPECT_SOURCE)).catch(() => snap.docs.length) : null);
      setProspects(snap.docs.slice(0, PROSPECTS_MAX).map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Error loading prospects:", err);
    } finally {
      setLoading(false);
    }
  };

  // Not every prospect is listed: what is typed is also looked up in Firestore and joins the list.
  useEffect(() => {
    const term = searchQuery.trim();
    if (total === null || term.length < 2) return undefined;
    let off = false;
    const timer = setTimeout(() => {
      searchContacts(accountId, term, { max: 100 })
        .then((list) => {
          if (off) return;
          setProspects((prev) => {
            const have = new Set(prev.map((p) => p.id));
            const added = list.filter((c) => c.source === PROSPECT_SOURCE && !have.has(c.id));
            return added.length ? [...prev, ...added] : prev;
          });
        })
        .catch((err) => console.warn("Prospect search failed:", err?.code || err?.message));
    }, 300);
    return () => { off = true; clearTimeout(timer); };
  }, [accountId, searchQuery, total]);

  const handleAddProspect = async (e) => {
    e.preventDefault();
    if (!newName.trim() && !newCompany.trim()) {
      toast.error("Please enter a contact name or company name");
      return;
    }
    setSubmitting(true);
    try {
      const fullName = newName.trim() || newCompany.trim();
      const parts = fullName.split(" ");
      const firstName = parts[0] || "";
      const lastName = parts.slice(1).join(" ") || "";

      const newContact = {
        sub_account_id: accountId,
        full_name: fullName,
        first_name: firstName,
        last_name: lastName,
        company: newCompany.trim() || fullName,
        email: newEmail.trim() || "",
        phone: newPhone.trim() || "",
        city: newCity.trim() || "",
        category: newCategory,
        tags: ["prospect", newCategory.toLowerCase().replace(/\s+/g, "-")],
        source: PROSPECT_SOURCE,
        status: "lead",
        created_at: new Date().toISOString(),
        // Every contact list sorts by created_date.
        created_date: new Date().toISOString(),
      };

      const docRef = await createContact(accountId, newContact);
      forgetContactCount(accountId);
      setProspects((prev) => [{ id: docRef.id, ...newContact }, ...prev]);
      toast.success("Prospect added directly to Contacts");
      setNewName("");
      setNewCompany("");
      setNewPhone("");
      setNewEmail("");
      setNewCity("");
      setShowAddModal(false);
    } catch (err) {
      console.error("Failed to add prospect:", err);
      toast.error("Could not add prospect");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProspect = async (id) => {
    try {
      await deleteContact(accountId, id);
      setProspects((prev) => prev.filter((p) => p.id !== id));
      toast.success("Prospect removed from CRM");
    } catch (err) {
      console.error(err);
      toast.error("Could not remove prospect");
    }
  };

  const filtered = prospects.filter((p) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (p.full_name || "").toLowerCase().includes(q) ||
      (p.company || "").toLowerCase().includes(q) ||
      (p.email || "").toLowerCase().includes(q) ||
      (p.phone || "").toLowerCase().includes(q) ||
      (p.city || "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[72ch] text-[13px] text-ink-3">Add prospective business leads by hand; each one is saved straight into Contacts so you can follow up. There is no lead database or email verification behind this screen</p>
        <Button
          onClick={() => setShowAddModal(true)}
          size="sm"
        >
          <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Prospect
        </Button>
      </div>

      {/* Prospecting List Card */}
      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">Discovered Prospects</h2>
            <p className="text-xs text-ink-3">
              {total !== null
                ? `${total.toLocaleString()} leads in prospecting queue · ${PROSPECTS_MAX.toLocaleString()} listed, search to find the others`
                : `${prospects.length} leads in prospecting queue`}
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search aria-hidden="true" className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-4" />
            <input
              type="text"
              placeholder="Search by company, name, city…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <p className="py-10 text-center text-[13px] text-ink-3">Loading prospects…</p>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={UserSearch}
              title="No prospects yet"
              body="Add a business lead by hand. Each one is saved to Contacts so you can follow up."
              action={
                <Button size="sm" variant="outline" onClick={() => setShowAddModal(true)}>
                  <Plus aria-hidden="true" /> Add Prospect
                </Button>
              }
            />
          ) : (
            <table className="w-full text-left text-[13px] [&_th:first-child]:pl-5 [&_td:first-child]:pl-5 [&_th:last-child]:pr-5 [&_td:last-child]:pr-5">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th scope="col" className="h-9 px-3 font-medium">Prospect / Company</th>
                  <th scope="col" className="h-9 px-3 font-medium">Category</th>
                  <th scope="col" className="h-9 px-3 font-medium">Location</th>
                  <th scope="col" className="h-9 px-3 font-medium">Phone</th>
                  <th scope="col" className="h-9 px-3 font-medium">Email</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.map((pros) => (
                  <tr key={pros.id} className="hover:bg-surface-2 transition-colors">
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-ink">{pros.full_name || pros.company}</p>
                      {pros.company && pros.full_name !== pros.company && (
                        <p className="text-[12px] text-ink-3 flex items-center gap-1">
                          <Building2 aria-hidden="true" className="w-3 h-3" /> {pros.company}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-surface-3 text-ink-3">
                        {pros.category || "General"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">
                      {pros.city ? (
                        <span className="flex items-center gap-1">
                          <MapPin aria-hidden="true" className="w-3 h-3 text-ink-3" /> {pros.city}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-ink-3 whitespace-nowrap">
                      {pros.phone ? (
                        <span className="flex items-center gap-1">
                          <Phone aria-hidden="true" className="w-3 h-3" /> {pros.phone}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">
                      {pros.email ? (
                        <span className="flex items-center gap-1">
                          <Mail aria-hidden="true" className="w-3 h-3" /> {pros.email}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button aria-label="Remove Prospect"
                        type="button"
                        onClick={() => handleDeleteProspect(pros.id)}
                        className="p-1.5 text-ink-3 hover:text-destructive rounded-lg transition-colors"
                        title="Remove Prospect"
                      >
                        <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Add Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-md rounded-xl p-6 border border-line animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">Add Business Prospect</h3>
              <button aria-label="Close"
                onClick={() => setShowAddModal(false)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddProspect} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Company / Organization</label>
                <input
                  type="text"
                  required
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. Acme Corporation"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Contact Name (Optional)</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. John Doe (Decision Maker)"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Industry / Category</label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <option value="Technology & SaaS">Technology & SaaS</option>
                  <option value="Real Estate & Property">Real Estate & Property</option>
                  <option value="Healthcare & Dental">Healthcare & Dental</option>
                  <option value="Home Services & Construction">Home Services & Construction</option>
                  <option value="Finance & Insurance">Finance & Insurance</option>
                  <option value="Retail & E-commerce">Retail & E-commerce</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Email</label>
                  <input spellCheck={false}
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                    placeholder="contact@company.com"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Phone</label>
                  <input
                    type="tel"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                    placeholder="+1 555-0100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Location / City</label>
                <input
                  type="text"
                  value={newCity}
                  onChange={(e) => setNewCity(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. New York, NY"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-line">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={submitting} className="rounded-xl">
                  {submitting ? "Saving…" : "Save to Contacts"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
