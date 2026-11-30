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
  limit,
  getDocs,
  doc,
  getDoc,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { scopedList } from "@/lib/accountDocs";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { storeAdd, storeDelete, storeUpdate } from "@/lib/accountStore";
import { useAuth } from "@/lib/AuthContext";
import { currencyFor, formatMoney, isRestrictedUser } from "@/lib/pipelineOps";
import { loadAccountDeals } from "@/components/pipeline/forecast/dealReads";
import { getContactsByIds } from "@/lib/contactsData";
import { countContactsWhere } from "@/lib/accountStats";
import { chunk, inBatches } from "@/lib/accountStatsModel";
import { Button } from "@/components/ui/button";
import { EmptyState, StatCard, StatGrid } from "@/components/app/kit";
import { toast } from "sonner";

/** Up to this many referred contacts are read; above that only the ones with a won opportunity. */
const REFERRED_MAX = 2000;

const rateOf = (aff) => (Number(String(aff.commissionRate ?? "20").replace(/[^0-9.]/g, "")) || 0) / 100;

/**
 * Referrals, sales and earnings are derived from real data, never from typed-in numbers:
 *  - referrals  = contacts credited to the affiliate's code (Contact.referred_by, set by the inbound webhook
 *                 / forms when the post carries ref=CODE)
 *  - sales      = value of WON opportunities belonging to those contacts
 *  - earnings   = sales x commission rate
 * Staff limited to "only assigned data" can only read the deals they own or follow, so their sales figures cover
 * those deals only (`partialSales`).
 */
