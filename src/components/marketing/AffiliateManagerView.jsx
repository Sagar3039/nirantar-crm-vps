import { useState, useEffect } from "react";
import {
  Handshake,
  DollarSign,
  Users,
  Copy,
  Check,
  Plus,
  ArrowUpRight,
  Search,
  X,
  Mail,
  Trash2,
} from "lucide-react";
import {
  collection,
  query,
  where,
  getDocs,
  addDoc,
  deleteDoc,
  updateDoc,
  doc,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

const rateOf = (aff) => (Number(String(aff.commissionRate ?? "20").replace(/[^0-9.]/g, "")) || 0) / 100;

/**
 * Referrals, sales and earnings are derived from real data, never from typed-in numbers:
 *  - referrals  = contacts credited to the affiliate's code (Contact.referred_by, set by the inbound webhook
 *                 / forms when the post carries ref=CODE)
 *  - sales      = value of WON opportunities belonging to those contacts
 *  - earnings   = sales x commission rate
 */
async function withLiveStats(list, accountId) {
  try {
    const codes = Array.from(new Set(list.map((a) => a.code).filter(Boolean)));
    const contactsByCode = {};
    for (let i = 0; i < codes.length; i += 30) {
      const snap = await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), where("referred_by", "in", codes.slice(i, i + 30))));
      snap.docs.forEach((d) => { (contactsByCode[d.data().referred_by] ||= []).push(d.id); });
    }
    const won = await getDocs(query(collection(db, "Deal"), where("sub_account_id", "==", accountId), where("status", "==", "won")));
    const wonByContact = {};
    won.docs.forEach((d) => { const v = d.data(); wonByContact[v.contact_id] = (wonByContact[v.contact_id] || 0) + (Number(v.value) || 0); });
    return list.map((a) => {
      const ids = contactsByCode[a.code] || [];
      const sales = ids.reduce((n, id) => n + (wonByContact[id] || 0), 0);
      return { ...a, referrals: ids.length, salesGenerated: sales, earnings: Math.round(sales * rateOf(a) * 100) / 100 };
    });
  } catch (err) {
    console.error("Could not compute affiliate statistics:", err);
    return list.map((a) => ({ ...a, referrals: 0, salesGenerated: 0, earnings: 0, statsError: true }));
  }
}

