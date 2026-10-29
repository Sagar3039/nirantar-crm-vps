import { useState, useEffect } from "react";
import {
  Target,
  DollarSign,
  TrendingUp,
  MousePointerClick,
  Eye,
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
  updateDoc,
  doc,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export default function AdManagerView({ accountId }) {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [platformFilter, setPlatformFilter] = useState("all");
  const [showAddModal, setShowAddModal] = useState(false);
  const [editing, setEditing] = useState(null); // campaign whose results are being updated
  const [results, setResults] = useState({ spend: "", impressions: "", clicks: "", conversions: "", revenue: "" });

  // Form State
  const [newName, setNewName] = useState("");
  const [newPlatform, setNewPlatform] = useState("Google Ads");
  const [newDailyBudget, setNewDailyBudget] = useState("");
  const [newSpend, setNewSpend] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    loadCampaigns();
  }, [accountId]);

  const loadCampaigns = async () => {
    setLoading(true);
    try {
      const q = query(
        collection(db, "AdCampaign"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      setCampaigns(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error("Error loading ad campaigns:", err);
    } finally {
      setLoading(false);
    }
  };

  const openResults = (camp) => {
    setResults({ spend: camp.spend ?? 0, impressions: camp.impressions ?? 0, clicks: camp.clicks ?? 0, conversions: camp.conversions ?? 0, revenue: camp.revenue ?? 0 });
    setEditing(camp);
  };

  const saveResults = async (e) => {
    e.preventDefault();
    const n = (v) => Math.max(0, Number(v) || 0);
    const next = { spend: n(results.spend), impressions: Math.round(n(results.impressions)), clicks: Math.round(n(results.clicks)), conversions: Math.round(n(results.conversions)), revenue: n(results.revenue) };
    if (next.clicks > next.impressions && next.impressions > 0) { toast.error("Clicks cannot be higher than impressions."); return; }
    next.ctr = next.impressions > 0 ? Number(((next.clicks / next.impressions) * 100).toFixed(2)) : 0;
    next.roas = next.spend > 0 && next.revenue > 0 ? Number((next.revenue / next.spend).toFixed(2)) : 0;
    try {
      await updateDoc(doc(db, "AdCampaign", editing.id), { ...next, results_updated_at: new Date().toISOString() });
      setCampaigns((prev) => prev.map((c) => (c.id === editing.id ? { ...c, ...next } : c)));
      setEditing(null);
      toast.success("Results updated");
    } catch (err) {
      console.error(err);
      toast.error("Could not save the results");
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim()) {
      toast.error("Please enter a campaign name");
      return;
    }
    setSubmitting(true);
    try {
      const newCamp = {
        sub_account_id: accountId,
        name: newName.trim(),
        platform: newPlatform,
        budgetDaily: Number(newDailyBudget) || 0,
        spend: Number(newSpend) || 0,
        impressions: 0,
        clicks: 0,
        ctr: 0,
        conversions: 0,
        roas: 0,
        status: "active",
        created_at: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, "AdCampaign"), newCamp);
      setCampaigns((prev) => [{ id: docRef.id, ...newCamp }, ...prev]);
      toast.success("Ad campaign tracked successfully");
      setNewName("");
      setNewDailyBudget("");
      setNewSpend("");
      setShowAddModal(false);
    } catch (err) {
      console.error("Failed to create ad campaign:", err);
      toast.error("Could not track ad campaign");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteDoc(doc(db, "AdCampaign", id));
      setCampaigns((prev) => prev.filter((c) => c.id !== id));
      toast.success("Ad campaign removed");
    } catch (err) {
      console.error(err);
      toast.error("Could not remove campaign");
    }
  };

  const handleToggleStatus = async (camp) => {
    const nextStatus = camp.status === "active" ? "paused" : "active";
    try {
      await updateDoc(doc(db, "AdCampaign", camp.id), { status: nextStatus });
      setCampaigns((prev) =>
        prev.map((c) => (c.id === camp.id ? { ...c, status: nextStatus } : c))
      );
      toast.success(`Campaign ${nextStatus}`);
    } catch (err) {
      console.error(err);
      toast.error("Could not update campaign status");
    }
  };

  // Real Aggregates
  const totalSpend = campaigns.reduce((s, c) => s + (Number(c.spend) || 0), 0);
  const totalImpressions = campaigns.reduce((s, c) => s + (Number(c.impressions) || 0), 0);
  const totalClicks = campaigns.reduce((s, c) => s + (Number(c.clicks) || 0), 0);
  const totalConversions = campaigns.reduce((s, c) => s + (Number(c.conversions) || 0), 0);
  const avgRoas = campaigns.length > 0
    ? (campaigns.reduce((s, c) => s + (Number(c.roas) || 0), 0) / campaigns.length).toFixed(2)
    : "0.00";

  const filtered = platformFilter === "all"
    ? campaigns
    : campaigns.filter((c) => (c.platform || "").toLowerCase().includes(platformFilter.toLowerCase()));

  const resultsModal = editing && (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
      <form onSubmit={saveResults} className="bg-card w-full max-w-sm rounded-2xl p-5 shadow-xl border border-border space-y-3">
        <h3 className="text-base font-semibold text-foreground">Update results - {editing.name}</h3>
        <p className="text-[11px] text-muted-foreground">Copy these numbers from {editing.platform}. CTR and ROAS are calculated for you.</p>
        {[["spend", "Spend ($)"], ["impressions", "Impressions"], ["clicks", "Clicks"], ["conversions", "Conversions"], ["revenue", "Revenue from the ads ($)"]].map(([k, label]) => (
          <label key={k} className="block text-xs font-medium text-foreground">{label}
            <input type="number" min="0" step="any" value={results[k]} onChange={(e) => setResults((r) => ({ ...r, [k]: e.target.value }))} className="mt-1 w-full border border-border rounded-xl px-3 py-2 text-sm bg-background" />
          </label>
        ))}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)} className="rounded-xl">Cancel</Button>
          <Button type="submit" size="sm" className="rounded-xl">Save</Button>
        </div>
      </form>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
            <Target className="w-4 h-4 text-primary" /> Ad Manager & Attribution
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Monitor paid marketing performance across Google, Meta, and LinkedIn with unified ROI tracking
          </p>
        </div>
        <Button
          onClick={() => setShowAddModal(true)}
          size="sm"
          className="rounded-xl text-xs font-medium gap-1.5 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" /> Track Ad Campaign
        </Button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <DollarSign className="w-3.5 h-3.5 text-blue-600" /> Total Ad Spend
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">${totalSpend.toLocaleString()}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5 text-indigo-600" /> Total Impressions
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{totalImpressions.toLocaleString()}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <MousePointerClick className="w-3.5 h-3.5 text-emerald-600" /> Total Ad Clicks
          </p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{totalClicks.toLocaleString()}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-amber-600" /> Average ROAS
          </p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{avgRoas}x</p>
        </div>
      </div>

      {/* Campaigns Table */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">Active Ad Campaigns</h3>
          <div className="flex items-center gap-2">
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className="text-xs bg-background border border-border rounded-xl px-3 py-1.5 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
            >
              <option value="all">All Platforms</option>
              <option value="google">Google Ads</option>
              <option value="meta">Meta (FB & IG)</option>
              <option value="linkedin">LinkedIn Ads</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto pt-1">
          {loading ? (
            <p className="text-center py-10 text-xs text-muted-foreground">Loading ad campaigns...</p>
          ) : filtered.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground space-y-2">
              <Target className="w-8 h-8 mx-auto opacity-30" />
              <p className="text-sm font-medium">No ad campaigns tracked yet</p>
              <p className="text-xs max-w-sm mx-auto">
                Record your Google, Meta and LinkedIn ad campaigns here and type in their results. Nothing is imported automatically - there is no live connection to the ad platforms.
              </p>
              <Button
                size="sm"
                onClick={() => setShowAddModal(true)}
                className="rounded-xl text-xs mt-2"
              >
                <Plus className="w-3.5 h-3.5 mr-1" /> Track your first campaign
              </Button>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground font-medium">
                  <th className="pb-3 pl-1">Campaign</th>
                  <th className="pb-3">Platform</th>
                  <th className="pb-3">Status</th>
                  <th className="pb-3 text-right">Daily Budget</th>
                  <th className="pb-3 text-right">Spend</th>
                  <th className="pb-3 text-right">Impressions</th>
                  <th className="pb-3 text-right">Clicks</th>
                  <th className="pb-3 text-right">Conversions</th>
                  <th className="pb-3 text-right">ROAS</th>
                  <th className="pb-3 text-right pr-1">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filtered.map((camp) => (
                  <tr key={camp.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 pl-1">
                      <p className="font-semibold text-foreground line-clamp-1">{camp.name}</p>
                    </td>
                    <td className="py-3 font-medium text-foreground whitespace-nowrap">
                      {camp.platform}
                    </td>
                    <td className="py-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          camp.status === "active"
                            ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {camp.status}
                      </span>
                    </td>
                    <td className="py-3 text-right text-muted-foreground whitespace-nowrap">
                      ${Number(camp.budgetDaily || 0).toLocaleString()}/day
                    </td>
                    <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                      ${Number(camp.spend || 0).toLocaleString()}
                    </td>
                    <td className="py-3 text-right text-muted-foreground whitespace-nowrap">
                      {Number(camp.impressions || 0).toLocaleString()}
                    </td>
                    <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                      {Number(camp.clicks || 0).toLocaleString()}
                    </td>
                    <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                      {camp.conversions || 0}
                    </td>
                    <td className="py-3 text-right font-semibold text-emerald-600 whitespace-nowrap">
                      {camp.roas ? `${camp.roas}x` : "—"}
                    </td>
                    <td className="py-3 text-right pr-1">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => openResults(camp)} className="h-7 px-2 text-[11px]">Update results</Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleToggleStatus(camp)}
                          className="h-7 px-2 text-[11px]"
                        >
                          {camp.status === "active" ? "Pause" : "Activate"}
                        </Button>
                        <button
                          type="button"
                          onClick={() => handleDelete(camp.id)}
                          className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg transition-colors"
                          title="Delete Campaign"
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

      {/* Add Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground">Track Ad Campaign</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Campaign Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. Q4 Google Search - High Intent"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Ad Platform</label>
                <select
                  value={newPlatform}
                  onChange={(e) => setNewPlatform(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                >
                  <option value="Google Ads">Google Ads</option>
                  <option value="Meta (FB & IG)">Meta (FB & IG)</option>
                  <option value="LinkedIn Ads">LinkedIn Ads</option>
                  <option value="X (Twitter) Ads">X (Twitter) Ads</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Daily Budget ($)</label>
                <input
                  type="number"
                  min="0"
                  value={newDailyBudget}
                  onChange={(e) => setNewDailyBudget(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. 50"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Initial Spend ($)</label>
                <input
                  type="number"
                  min="0"
                  value={newSpend}
                  onChange={(e) => setNewSpend(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  placeholder="e.g. 0"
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
                  {submitting ? "Saving..." : "Track Campaign"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {resultsModal}
    </div>
  );
}
