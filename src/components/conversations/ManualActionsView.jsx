import { useState, useEffect, useMemo, useRef } from "react";
import { Check, Trash2, Plus, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { collection, getCountFromServer, getDocs, limit, orderBy, query, startAfter, where } from "firebase/firestore";
import { _updateDoc, _deleteDoc, _addDoc } from "@/lib/firestoreCrud";
import { accountOnVps, vpsList } from "@/lib/vpsRecords";
import { auth, db } from "@/lib/firebase";
import { getContactsByIds, loadAccountContacts } from "@/lib/contactsData";
import useContactSearch from "@/components/conversations/useContactSearch";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, Toolbar, NativeSelect, EmptyState, StatusPill, Pagination, FormDialog, Field, SearchInput, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { listAssignees } from "@/lib/crmApi";
import { resolveAssignee } from "@/lib/assignees";
import { taskAssignee } from "@/lib/taskFields";

const contactLabel = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.phone || c.email || "Unnamed contact";

/** "New Manual Action": a pending task Activity (type "task") for a person to call or text a contact. */
function NewManualActionDialog({ open, onOpenChange, accountId, assignees, members = [], onCreated }) {
  // Every contact of a small sub-account; the newest ones of a large one, where `search` asks the server.
  const [contacts, setContacts] = useState([]);
  const [complete, setComplete] = useState(true);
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
    loadAccountContacts(accountId, { preview: 200 })
      .then((res) => {
        setContacts([...res.contacts].sort((a, b) => contactLabel(a).localeCompare(contactLabel(b))));
        setComplete(res.complete);
      })
      .catch(() => setContacts([]))
      .finally(() => setLoadingContacts(false));
  }, [open, accountId, me?.email]);

  const { results: hits, searching } = useContactSearch(accountId, search, { enabled: open && !complete, max: 50 });
  // Found contacts stay known, so the chosen one is still there after the search text changes.
  useEffect(() => {
    if (!hits.length) return;
    setContacts((prev) => [...new Map([...prev, ...hits].map((c) => [c.id, c])).values()].sort((a, b) => contactLabel(a).localeCompare(contactLabel(b))));
  }, [hits]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const found = new Set(hits.map((c) => c.id));
    const list = q ? contacts.filter((c) => found.has(c.id) || c.id === contactId || `${contactLabel(c)} ${c.phone || ""} ${c.email || ""}`.toLowerCase().includes(q)) : contacts;
    return list.slice(0, 200);
  }, [contacts, search, hits, contactId]);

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
            <option value="">{loadingContacts ? "Loading contacts…" : searching ? "Searching…" : matches.length ? "Choose a contact…" : "No contacts match"}</option>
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
/** Pending tasks read at a time (a workflow can queue one for every contact); "Load more" reads the next ones. */
const TASK_PAGE = 300;

const pendingTasks = (accountId, ...rest) => query(
  collection(db, "Activity"),
  where("sub_account_id", "==", accountId), where("type", "==", "task"), where("status", "==", "pending"),
  ...rest
);
/**
 * All pending tasks when one page holds them; otherwise the oldest first, page by page (without its index, still
 * building, in no particular order). `more`: there are others after the last one.
 */
async function readTasks(accountId, after) {
  // a sub-account on the VPS: its pending tasks from /activities (newest 1,000), shaped like a snapshot
  if (accountOnVps(accountId)) {
    const docs = await vpsList(accountId, "Activity", { type: "task", status: "pending" });
    return { docs: docs.map((t) => ({ id: t.id, data: () => t })), more: false };
  }
  if (!after) {
    const all = await getDocs(pendingTasks(accountId, limit(TASK_PAGE + 1)));
    if (all.docs.length <= TASK_PAGE) return { docs: all.docs, more: false };
  }
  const page = (...order) => getDocs(pendingTasks(accountId, ...order, ...(after ? [startAfter(after)] : []), limit(TASK_PAGE)));
  const snap = await page(orderBy("created_date", "asc")).catch((err) => {
    if (!String(err?.code || "").includes("failed-precondition")) throw err;
    return page();
  });
  return { docs: snap.docs, more: snap.docs.length >= TASK_PAGE };
}