export default function AffiliateManagerView({ accountId }) {
  const [affiliates, setAffiliates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedCode, setCopiedCode] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);

  // Form State
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newCommission, setNewCommission] = useState("20%");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    loadAffiliates();
  }, [accountId]);

  const loadAffiliates = async () => {
    setLoading(true);
    try {
      const q = query(
        collection(db, "Affiliate"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setAffiliates(await withLiveStats(list, accountId));
    } catch (err) {
      console.error("Error loading affiliates:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateAffiliate = async (e) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) {
      toast.error("Please enter a name and email");
      return;
    }
    const cleanCode = (newCode.trim() || newName.trim().replace(/\s+/g, "").toUpperCase().slice(0, 8)).toUpperCase();
    setSubmitting(true);
    try {
      const newAff = {
        sub_account_id: accountId,
        name: newName.trim(),
        email: newEmail.trim(),
        code: cleanCode,
        commissionRate: newCommission,
        referrals: 0,
        salesGenerated: 0,
        earnings: 0,
        status: "active",
        created_at: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, "Affiliate"), newAff);
      setAffiliates((prev) => [{ id: docRef.id, ...newAff }, ...prev]);
      toast.success("Affiliate partner added successfully");
      setNewName("");
      setNewEmail("");
      setNewCode("");
      setShowAddModal(false);
    } catch (err) {
      console.error("Failed to add affiliate:", err);
      toast.error("Could not add affiliate");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteAffiliate = async (id) => {
    try {
      await deleteDoc(doc(db, "Affiliate", id));
      setAffiliates((prev) => prev.filter((a) => a.id !== id));
      toast.success("Affiliate removed");
    } catch (err) {
      console.error(err);
      toast.error("Could not remove affiliate");
    }
  };

  const handleToggleStatus = async (aff) => {
    const nextStatus = aff.status === "active" ? "paused" : "active";
    try {
      await updateDoc(doc(db, "Affiliate", aff.id), { status: nextStatus });
      setAffiliates((prev) =>
        prev.map((a) => (a.id === aff.id ? { ...a, status: nextStatus } : a))
      );
      toast.success(`Affiliate status updated to ${nextStatus}`);
    } catch (err) {
      console.error(err);
      toast.error("Could not update affiliate status");
    }
  };

  const handleCopyCode = (code) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    toast.success(`Copied code "${code}" to clipboard`);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  const [showHow, setShowHow] = useState(false);

  // Real KPI Aggregates
  const totalAffiliates = affiliates.length;
  const totalReferrals = affiliates.reduce((sum, a) => sum + (Number(a.referrals) || 0), 0);
  const totalSales = affiliates.reduce((sum, a) => sum + (Number(a.salesGenerated) || 0), 0);
  const totalEarnings = affiliates.reduce((sum, a) => sum + (Number(a.earnings) || 0), 0);

  const filteredAffiliates = affiliates.filter((a) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (
      (a.name || "").toLowerCase().includes(q) ||
      (a.email || "").toLowerCase().includes(q) ||
      (a.code || "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
            <Handshake className="w-4 h-4 text-primary" /> Affiliate Manager
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Give partners a referral code. Leads that arrive with that code are credited to them; sales and commission come from won opportunities
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowHow(true)}
            className="rounded-xl text-xs gap-1.5"
          >
            <ArrowUpRight className="w-3.5 h-3.5" /> How referrals are tracked
          </Button>
          <Button
            onClick={() => setShowAddModal(true)}
            size="sm"
            className="rounded-xl text-xs gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Add Affiliate
          </Button>
        </div>
      </div>

      {/* Real KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-blue-600" /> Active Affiliates
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{totalAffiliates}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Handshake className="w-3.5 h-3.5 text-indigo-600" /> Total Referrals
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{totalReferrals}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <DollarSign className="w-3.5 h-3.5 text-emerald-600" /> Sales Generated
          </p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">${totalSales.toLocaleString()}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <DollarSign className="w-3.5 h-3.5 text-amber-600" /> Commission Payouts
          </p>
          <p className="text-2xl font-bold text-amber-600 mt-1">${totalEarnings.toLocaleString()}</p>
        </div>
      </div>

      {/* Affiliates List */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">Affiliate Partners</h3>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search by name, email, or code..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full text-xs bg-background border border-border rounded-xl pl-9 pr-3 py-1.5 focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
            />
          </div>
        </div>

        {/* Table / Empty State */}
        <div className="overflow-x-auto pt-1">
          {loading ? (
            <p className="text-center py-10 text-xs text-muted-foreground">Loading affiliates...</p>
          ) : filteredAffiliates.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground space-y-2">
              <Handshake className="w-8 h-8 mx-auto opacity-30" />
              <p className="text-sm font-medium">No affiliates registered yet</p>
              <p className="text-xs max-w-sm mx-auto">
                Add a partner and give them their code. Referrals are counted when a lead is sent with ref=CODE (see “How referrals are tracked”).
              </p>
              <Button
                size="sm"
                onClick={() => setShowAddModal(true)}
                className="rounded-xl text-xs mt-2"
              >
                <Plus className="w-3.5 h-3.5 mr-1" /> Add your first affiliate
              </Button>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground font-medium">
                  <th className="pb-3 pl-1">Partner</th>
                  <th className="pb-3">Promo Code</th>
                  <th className="pb-3 text-right">Referrals</th>
                  <th className="pb-3 text-right">Sales Volume</th>
                  <th className="pb-3 text-right">Commissions</th>
                  <th className="pb-3">Commission Rate</th>
                  <th className="pb-3">Status</th>
                  <th className="pb-3 text-right pr-1">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredAffiliates.map((aff) => (
                  <tr key={aff.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 pl-1">
                      <p className="font-semibold text-foreground">{aff.name}</p>
                      <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <Mail className="w-3 h-3" /> {aff.email}
                      </p>
                    </td>
                    <td className="py-3">
                      <button
                        type="button"
                        onClick={() => handleCopyCode(aff.code)}
                        className="inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded-lg bg-muted hover:bg-muted/80 text-foreground transition-colors font-bold"
                        title="Click to copy promo code"
                      >
                        {aff.code}
                        {copiedCode === aff.code ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3 text-muted-foreground" />
                        )}
                      </button>
                    </td>
                    <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                      {aff.referrals || 0}
                    </td>
                    <td className="py-3 text-right font-semibold text-emerald-600 whitespace-nowrap">
                      ${Number(aff.salesGenerated || 0).toLocaleString()}
                    </td>
                    <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                      ${Number(aff.earnings || 0).toLocaleString()}
                    </td>
                    <td className="py-3 text-muted-foreground">
                      {aff.commissionRate || "20%"}
                    </td>
                    <td className="py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          aff.status === "active"
                            ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {aff.status || "active"}
                      </span>
                    </td>
                    <td className="py-3 text-right pr-1">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleToggleStatus(aff)}
                          className="h-7 px-2 text-[11px]"
                        >
                          {aff.status === "active" ? "Pause" : "Activate"}
                        </Button>
                        <button
                          type="button"
                          onClick={() => handleDeleteAffiliate(aff.id)}
                          className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg transition-colors"
                          title="Remove Affiliate"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Add Affiliate Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground">Add Affiliate Partner</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateAffiliate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. Alex Morgan"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="alex@partners.com"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Custom Promo Code (Optional)</label>
                <input
                  type="text"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background font-mono focus:outline-hidden focus:ring-2 focus:ring-primary/50 uppercase"
                  placeholder="e.g. ALEX20 (auto-generated if empty)"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Commission Rate</label>
                <select
                  value={newCommission}
                  onChange={(e) => setNewCommission(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                >
                  <option value="10%">10% Revenue Share</option>
                  <option value="15%">15% Revenue Share</option>
                  <option value="20%">20% Revenue Share (Standard)</option>
                  <option value="25%">25% Revenue Share</option>
                  <option value="30%">30% Revenue Share (VIP)</option>
                </select>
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
                  {submitting ? "Adding..." : "Add Affiliate"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {showHow && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
          <div className="bg-card w-full max-w-lg rounded-2xl p-5 shadow-xl border border-border space-y-3 text-sm">
            <h3 className="text-base font-semibold text-foreground">How referrals are tracked</h3>
            <p className="text-muted-foreground">A lead is credited to an affiliate when it is created through an <strong>Inbound webhook</strong> (Automation → trigger “Inbound webhook”) and the posted data includes the affiliate's code as <code>ref</code>, <code>affiliate_code</code> or <code>referral_code</code>:</p>
            <pre className="bg-muted rounded-lg p-3 text-xs overflow-x-auto">{`{"first_name":"Asha","email":"asha@example.com","ref":"PRIYA10"}`}</pre>
            <ul className="list-disc pl-5 text-muted-foreground space-y-1">
              <li>Only codes of <em>active</em> affiliates in this sub-account count; the first referrer keeps the credit.</li>
              <li><strong>Sales</strong> = value of Won opportunities of the referred contacts. <strong>Earnings</strong> = sales × the commission rate.</li>
              <li>Paying commissions out is done outside the CRM.</li>
            </ul>
            <div className="text-right"><Button size="sm" variant="outline" className="rounded-xl" onClick={() => setShowHow(false)}>Close</Button></div>
          </div>
        </div>
      )}
    </div>
  );
}
