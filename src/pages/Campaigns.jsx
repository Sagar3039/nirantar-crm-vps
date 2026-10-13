import { db, functions } from "@/lib/firebase";
import { useState, useEffect } from "react";
import { Plus, Mail, MessageSquare, MoreHorizontal, Send, Pause, Edit, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
import { httpsCallable } from "firebase/functions";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const STATUS_COLORS = {
  draft: "bg-gray-100 text-gray-600",
  scheduled: "bg-blue-100 text-blue-700",
  active: "bg-green-100 text-green-700",
  paused: "bg-orange-100 text-orange-700",
  completed: "bg-purple-100 text-purple-700",
};

const TYPE_ICONS = { email: Mail, sms: MessageSquare };
const emptyForm = { name: "", type: "email", subject: "", content: "", from_name: "", from_email: "", status: "draft", scheduled_at: "" };

export default function Campaigns() {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    const data = await _listDocs("Campaign", "-created_date", 100);
    setCampaigns(data);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const openNew = () => { setForm(emptyForm); setEditing(null); setShowForm(true); };
  const openEdit = (c) => { setForm({...c}); setEditing(c.id); setShowForm(true); };

  const handleSave = async () => {
    setSaving(true);
    if (editing) await _updateDoc("Campaign", editing, form);
    else await _addDoc("Campaign", form);
    setSaving(false);
    setShowForm(false);
    load();
  };

  const handleDelete = async (id) => {
    await _deleteDoc("Campaign", id);
    load();
  };

  const updateStatus = async (id, status) => {
    await _updateDoc("Campaign", id, { status });
    load();
  };

  const executeCampaign = async (campaign) => {
    try {
      const accountId = campaign.sub_account_id;
      if (!accountId) throw new Error("This campaign has no sub-account assigned.");

      const result = await httpsCallable(functions, "dispatchCampaign")({
        campaignId: campaign.id,
        accountId,
      });
      const { sent, failed, total } = result.data;
      window.alert(`Campaign dispatched. ${sent} sent, ${failed} failed, ${total} total.`);
    } catch (error) {
      window.alert(`Campaign dispatch failed: ${error.message}`);
    } finally {
      load();
    }
  };

  const stats = {
    total: campaigns.length,
    active: campaigns.filter(c => c.status === "active").length,
    totalSent: campaigns.reduce((s, c) => s + (c.sent_count || 0), 0),
    avgOpenRate: campaigns.length ? Math.round(campaigns.reduce((s, c) => s + (c.sent_count ? (c.open_count / c.sent_count) * 100 : 0), 0) / campaigns.length) : 0,
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Campaigns</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Email & SMS marketing campaigns</p>
        </div>
        <Button onClick={openNew} className="gap-2 rounded-xl">
          <Plus className="w-4 h-4" /> New Campaign
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Campaigns", value: stats.total },
          { label: "Active", value: stats.active },
          { label: "Total Sent", value: stats.totalSent.toLocaleString() },
          { label: "Avg Open Rate", value: `${stats.avgOpenRate}%` },
        ].map(s => (
          <div key={s.label} className="bg-card border border-border rounded-2xl p-4">
            <p className="text-xs text-muted-foreground font-medium">{s.label}</p>
            <p className="text-2xl font-bold text-foreground mt-1">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Campaign Cards */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
        </div>
      ) : campaigns.length === 0 ? (
        <div className="text-center py-20 bg-card rounded-2xl border border-border text-muted-foreground">
          <Mail className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No campaigns yet</p>
          <p className="text-sm mt-1">Create your first campaign to start reaching leads</p>
        </div>
      ) : (
        <div className="space-y-3">
          {campaigns.map(c => {
            const TypeIcon = TYPE_ICONS[c.type] || Mail;
            const openRate = c.sent_count ? Math.round((c.open_count / c.sent_count) * 100) : 0;
            return (
              <div key={c.id} className="bg-card border border-border rounded-2xl p-5 hover:shadow-sm transition-all">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center flex-shrink-0">
                      <TypeIcon className="w-4 h-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-semibold text-foreground text-sm">{c.name}</h3>
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${STATUS_COLORS[c.status]}`}>{c.status}</span>
                        <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded-full capitalize">{c.type}</span>
                      </div>
                      {c.subject && <p className="text-xs text-muted-foreground mt-0.5 truncate">{c.subject}</p>}
                      <div className="flex items-center gap-4 mt-3 flex-wrap">
                        <span className="text-xs text-muted-foreground">Sent: <span className="font-medium text-foreground">{c.sent_count || 0}</span></span>
                        <span className="text-xs text-muted-foreground">Opens: <span className="font-medium text-green-600">{openRate}%</span></span>
                        <span className="text-xs text-muted-foreground">Clicks: <span className="font-medium text-blue-600">{c.click_count || 0}</span></span>
                      </div>
                    </div>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="w-8 h-8 rounded-lg flex-shrink-0">
                        <MoreHorizontal className="w-4 h-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => openEdit(c)}><Edit className="w-4 h-4 mr-2" />Edit</DropdownMenuItem>
                      {c.type === "sms" && <DropdownMenuItem onClick={() => executeCampaign(c)}><Send className="w-4 h-4 mr-2" />Send Now</DropdownMenuItem>}
                      {c.status === "draft" && <DropdownMenuItem onClick={() => updateStatus(c.id, "active")}><Send className="w-4 h-4 mr-2" />Activate</DropdownMenuItem>}
                      {c.status === "active" && <DropdownMenuItem onClick={() => updateStatus(c.id, "paused")}><Pause className="w-4 h-4 mr-2" />Pause</DropdownMenuItem>}
                      <DropdownMenuItem onClick={() => handleDelete(c.id)} className="text-destructive"><Trash2 className="w-4 h-4 mr-2" />Delete</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Form Dialog */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg rounded-2xl">
          <DialogHeader><DialogTitle>{editing ? "Edit Campaign" : "New Campaign"}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label className="text-xs font-medium">Campaign Name *</Label>
              <Input value={form.name} onChange={e => setForm(f => ({...f, name: e.target.value}))} className="mt-1 rounded-xl" placeholder="e.g. Summer Sale Email Blast" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-medium">Type</Label>
                <Select value={form.type} onValueChange={v => setForm(f => ({...f, type: v}))}>
                  <SelectTrigger className="mt-1 rounded-xl"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="sms">SMS</SelectItem>
                    <SelectItem value="social">Social</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs font-medium">Status</Label>
                <Select value={form.status} onValueChange={v => setForm(f => ({...f, status: v}))}>
                  <SelectTrigger className="mt-1 rounded-xl"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["draft","scheduled","active","paused","completed"].map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {form.type === "email" && (
              <>
                <div>
                  <Label className="text-xs font-medium">Subject</Label>
                  <Input value={form.subject || ""} onChange={e => setForm(f => ({...f, subject: e.target.value}))} className="mt-1 rounded-xl" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs font-medium">From Name</Label>
                    <Input value={form.from_name || ""} onChange={e => setForm(f => ({...f, from_name: e.target.value}))} className="mt-1 rounded-xl" />
                  </div>
                  <div>
                    <Label className="text-xs font-medium">From Email</Label>
                    <Input value={form.from_email || ""} onChange={e => setForm(f => ({...f, from_email: e.target.value}))} className="mt-1 rounded-xl" />
                  </div>
                </div>
              </>
            )}
            <div>
              <Label className="text-xs font-medium">Content / Message</Label>
              <Textarea value={form.content || ""} onChange={e => setForm(f => ({...f, content: e.target.value}))} className="mt-1 rounded-xl" rows={4} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowForm(false)} className="rounded-xl">Cancel</Button>
            <Button onClick={handleSave} disabled={saving || !form.name} className="rounded-xl">{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}