const millis = (v) => (v?.seconds ? v.seconds * 1000 : new Date(v).getTime()) || 0;
const byDue = (a, b) => millis(a.due_date || a.created_date) - millis(b.due_date || b.created_date);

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
  const [more, setMore] = useState({ after: null, loading: false }); // after: the last task read when there are others
  const [total, setTotal] = useState(null); // every pending task of the sub-account, counted when not all are loaded
  const [contacts, setContacts] = useState(() => new Map()); // the contacts of the tasks on screen (null: gone)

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

  const accountRef = useRef(accountId);
  accountRef.current = accountId;
  /** Reads the first tasks, or the ones after `after`. */
  const load = async (after = null) => {
    if (after) setMore((m) => ({ ...m, loading: true }));
    else setLoading(true);
    try {
      const res = await readTasks(accountId, after);
      if (accountRef.current !== accountId) return;
      const found = res.docs.map((d) => ({ id: d.id, ...d.data() }));
      setTasks((prev) => [...new Map([...(after ? prev : []), ...found].map((t) => [t.id, t])).values()].sort(byDue));
      const last = res.more ? res.docs[res.docs.length - 1] : null;
      setMore({ after: last, loading: false });
      if (last && !after) {
        getCountFromServer(pendingTasks(accountId))
          .then((c) => { if (accountRef.current === accountId) setTotal(Number(c.data().count) || 0); })
          .catch(() => setTotal(null));
      }
    } catch (err) {
      if (accountRef.current !== accountId) return;
      console.warn("Manual actions:", err?.code || err?.message);
      toast.error("Could not load the manual actions. Check your connection and try again.");
      setMore((m) => ({ ...m, loading: false }));
    }
    setLoading(false);
  };

  useEffect(() => {
    setTasks([]);
    setTotal(null);
    setMore({ after: null, loading: false });
    setContacts(new Map());
    load();
  }, [accountId]);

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

  // The contacts of the tasks on screen, by id: their names as they are now (tasks may have been saved without one).
  const pageContactIds = paginated.map((t) => t.contact_id).filter((id) => id && !contacts.has(id)).join("|");
  useEffect(() => {
    if (!accountId || !pageContactIds) return undefined;
    let alive = true;
    const ids = [...new Set(pageContactIds.split("|"))];
    getContactsByIds(accountId, ids).then((found) => {
      if (alive) setContacts((prev) => new Map([...prev, ...ids.map((id) => [id, found.get(id) || null])]));
    }).catch(() => {});
    return () => { alive = false; };
  }, [accountId, pageContactIds]);
  const contactNameOf = (t) => {
    const c = contacts.get(t.contact_id);
    return c ? contactLabel(c) : t.contact_name || "—";
  };

  const complete = async (t) => {
    await _updateDoc("Activity", t.id, { status: "completed" });
    setTasks(p => p.filter(x => x.id !== t.id));
    toast.success("Action completed");
  };

  const remove = async (t) => {
    if (!(await confirmAction({ title: "Delete this manual action?", description: `The ${typeOf(t) === "Task" ? "" : `${typeOf(t) === "SMS" ? "SMS" : "call"} `}task for ${contacts.get(t.contact_id) ? contactNameOf(t) : t.contact_name || "this contact"} is removed. This cannot be undone.`, confirmText: "Delete Action", tone: "danger" }))) return;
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
                    <td className={`${td} font-medium text-ink`}>{contactNameOf(t)}</td>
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
        {more.after && (
          <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
            <p>The {tasks.length.toLocaleString()} oldest pending actions{total ? ` of ${total.toLocaleString()}` : ""} are loaded.</p>
            <Button type="button" variant="outline" size="sm" disabled={more.loading} onClick={() => load(more.after)}>
              {more.loading ? "Loading…" : "Load more"}
            </Button>
          </div>
        )}
      </Section>

      <NewManualActionDialog
        open={showNew}
        onOpenChange={setShowNew}
        accountId={accountId}
        assignees={assignees}
        members={members}
        onCreated={(task) => setTasks((p) => [...p.filter((t) => t.id !== task.id), task].sort(byDue))}
      />
    </Page>
  );
}
