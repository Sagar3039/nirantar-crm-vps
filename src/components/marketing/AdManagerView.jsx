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
import { scopedList } from "@/lib/accountDocs";
import { storeAdd, storeDelete, storeUpdate } from "@/lib/accountStore";
import { Button } from "@/components/ui/button";
import { EmptyState, StatCard, StatGrid } from "@/components/app/kit";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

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
      // Firestore, or the VPS (account records) for a sub-account on the VPS
      const listed = await scopedList("AdCampaign", accountId);
      setCampaigns(listed);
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
      await storeUpdate("AdCampaign", accountId, editing.id, { ...next, results_updated_at: new Date().toISOString() });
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
      const docRef = await storeAdd("AdCampaign", accountId, newCamp);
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
      await storeDelete("AdCampaign", accountId, id);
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
      await storeUpdate("AdCampaign", accountId, camp.id, { status: nextStatus });
      setCampaigns((prev) =>
        prev.map((c) => (c.id === camp.id ? { ...c, status: nextStatus } : c))
      );
      toast.success(nextStatus === "paused" ? `Marked as paused here - pause it in ${camp.platform || "the ad platform"} too` : `Marked as active here - make sure it is running in ${camp.platform || "the ad platform"}`);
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

  // no corner X here (Cancel closes it), so the built-in one (last child) is hidden
  const resultsModal = (
    <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
      {editing && (
      <DialogContent className="block w-[calc(100%-2rem)] max-w-sm rounded-xl sm:rounded-xl p-5 border-line [&>button:last-child]:hidden">
      <form onSubmit={saveResults} className="space-y-3">
        <DialogTitle className="text-[15px] font-semibold leading-normal tracking-normal text-ink">Update results - {editing.name}</DialogTitle>
        <DialogDescription className="text-[12px] text-ink-3">Copy these numbers from {editing.platform}. CTR and ROAS are calculated for you.</DialogDescription>
        {[["spend", "Spend ($)"], ["impressions", "Impressions"], ["clicks", "Clicks"], ["conversions", "Conversions"], ["revenue", "Revenue from the ads ($)"]].map(([k, label]) => (
          <label key={k} className="block text-xs font-medium text-ink">{label}
            <input type="number" min="0" step="any" value={results[k]} onChange={(e) => setResults((r) => ({ ...r, [k]: e.target.value }))} className="mt-1 w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas" />
          </label>
        ))}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)} className="rounded-xl">Cancel</Button>
          <Button type="submit" size="sm" className="rounded-xl">Save</Button>
        </div>
      </form>
      </DialogContent>
      )}
    </Dialog>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-[72ch] space-y-1">
          <p className="text-[13px] text-ink-3">Record paid campaigns on Google, Meta and LinkedIn and compare spend against results.</p>
          <p className="text-[12.5px] text-ink-4">Google Ads, Meta Ads and LinkedIn Ads: not connected. Importing results or pausing ads from here needs each network's API access, which is not set up, so numbers are entered by hand and status changes only update this tracker.</p>
        </div>
        <Button
          onClick={() => setShowAddModal(true)}
          size="sm"
        >
          <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Track Ad Campaign
        </Button>
      </div>

      {/* KPI Cards */}
      <StatGrid>
        <StatCard label="Total Ad Spend" icon={DollarSign} value={`$${totalSpend.toLocaleString()}`} />
        <StatCard label="Total Impressions" icon={Eye} value={totalImpressions.toLocaleString()} />
        <StatCard label="Total Ad Clicks" icon={MousePointerClick} value={totalClicks.toLocaleString()} />
        <StatCard label="Average ROAS" icon={TrendingUp} value={`${avgRoas}x`} />
      </StatGrid>

      {/* Campaigns Table */}
      <div className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-[14px] font-semibold text-ink">Active Ad Campaigns</h2>
          <div className="flex items-center gap-2">
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className="h-8 rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              <option value="all">All Platforms</option>
              <option value="google">Google Ads</option>
              <option value="meta">Meta (FB & IG)</option>
              <option value="linkedin">LinkedIn Ads</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <p className="py-10 text-center text-[13px] text-ink-3">Loading ad campaigns…</p>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Target}
              title="No ad campaigns tracked"
              body="Record a Google, Meta or LinkedIn campaign and enter its results. Nothing is imported automatically."
              action={
                <Button size="sm" variant="outline" onClick={() => setShowAddModal(true)}>
                  <Plus aria-hidden="true" /> Track Campaign
                </Button>
              }
            />
          ) : (
            <table className="w-full text-left text-[13px] [&_th:first-child]:pl-5 [&_td:first-child]:pl-5 [&_th:last-child]:pr-5 [&_td:last-child]:pr-5">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th scope="col" className="h-9 px-3 font-medium">Campaign</th>
                  <th scope="col" className="h-9 px-3 font-medium">Platform</th>
                  <th scope="col" className="h-9 px-3 font-medium">Status</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Daily Budget</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Spend</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Impressions</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Clicks</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Conversions</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">ROAS</th>
                  <th scope="col" className="h-9 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.map((camp) => (
                  <tr key={camp.id} className="hover:bg-surface-2 transition-colors">
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-ink line-clamp-1">{camp.name}</p>
                    </td>
                    <td className="px-3 py-2.5 font-medium text-ink whitespace-nowrap">
                      {camp.platform}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${
                          camp.status === "active"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-surface-3 text-ink-3"
                        }`}
                      >
                        {camp.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right text-ink-3 whitespace-nowrap">
                      ${Number(camp.budgetDaily || 0).toLocaleString()}/day
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-ink whitespace-nowrap">
                      ${Number(camp.spend || 0).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right text-ink-3 whitespace-nowrap">
                      {Number(camp.impressions || 0).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-ink whitespace-nowrap">
                      {Number(camp.clicks || 0).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-ink whitespace-nowrap">
                      {camp.conversions || 0}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-emerald-400 whitespace-nowrap">
                      {camp.roas ? `${camp.roas}x` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right">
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
                        <button aria-label="Delete Campaign"
                          type="button"
                          onClick={() => handleDelete(camp.id)}
                          className="p-1.5 text-ink-3 hover:text-destructive rounded-lg transition-colors"
                          title="Delete Campaign"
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

      {/* Add Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-md rounded-xl p-6 border border-line animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">Track Ad Campaign</h3>
              <button aria-label="Close"
                onClick={() => setShowAddModal(false)}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Campaign Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. Q4 Google Search - High Intent"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Ad Platform</label>
                <select
                  value={newPlatform}
                  onChange={(e) => setNewPlatform(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <option value="Google Ads">Google Ads</option>
                  <option value="Meta (FB & IG)">Meta (FB & IG)</option>
                  <option value="LinkedIn Ads">LinkedIn Ads</option>
                  <option value="X (Twitter) Ads">X (Twitter) Ads</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Daily Budget ($)</label>
                <input
                  type="number"
                  min="0"
                  value={newDailyBudget}
                  onChange={(e) => setNewDailyBudget(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. 50"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink mb-1">Initial Spend ($)</label>
                <input
                  type="number"
                  min="0"
                  value={newSpend}
                  onChange={(e) => setNewSpend(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
                  placeholder="e.g. 0"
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
                  {submitting ? "Saving…" : "Track Campaign"}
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
