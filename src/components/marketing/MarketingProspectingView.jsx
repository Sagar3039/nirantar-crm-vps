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
  getDocs,
  addDoc,
  deleteDoc,
  doc,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export default function MarketingProspectingView({ accountId }) {
  const [prospects, setProspects] = useState([]);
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
      const q = query(
        collection(db, "Contact"),
        where("sub_account_id", "==", accountId),
        where("source", "==", "Marketing Prospecting")
      );
      const snap = await getDocs(q);
      setProspects(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Error loading prospects:", err);
    } finally {
      setLoading(false);
    }
  };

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
        source: "Marketing Prospecting",
        status: "lead",
        created_at: new Date().toISOString(),
      };

      const docRef = await addDoc(collection(db, "Contact"), newContact);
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
      await deleteDoc(doc(db, "Contact", id));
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
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
            <UserSearch className="w-4 h-4 text-primary" /> B2B Prospecting & Lead Discovery
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Add prospective business leads by hand; each one is saved straight into Contacts so you can follow up. There is no lead database or email verification behind this screen
          </p>
        </div>
        <Button
          onClick={() => setShowAddModal(true)}
          size="sm"
          className="rounded-xl text-xs font-medium gap-1.5 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" /> Add Prospect
        </Button>
      </div>

      {/* Prospecting List Card */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Discovered Prospects</h3>
            <p className="text-xs text-muted-foreground">{prospects.length} leads in prospecting queue</p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search by company, name, city..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full text-xs bg-background border border-border rounded-xl pl-9 pr-3 py-1.5 focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
            />
          </div>
        </div>

        <div className="overflow-x-auto pt-1">
          {loading ? (
            <p className="text-center py-10 text-xs text-muted-foreground">Loading prospects...</p>
          ) : filtered.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground space-y-2">
              <UserSearch className="w-8 h-8 mx-auto opacity-30" />
              <p className="text-sm font-medium">No prospecting leads saved yet</p>
              <p className="text-xs max-w-sm mx-auto">
                Add prospective leads to qualify them and start outreach. Contact details are what you type in - nothing is looked up or verified automatically.
              </p>
              <Button
                size="sm"
                onClick={() => setShowAddModal(true)}
                className="rounded-xl text-xs mt-2"
              >
                <Plus className="w-3.5 h-3.5 mr-1" /> Add your first prospect
              </Button>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground font-medium">
                  <th className="pb-3 pl-1">Prospect / Company</th>
                  <th className="pb-3">Category</th>
                  <th className="pb-3">Location</th>
                  <th className="pb-3">Phone</th>
                  <th className="pb-3">Email</th>
                  <th className="pb-3 text-right pr-1">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filtered.map((pros) => (
                  <tr key={pros.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 pl-1">
                      <p className="font-semibold text-foreground">{pros.full_name || pros.company}</p>
                      {pros.company && pros.full_name !== pros.company && (
                        <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                          <Building2 className="w-3 h-3" /> {pros.company}
                        </p>
                      )}
                    </td>
                    <td className="py-3">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-muted text-muted-foreground">
                        {pros.category || "General"}
                      </span>
                    </td>
                    <td className="py-3 text-muted-foreground whitespace-nowrap">
                      {pros.city ? (
                        <span className="flex items-center gap-1">
                          <MapPin className="w-3 h-3 text-muted-foreground" /> {pros.city}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="py-3 font-mono text-muted-foreground whitespace-nowrap">
                      {pros.phone ? (
                        <span className="flex items-center gap-1">
                          <Phone className="w-3 h-3" /> {pros.phone}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="py-3 text-muted-foreground whitespace-nowrap">
                      {pros.email ? (
                        <span className="flex items-center gap-1">
                          <Mail className="w-3 h-3" /> {pros.email}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="py-3 text-right pr-1">
                      <button
                        type="button"
                        onClick={() => handleDeleteProspect(pros.id)}
                        className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg transition-colors"
                        title="Remove Prospect"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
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
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground">Add Business Prospect</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddProspect} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Company / Organization</label>
                <input
                  type="text"
                  required
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. Acme Corporation"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Contact Name (Optional)</label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. John Doe (Decision Maker)"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Industry / Category</label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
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
                  <label className="block text-xs font-medium text-foreground mb-1">Email</label>
                  <input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                    placeholder="contact@company.com"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Phone</label>
                  <input
                    type="tel"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                    placeholder="+1 555-0100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Location / City</label>
                <input
                  type="text"
                  value={newCity}
                  onChange={(e) => setNewCity(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. New York, NY"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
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
                  {submitting ? "Saving..." : "Save to Contacts"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