async function withLiveStats(list, accountId, user = null) {
  try {
    const codes = Array.from(new Set(list.map((a) => a.code).filter(Boolean)));
    const onVps = accountOnVps(accountId);
    // VPS: one read of the referral counts + the referred contacts (server/src/records/marketingExtras.js)
    const vps = onVps && codes.length
      ? await vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/contacts/referrals`, { query: { codes: codes.join(",") } })
      : null;
    // Referrals are counted by Firestore; the referred contacts themselves are only read when there are few.
    const counts = onVps ? codes.map((c) => Number(vps?.counts?.[c]) || 0) : await inBatches(codes, 8, (code) => countContactsWhere(accountId, where("referred_by", "==", code)));
    const referrals = Object.fromEntries(codes.map((code, i) => [code, counts[i]]));
    const fewReferrals = counts.reduce((a, b) => a + b, 0) <= REFERRED_MAX;
    const codeOf = new Map(); // contact id -> the code it came with
    if (onVps) (vps?.contacts || []).forEach((c) => codeOf.set(c.id, c.referred_by));
    if (fewReferrals && !onVps) {
      for (const part of chunk(codes, 30)) {
        const snap = await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), where("referred_by", "in", part), limit(REFERRED_MAX)));
        snap.docs.forEach((d) => codeOf.set(d.id, d.data().referred_by));
      }
    }
    const won = await loadAccountDeals(user, accountId, [["status", "won"]]);
    const partialSales = Boolean(user?.uid) && isRestrictedUser(user, accountId);
    if (!fewReferrals) {
      const buyers = await getContactsByIds(accountId, won.map((v) => v.contact_id));
      buyers.forEach((c) => { if (c.referred_by) codeOf.set(c.id, c.referred_by); });
    }
    const salesByCode = {};
    won.forEach((v) => {
      const code = codeOf.get(v.contact_id);
      if (code) salesByCode[code] = (salesByCode[code] || 0) + (Number(v.value) || 0);
    });
    return list.map((a) => {
      const sales = salesByCode[a.code] || 0;
      return { ...a, referrals: referrals[a.code] || 0, salesGenerated: sales, earnings: Math.round(sales * rateOf(a) * 100) / 100, partialSales };
    });
  } catch (err) {
    console.error("Could not compute affiliate statistics:", err);
    return list.map((a) => ({ ...a, referrals: 0, salesGenerated: 0, earnings: 0, statsError: true }));
  }
}

export default function AffiliateManagerView({ accountId }) {
  const { user } = useAuth() || {};
  const [affiliates, setAffiliates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  // Sales and commissions come from opportunity values, which are in the sub-account's currency (was a hard-coded "$").
  const [currency, setCurrency] = useState(() => currencyFor(null));
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    getDoc(doc(db, "SubAccount", accountId))
      .then((snap) => { if (alive) setCurrency(currencyFor(snap.exists() ? snap.data() : null)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [accountId]);
  const money = (v) => formatMoney(Number(v) || 0, currency);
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
      // Firestore, or the VPS (account records) for a sub-account on the VPS
      const listed = await scopedList("Affiliate", accountId);
      const list = listed;
      setAffiliates(await withLiveStats(list, accountId, user));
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
      const docRef = await storeAdd("Affiliate", accountId, newAff);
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
      await storeDelete("Affiliate", accountId, id);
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
      await storeUpdate("Affiliate", accountId, aff.id, { status: nextStatus });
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
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[72ch] text-[13px] text-ink-3">Give each partner a referral code. Leads that arrive with it are credited to them; sales and commission come from won opportunities.</p>
        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowHow(true)}
          >
            <ArrowUpRight aria-hidden="true" className="w-3.5 h-3.5" /> How Referrals Work
          </Button>
          <Button
            onClick={() => setShowAddModal(true)}
            size="sm"
          >
            <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Affiliate
          </Button>
        </div>
      </div>

      {/* Real KPI Cards */}
      <StatGrid>
        <StatCard label="Active Affiliates" icon={Users} value={totalAffiliates} />
        <StatCard label="Total Referrals" icon={Handshake} value={totalReferrals} />
        <StatCard label="Sales Generated" icon={DollarSign} value={money(totalSales)} hint={affiliates.some((a) => a.partialSales) ? "From opportunities you own or follow" : undefined} />
        <StatCard label="Commission Payouts" icon={DollarSign} value={money(totalEarnings)} />
      </StatGrid>

      {/* Affiliates List */}
      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[14px] font-semibold text-ink">Affiliate Partners</h2>
          <div className="relative w-full sm:w-64">
            <Search aria-hidden="true" className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-4" />
            <input
              type="text"
              placeholder="Search by name, email, or code…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
        </div>

        {/* Table / Empty State */}
        <div className="overflow-x-auto">
          {loading ? (
            <p className="py-10 text-center text-[13px] text-ink-3">Loading affiliates…</p>
          ) : filteredAffiliates.length === 0 ? (
            <EmptyState
              icon={Handshake}
              title="No affiliates yet"
              body="Add a partner and share their code. Leads sent with ref=CODE are credited to them."
              action={
                <Button size="sm" variant="outline" onClick={() => setShowAddModal(true)}>
                  <Plus aria-hidden="true" /> Add Affiliate
                </Button>
              }
            />
          ) : (
            <table className="w-full text-left text-[13px] [&_th:first-child]:pl-5 [&_td:first-child]:pl-5 [&_th:last-child]:pr-5 [&_td:last-child]:pr-5">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th scope="col" className="h-9 px-3 font-medium">Partner</th>
                  <th scope="col" className="h-9 px-3 font-medium">Promo Code</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Referrals</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Sales Volume</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Commissions</th>
                  <th scope="col" className="h-9 px-3 font-medium">Commission Rate</th>
                  <th scope="col" className="h-9 px-3 font-medium">Status</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredAffiliates.map((aff) => (
                  <tr key={aff.id} className="hover:bg-surface-2 transition-colors">
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-ink">{aff.name}</p>
                      <p className="text-[12px] text-ink-3 flex items-center gap-1">
                        <Mail aria-hidden="true" className="w-3 h-3" /> {aff.email}
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => handleCopyCode(aff.code)}
                        className="inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded-lg bg-surface-3 hover:bg-surface-2 text-ink transition-colors font-semibold"
                        title="Click to copy promo code"
                      >
                        {aff.code}
                        {copiedCode === aff.code ? (
                          <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy aria-hidden="true" className="w-3 h-3 text-ink-3" />
                        )}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-ink whitespace-nowrap">
                      {aff.referrals || 0}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-emerald-400 whitespace-nowrap">
                      {money(aff.salesGenerated)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-ink whitespace-nowrap">
                      {money(aff.earnings)}
                    </td>
                    <td className="px-3 py-2.5 text-ink-3">
                      {aff.commissionRate || "20%"}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${
                          aff.status === "active"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-surface-3 text-ink-3"
                        }`}
                      >
                        {aff.status || "active"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleToggleStatus(aff)}
                          className="h-7 px-2 text-[11px]"
                        >
                          {aff.status === "active" ? "Pause" : "Activate"}
                        </Button>
                        <button aria-label="Remove Affiliate"
                          type="button"
                          onClick={() => handleDeleteAffiliate(aff.id)}
                          className="p-1.5 text-ink-3 hover:text-destructive rounded-lg transition-colors"
                          title="Remove Affiliate"
                        >
                          <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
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
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-md rounded-xl p-6 border border-line animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">Add Affiliate Partner</h3>
              <button aria-label="Close"
                onClick={() => setShowAddModal(false)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateAffiliate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. Alex Morgan"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Email Address</label>
                <input spellCheck={false}
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="alex@partners.com"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Custom Promo Code (Optional)</label>
                <input
                  type="text"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas font-mono focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 uppercase"
                  placeholder="e.g. ALEX20 (auto-generated if empty)"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Commission Rate</label>
                <select
                  value={newCommission}
                  onChange={(e) => setNewCommission(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <option value="10%">10% Revenue Share</option>
                  <option value="15%">15% Revenue Share</option>
                  <option value="20%">20% Revenue Share (Standard)</option>
                  <option value="25%">25% Revenue Share</option>
                  <option value="30%">30% Revenue Share (VIP)</option>
                </select>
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
                  {submitting ? "Adding…" : "Add Affiliate"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {showHow && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
          <div className="bg-surface-1 w-full max-w-lg rounded-xl p-5 border border-line space-y-3 text-sm">
            <h3 className="text-[15px] font-semibold text-ink">How referrals are tracked</h3>
            <p className="text-ink-3">A lead is credited to an affiliate when it is created through an <strong>Inbound webhook</strong> (Automation → trigger “Inbound webhook”) and the posted data includes the affiliate's code as <code>ref</code>, <code>affiliate_code</code> or <code>referral_code</code>:</p>
            <pre className="bg-surface-3 rounded-lg p-3 text-xs overflow-x-auto">{`{"first_name":"Asha","email":"asha@example.com","ref":"PRIYA10"}`}</pre>
            <ul className="list-disc pl-5 text-ink-3 space-y-1">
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
