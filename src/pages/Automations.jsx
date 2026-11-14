import { useState, useEffect } from "react";
import { Plus, Zap, Trash2, Edit, ChevronRight, Play, Activity } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { _listDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import { Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";

const TRIGGER_LABELS = {
  contact_created: "Contact Created",
  deal_stage_changed: "Deal Stage Changed",
  tag_added: "Tag Added",
  form_submitted: "Form Submitted",
  appointment_booked: "Appointment Booked",
};

const emptyForm = { name: "", trigger: "contact_created", description: "", status: "draft" };

export default function Automations() {
  const [automations, setAutomations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    const data = await _listDocs("Automation", "-created_date", 100);
    setAutomations(data);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const openNew = () => { setForm(emptyForm); setEditing(null); setShowForm(true); };
  const openEdit = (a) => { setForm({...a}); setEditing(a.id); setShowForm(true); };

  const handleSave = async () => {
    setSaving(true);
    if (editing) await _updateDoc("Automation", editing, form);
    else await _addDoc("Automation", form);
    setSaving(false);
    setShowForm(false);
    load();
  };

  const toggleStatus = async (a) => {
    const newStatus = a.status === "active" ? "inactive" : "active";
    await _updateDoc("Automation", a.id, { status: newStatus });
    load();
  };

  const handleDelete = async (id) => {
    await _deleteDoc("Automation", id);
    load();
  };

  const statusTone = (st) => (st === "active" ? "green" : st === "inactive" ? "neutral" : "amber");

  return (
    <Page>
      <PageHeader
        title="Automations"
        description="Run follow-ups automatically when contacts, deals or forms change."
        actions={
          <Button size="sm" onClick={openNew}>
            <Plus aria-hidden="true" /> Create Automation
          </Button>
        }
      />

      <StatGrid className="lg:grid-cols-3">
        <StatCard label="Automations" value={automations.length} icon={Zap} />
        <StatCard label="Active" value={automations.filter(a => a.status === "active").length} icon={Play} />
        <StatCard label="Total Runs" value={automations.reduce((s, a) => s + (a.run_count || 0), 0).toLocaleString()} icon={Activity} />
      </StatGrid>

      <Section title="All Automations" flush>
        {loading ? (
          <div className="divide-y divide-line border-t border-line" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-16 items-center px-5">
                <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
              </div>
            ))}
          </div>
        ) : automations.length === 0 ? (
          <EmptyState
            icon={Zap}
            title="No automations yet"
            body="Create an automation to follow up with new leads automatically."
            action={<Button size="sm" variant="outline" onClick={openNew}><Plus aria-hidden="true" /> Create Automation</Button>}
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {automations.map(a => (
              <li key={a.id} className="flex items-center gap-4 px-5 py-3 transition-colors hover:bg-surface-2">
                <Zap aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-ink-4" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[13.5px] font-medium text-ink">{a.name}</h3>
                    <StatusPill tone={statusTone(a.status)} className="capitalize">{a.status || "draft"}</StatusPill>
                  </div>
                  <p className="mt-0.5 flex items-center gap-1.5 truncate text-[12.5px] text-ink-3">
                    <span className="text-ink-2">{TRIGGER_LABELS[a.trigger] || a.trigger}</span>
                    <ChevronRight className="h-3 w-3 text-ink-4" aria-hidden="true" />
                    <span className="tabular-nums">{a.run_count || 0} runs</span>
                    {a.description && <span className="truncate">· {a.description}</span>}
                  </p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-1">
                  <Switch
                    checked={a.status === "active"}
                    onCheckedChange={() => toggleStatus(a)}
                    aria-label={a.status === "active" ? `Turn off ${a.name}` : `Turn on ${a.name}`}
                    className="mr-2"
                  />
                  <Button aria-label={`Edit ${a.name}`} title="Edit automation" variant="ghost" size="icon" className="h-7 w-7 text-ink-4 hover:text-ink" onClick={() => openEdit(a)}>
                    <Edit aria-hidden="true" />
                  </Button>
                  <Button aria-label={`Delete ${a.name}`} title="Delete automation" variant="ghost" size="icon" className="h-7 w-7 text-ink-4 hover:bg-red-500/10 hover:text-red-300" onClick={() => handleDelete(a.id)}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{editing ? "Edit Automation" : "Create Automation"}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="auto-name" className="text-[12.5px] font-medium">Name</Label>
              <Input id="auto-name" value={form.name} onChange={e => setForm(f => ({...f, name: e.target.value}))} className="mt-1" placeholder="e.g. New Lead Follow-Up" />
            </div>
            <div>
              <Label className="text-[12.5px] font-medium">Trigger</Label>
              <Select value={form.trigger} onValueChange={v => setForm(f => ({...f, trigger: v}))}>
                <SelectTrigger className="mt-1" aria-label="Trigger"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(TRIGGER_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="auto-desc" className="text-[12.5px] font-medium">Description</Label>
              <Textarea id="auto-desc" value={form.description || ""} onChange={e => setForm(f => ({...f, description: e.target.value}))} className="mt-1" rows={3} />
            </div>
            <div>
              <Label className="text-[12.5px] font-medium">Status</Label>
              <Select value={form.status} onValueChange={v => setForm(f => ({...f, status: v}))}>
                <SelectTrigger className="mt-1" aria-label="Status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Draft</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving || !form.name}>{saving ? "Saving…" : editing ? "Save Changes" : "Create Automation"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
