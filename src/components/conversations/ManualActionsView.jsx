import { useState, useEffect, useMemo } from "react";
import { Check, Trash2, Plus, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { _getDocs, _updateDoc, _deleteDoc, _addDoc } from "@/lib/firestoreCrud";
import { auth } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Toolbar, NativeSelect, EmptyState, StatusPill, Pagination, FormDialog, Field, SearchInput, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { listAssignees } from "@/lib/crmApi";
import { resolveAssignee } from "@/lib/assignees";
import { taskAssignee } from "@/lib/taskFields";

const contactLabel = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.phone || c.email || "Unnamed contact";

/** "New Manual Action": a pending task Activity (type "task") for a person to call or text a contact. */
function NewManualActionDialog({ open, onOpenChange, accountId, assignees, members = [], onCreated }) {
  const [contacts, setContacts] = useState([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [search, setSearch] = useState("");
  const [contactId, setContactId] = useState("");
  const [kind, setKind] = useState("call");
  const [assignee, setAssignee] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const me = auth.currentUser;

  useEffect(() => {
    if (!open) return;
    setSearch(""); setContactId(""); setKind("call"); setAssignee(me?.email || ""); setDueDate(""); setNotes(""); setError("");
    setLoadingContacts(true);
    _getDocs("Contact", { sub_account_id: accountId })
      .then((list) => setContacts((list || []).sort((a, b) => contactLabel(a).localeCompare(contactLabel(b)))))
      .catch(() => setContacts([]))
      .finally(() => setLoadingContacts(false));
  }, [open, accountId, me?.email]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? contacts.filter((c) => `${contactLabel(c)} ${c.phone || ""} ${c.email || ""}`.toLowerCase().includes(q)) : contacts;
    return list.slice(0, 200);
  }, [contacts, search]);

  const assigneeOptions = useMemo(() => Array.from(new Set([me?.email, ...members.map((m) => m.email), ...assignees].filter(Boolean))), [assignees, members, me?.email]);

  const submit = async () => {
    const contact = contacts.find((c) => c.id === contactId);
    if (!contact) return setError("Choose the contact to follow up with.");
    if (kind === "call" && !contact.phone) return setError("This contact has no phone number to call.");
    if (kind === "sms" && !contact.phone) return setError("This contact has no phone number to text.");
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const name = contactLabel(contact);
      // Same assignee fields as the Tasks page / workflow step (lib/taskFields.js), so the task shows as assigned there too.
      const ownerEmail = assignee || me?.email || "";
      const member = resolveAssignee(ownerEmail, members);
      const ownerUid = member?.id || member?.uid || (ownerEmail && ownerEmail === me?.email ? me?.uid : "") || "";
      const created = await _addDoc("Activity", {
        type: "task",
        task_type: kind,
        title: `Manual: ${kind === "call" ? "Call" : "SMS"} ${name}`,
        description: notes.trim(),
        contact_id: contact.id,
        contact_name: name,
        sub_account_id: accountId,
        owner_email: ownerEmail,
        ...(ownerUid ? { assigned_to: ownerUid, assignee_id: ownerUid, assignee_name: member?.name || member?.email || ownerEmail } : {}),
        created_by: me?.uid || "",
        created_by_email: me?.email || "",
        status: "pending",
        direction: "internal",
        ...(dueDate ? { due_date: new Date(`${dueDate}T09:00:00`).toISOString() } : {}),
        created_date: now,
      });
      toast.success(`${kind === "call" ? "Call" : "SMS"} action added for ${name}`);
      onCreated?.(created);
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Could not create the action.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title="New Manual Action" description="Queue a call or text for someone on your team to do by hand." onSubmit={submit} submitText={saving ? "Adding…" : "Add Action"} submitting={saving}>
      <div className="space-y-4">
        <SearchInput size="sm" value={search} onChange={setSearch} placeholder="Search contacts…" aria-label="Search contacts" />
        <Field label="Contact" required error={error}>
          <NativeSelect value={contactId} onChange={(e) => { setContactId(e.target.value); setError(""); }}>
            <option value="">{loadingContacts ? "Loading contacts…" : matches.length ? "Choose a contact…" : "No contacts match"}</option>
            {matches.map((c) => <option key={c.id} value={c.id}>{contactLabel(c)}{c.phone ? ` · ${c.phone}` : ""}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Action">
          <NativeSelect value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="call">Call</option>
            <option value="sms">SMS</option>
          </NativeSelect>
        </Field>
        <Field label="Assigned To">
          <NativeSelect value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            {assigneeOptions.map((a) => <option key={a} value={a}>{a === me?.email ? `${a} (Me)` : a}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Due Date" hint="Optional">
          <input type="date" className={fieldClass} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
        <Field label="Notes" hint="Optional - what to say or ask">
          <textarea className={`${fieldClass} h-auto min-h-[72px] py-2`} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </Field>
      </div>
    </FormDialog>
  );
}

const PAGE_SIZE = 10;

const th = "h-9 px-4 text-left text-[12px] font-medium text-ink-3";
const td = "h-11 px-4";

/** Which workflow queued the task (Activity.automation_name from automation/runner.js), or "Manual". */
const workflowOf = (t) => t.automation_name || (t.automation_id ? "Untitled workflow" : "Manual");
const typeOf = (t) => (t.task_type === "sms" ? "SMS" : t.task_type === "call" ? "Call" : /\bcall\b/i.test(t.title || "") ? "Call" : /\bsms\b|\btext\b/i.test(t.title || "") ? "SMS" : "Task");

export default function ManualActionsView({ accountId }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [showNew, setShowNew] = useState(false);

  // Filters
  const [workflowFilter, setWorkflowFilter] = useState("all");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [members, setMembers] = useState([]);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    listAssignees(accountId).then((list) => { if (alive) setMembers(Array.isArray(list) ? list : []); }).catch(() => {});
    return () => { alive = false; };
  }, [accountId]);

  const load = async () => {
    setLoading(true);
    const acts = await _getDocs("Activity", { sub_account_id: accountId, type: "task", status: "pending" });
    setTasks((acts || []).sort((a, b) => new Date((a.due_date || a.created_date)?.seconds ? (a.due_date || a.created_date).seconds * 1000 : (a.due_date || a.created_date)) - new Date((b.due_date || b.created_date)?.seconds ? (b.due_date || b.created_date).seconds * 1000 : (b.due_date || b.created_date))));
    setLoading(false);
  };

  useEffect(() => { load(); }, [accountId]);

  // Tasks from the Tasks page / contact page carry assignee_id / assigned_to (uid) and no owner_email: resolve every form.
  const assigneeOf = (t) => taskAssignee(t, members);
  const assigneeChoices = useMemo(() => {
    const byId = new Map();
    for (const t of tasks) {
      const a = taskAssignee(t, members);
      if (a.id && !byId.has(a.id)) byId.set(a.id, a.name);
    }
    return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks, members]);
  // Emails offered in the New Manual Action dialog.
  const assignees = useMemo(
    () => Array.from(new Set(tasks.map(t => t.owner_email).filter(Boolean))),
    [tasks]
  );

  const workflows = useMemo(
    () => Array.from(new Set(tasks.map(workflowOf))).sort((a, b) => (a === "Manual" ? -1 : b === "Manual" ? 1 : a.localeCompare(b))),
    [tasks]
  );

  const filtered = useMemo(() => {
    return tasks.filter(t => {
      if (workflowFilter !== "all" && workflowOf(t) !== workflowFilter) return false;
      if (assigneeFilter !== "all" && taskAssignee(t, members).id !== assigneeFilter) return false;
      return true;
    });
  }, [tasks, workflowFilter, assigneeFilter, members]);

  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const complete = async (t) => {
    await _updateDoc("Activity", t.id, { status: "completed" });
    setTasks(p => p.filter(x => x.id !== t.id));
    toast.success("Action completed");
  };

  const remove = async (t) => {
    if (!(await confirmAction({ title: "Delete this manual action?", description: `The ${typeOf(t) === "Task" ? "" : `${typeOf(t) === "SMS" ? "SMS" : "call"} `}task for ${t.contact_name || "this contact"} is removed. This cannot be undone.`, confirmText: "Delete Action", tone: "danger" }))) return;
    await _deleteDoc("Activity", t.id);
    setTasks(p => p.filter(x => x.id !== t.id));
  };

  return (
    <Page>
      <PageHeader
        as="h2"
        title="Manual Actions"
        description="Tasks that need you to place a call or send an SMS to a contact yourself."
        actions={
          <Button type="button" onClick={() => setShowNew(true)}>
            <Plus aria-hidden="true" /> New Manual Action
          </Button>
        }
      />

      <Section flush>
        <Toolbar className="px-5 py-3 border-b border-line">
          <NativeSelect
            size="sm"
            className="min-w-[180px]"
            aria-label="Filter by workflow"
            value={workflowFilter}
            onChange={e => { setWorkflowFilter(e.target.value); setPage(1); }}
          >
            <option value="all">All Workflows</option>
            {workflows.map(w => <option key={w} value={w}>{w === "Manual" ? "Added manually" : w}</option>)}
          </NativeSelect>
          <NativeSelect
            size="sm"
            className="min-w-[180px]"
            aria-label="Filter by assignee"
            value={assigneeFilter}
            onChange={e => { setAssigneeFilter(e.target.value); setPage(1); }}
          >
            <option value="all">All Assignees</option>
            {assigneeChoices.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </NativeSelect>
        </Toolbar>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-ink-3" role="status">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading manual actions…
          </div>
        ) : paginated.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title={tasks.length ? "No actions match these filters" : "No pending manual actions"}
            body={tasks.length ? "Pick another workflow or assignee." : "When a workflow or teammate assigns you a call or SMS task, it shows up here."}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-[13px]">
              <thead className="border-b border-line">
                <tr>
                  <th className={th}>Contact</th>
                  <th className={th}>Workflow</th>
                  <th className={th}>Assigned To</th>
                  <th className={th}>Type</th>
                  <th className={th}>Status</th>
                  <th className={th}>Date Added</th>
                  <th className="h-9 px-4"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paginated.map(t => (
                  <tr key={t.id} className="transition-colors hover:bg-surface-2">
                    <td className={`${td} font-medium text-ink`}>{t.contact_name || "—"}</td>
                    <td className={`${td} text-ink-2`}>{workflowOf(t)}</td>
                    <td className={`${td} text-ink-2`}>{assigneeOf(t).name}</td>
                    <td className={td}>
                      <StatusPill tone="neutral" dot={false}>{typeOf(t)}</StatusPill>
                    </td>
                    <td className={td}>
                      <StatusPill tone="amber" className="capitalize">{t.status || "pending"}</StatusPill>
                    </td>
                    <td className={`${td} whitespace-nowrap text-[12.5px] text-ink-3 tabular-nums`}>
                      {new Date(t.created_date?.seconds ? t.created_date.seconds * 1000 : t.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </td>
                    <td className={`${td} text-right`}>
                      <div className="flex items-center justify-end gap-1">
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-emerald-400" aria-label="Mark done" title="Mark done" onClick={() => complete(t)}>
                          <Check aria-hidden="true" />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-red-400" aria-label="Delete action" title="Delete" onClick={() => remove(t)}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
      </Section>

      <NewManualActionDialog
        open={showNew}
        onOpenChange={setShowNew}
        accountId={accountId}
        assignees={assignees}
        members={members}
        onCreated={() => load()}
      />
    </Page>
  );
}
