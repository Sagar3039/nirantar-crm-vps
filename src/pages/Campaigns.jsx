import { functions } from "@/lib/firebase";
import { useState, useEffect } from "react";
import { Plus, Mail, MailOpen, Megaphone, MessageSquare, MoreHorizontal, Send, Pause, Play, Edit, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { httpsCallable } from "firebase/functions";
import { _listDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";

import { toast } from "sonner";
const STATUS_TONE = {
  draft: "neutral",
  scheduled: "blue",
  active: "green",
  paused: "amber",
  completed: "neutral",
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
      toast.success(`Campaign sent: ${sent} delivered, ${failed} failed, ${total} total.`);
    } catch (error) {
      toast.error(`Campaign could not be sent: ${error.message}`);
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
    <Page>
      <PageHeader
        title="Campaigns"
        description="Email and SMS campaigns sent to your contacts."
        actions={
          <Button size="sm" onClick={openNew}>
            <Plus aria-hidden="true" /> Create Campaign
          </Button>
        }
      />

      <StatGrid>
        <StatCard label="Campaigns" value={stats.total} icon={Megaphone} />
        <StatCard label="Active" value={stats.active} icon={Send} />
        <StatCard label="Messages Sent" value={stats.totalSent.toLocaleString()} icon={Mail} />
        <StatCard label="Avg. Open Rate" value={`${stats.avgOpenRate}%`} icon={MailOpen} />
      </StatGrid>

      <Section title="All Campaigns" flush>
        {loading ? (
          <div className="divide-y divide-line border-t border-line" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-16 items-center px-5">
                <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
              </div>
            ))}
          </div>
        ) : campaigns.length === 0 ? (
          <EmptyState
            icon={Megaphone}
            title="No campaigns yet"
            body="Create an email or SMS campaign to reach your contacts."
            action={<Button size="sm" variant="outline" onClick={openNew}><Plus aria-hidden="true" /> Create Campaign</Button>}
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {campaigns.map((c) => {
              const TypeIcon = TYPE_ICONS[c.type] || Mail;
              const openRate = c.sent_count ? Math.round((c.open_count / c.sent_count) * 100) : 0;
              return (
                <li key={c.id} className="flex items-center gap-4 px-5 py-3 transition-colors hover:bg-surface-2">
                  <TypeIcon aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-[13.5px] font-medium text-ink">{c.name}</h3>
                      <StatusPill tone={STATUS_TONE[c.status] || "neutral"} className="capitalize">{c.status || "draft"}</StatusPill>
                      <span className="text-[12px] uppercase text-ink-4">{c.type}</span>
                    </div>
                    {c.subject && <p className="mt-0.5 truncate text-[12.5px] text-ink-3">{c.subject}</p>}
                  </div>
                  <dl className="hidden items-center gap-6 text-right text-[12px] sm:flex">
                    <div>
                      <dt className="text-ink-3">Sent</dt>
                      <dd className="font-medium tabular-nums text-ink">{(c.sent_count || 0).toLocaleString()}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Opens</dt>
                      <dd className="font-medium tabular-nums text-ink">{openRate}%</dd>
                    </div>
                    <div>
                      <dt className="text-ink-3">Clicks</dt>
                      <dd className="font-medium tabular-nums text-ink">{(c.click_count || 0).toLocaleString()}</dd>
                    </div>
                  </dl>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button aria-label={`Actions for ${c.name}`} variant="ghost" size="icon" className="h-7 w-7 flex-shrink-0 text-ink-4 hover:text-ink">
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44 p-1">
                      <DropdownMenuItem onClick={() => openEdit(c)} className="cursor-pointer gap-2 text-[13px]"><Edit className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />Edit Campaign</DropdownMenuItem>
                      {c.type === "sms" && <DropdownMenuItem onClick={() => executeCampaign(c)} className="cursor-pointer gap-2 text-[13px]"><Send className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />Send Now</DropdownMenuItem>}
                      {c.status === "draft" && <DropdownMenuItem onClick={() => updateStatus(c.id, "active")} className="cursor-pointer gap-2 text-[13px]"><Play className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />Activate</DropdownMenuItem>}
                      {c.status === "active" && <DropdownMenuItem onClick={() => updateStatus(c.id, "paused")} className="cursor-pointer gap-2 text-[13px]"><Pause className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />Pause</DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => handleDelete(c.id)} className="cursor-pointer gap-2 text-[13px] text-red-300 focus:text-red-300"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Delete Campaign</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {/* Form Dialog */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit Campaign" : "Create Campaign"}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="camp-name" className="text-[12.5px] font-medium">Campaign Name</Label>
              <Input id="camp-name" value={form.name} onChange={e => setForm(f => ({...f, name: e.target.value}))} className="mt-1" placeholder="e.g. Summer Sale" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-[12.5px] font-medium">Type</Label>
                <Select value={form.type} onValueChange={v => setForm(f => ({...f, type: v}))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="sms">SMS</SelectItem>
                    <SelectItem value="social">Social</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-[12.5px] font-medium">Status</Label>
                <Select value={form.status} onValueChange={v => setForm(f => ({...f, status: v}))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["draft","scheduled","active","paused","completed"].map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {form.type === "email" && (
              <>
                <div>
                  <Label htmlFor="camp-subject" className="text-[12.5px] font-medium">Subject</Label>
                  <Input id="camp-subject" value={form.subject || ""} onChange={e => setForm(f => ({...f, subject: e.target.value}))} className="mt-1" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="camp-from-name" className="text-[12.5px] font-medium">From Name</Label>
                    <Input id="camp-from-name" autoComplete="off" value={form.from_name || ""} onChange={e => setForm(f => ({...f, from_name: e.target.value}))} className="mt-1" />
                  </div>
                  <div>
                    <Label htmlFor="camp-from-email" className="text-[12.5px] font-medium">From Email</Label>
                    <Input id="camp-from-email" type="email" autoComplete="off" spellCheck={false} value={form.from_email || ""} onChange={e => setForm(f => ({...f, from_email: e.target.value}))} className="mt-1" />
                  </div>
                </div>
              </>
            )}
            <div>
              <Label htmlFor="camp-content" className="text-[12.5px] font-medium">Message</Label>
              <Textarea id="camp-content" value={form.content || ""} onChange={e => setForm(f => ({...f, content: e.target.value}))} className="mt-1" rows={4} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving || !form.name} >{saving ? "Saving…" : editing ? "Save Changes" : "Create Campaign"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}