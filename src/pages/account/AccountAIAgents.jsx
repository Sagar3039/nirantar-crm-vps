import { useState, useEffect } from "react";
import { Bot, Plus } from "lucide-react";

import { useParams } from "react-router-dom";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";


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

export default function AccountAIAgents() {
  const { accountId } = useParams();
  const [agents, setAgents] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [form, setForm] = useState({ name: "", type: "lead_qualifier" });

  const loadAgents = () => {
    _getDocs("AIAgent", { sub_account_id: accountId }).then(res => {
      setAgents(res || []);
    }).catch(() => setAgents([]));
  };

  useEffect(() => {
    loadAgents();
  }, [accountId]);

  const handleCreate = async (e) => {
    e.preventDefault();
    await _addDoc("AIAgent", { ...form, status: "inactive", sub_account_id: accountId });
    setIsModalOpen(false);
    setForm({ name: "", type: "lead_qualifier" });
    loadAgents();
  };

  const toggleStatus = async (agent) => {
    const newStatus = agent.status === "active" ? "inactive" : "active";
    await _updateDoc("AIAgent", agent.id, { status: newStatus });
    loadAgents();
  };

  const list = agents || [];
  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const selectCls =
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

  return (
    <Page>
      <PageHeader
        title="AI Agents"
        description="Agents that qualify leads, book appointments and answer support questions."
        actions={
          <Button size="sm" onClick={() => setIsModalOpen(true)}>
            <Plus aria-hidden="true" />
            New Agent
          </Button>
        }
      />

      <Section flush title="All Agents" description={`${list.length} agent${list.length === 1 ? "" : "s"} · ${list.filter((a) => a.status === "active").length} active`}>
        {list.length === 0 ? (
          <EmptyState
            className="border-t border-line"
            icon={Bot}
            title="No agents yet"
            body="Create an agent and choose what it should handle. Agents start inactive until you turn them on."
            action={
              <Button variant="outline" size="sm" onClick={() => setIsModalOpen(true)}>
                <Plus aria-hidden="true" />
                New Agent
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {list.map((agent) => (
              <li key={agent.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 transition-colors hover:bg-surface-2">
                <Bot aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-ink">{agent.name}</p>
                  <p className="text-[12px] capitalize text-ink-3">{(agent.type || "").replace("_", " ")}</p>
                </div>
                <StatusPill tone={agent.status === "active" ? "green" : "neutral"} className="capitalize">{agent.status}</StatusPill>
                <div className="flex gap-1.5">
                  <Button variant="ghost" size="sm">Configure</Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className={cn("w-[96px]", agent.status === "active" && "hover:text-red-300")}
                    onClick={() => toggleStatus(agent)}
                  >
                    {agent.status === "active" ? "Deactivate" : "Activate"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New Agent</DialogTitle>
            <DialogDescription>The agent is created inactive. Turn it on when it is ready.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div>
              <label htmlFor="ai-name" className={fieldLabel}>Name</label>
              <Input id="ai-name" required type="text" autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Front desk assistant" />
            </div>
            <div>
              <label htmlFor="ai-type" className={fieldLabel}>Type</label>
              <select id="ai-type" className={selectCls} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                <option value="lead_qualifier">Lead Qualifier</option>
                <option value="appointment_setter">Appointment Setter</option>
                <option value="support">Support</option>
              </select>
            </div>
            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setIsModalOpen(false)}>Cancel</Button>
              <Button type="submit">Create Agent</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
