import { useState, useEffect } from "react";
import { Lock, Plus } from "lucide-react";

import { useParams } from "react-router-dom";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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

export default function AccountMemberships() {
  const { accountId } = useParams();
  const [memberships, setMemberships] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", price: 0, currency: "USD", interval: "monthly", status: "active" });

  const loadMemberships = () => {
    _getDocs("Membership", { sub_account_id: accountId }).then(res => {
      setMemberships(res || []);
    }).catch(() => setMemberships([]));
  };

  useEffect(() => {
    loadMemberships();
  }, [accountId]);

  const handleCreate = async (e) => {
    e.preventDefault();
    await _addDoc("Membership", { ...form, price: Number(form.price), sub_account_id: accountId });
    setIsModalOpen(false);
    setForm({ name: "", description: "", price: 0, currency: "USD", interval: "monthly", status: "active" });
    loadMemberships();
  };

  const toggleStatus = async (membership) => {
    const newStatus = membership.status === "active" ? "inactive" : "active";
    await _updateDoc("Membership", membership.id, { status: newStatus });
    loadMemberships();
  };

  const membershipList = memberships || [];

  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const selectCls =
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";
  const intervalLabel = (i) => (i === "yearly" ? "year" : i === "one_time" ? "one time" : "month");

  return (
    <Page>
      <PageHeader
        title="Memberships"
        description="Create plans that give clients access to content with recurring billing."
        actions={
          <Button size="sm" onClick={() => setIsModalOpen(true)}>
            <Plus aria-hidden="true" />
            Create Plan
          </Button>
        }
      />

      {membershipList.length === 0 ? (
        <Section>
          <EmptyState
            icon={Lock}
            title="No membership plans yet"
            body="Create a plan to sell access to courses or members-only content."
            action={
              <Button variant="outline" size="sm" onClick={() => setIsModalOpen(true)}>
                <Plus aria-hidden="true" />
                Create Plan
              </Button>
            }
          />
        </Section>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {membershipList.map((plan) => (
            <article key={plan.id} className="panel flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-[14px] font-semibold text-ink">{plan.name}</h3>
                <StatusPill tone={plan.status === "active" ? "green" : "neutral"} className="capitalize">{plan.status}</StatusPill>
              </div>
              <p className="mt-1 line-clamp-2 min-h-[40px] text-[13px] leading-5 text-ink-3">{plan.description}</p>
              <p className="mt-4 flex items-baseline gap-1">
                <span className="text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-ink">
                  {plan.currency || "USD"} {Number(plan.price || 0).toFixed(2)}
                </span>
                <span className="text-[13px] text-ink-3">/ {intervalLabel(plan.interval)}</span>
              </p>
              <div className="mt-5 flex gap-2 border-t border-line pt-4">
                <Button variant="outline" size="sm" className="flex-1">Edit Plan</Button>
                <Button
                  variant={plan.status === "active" ? "ghost" : "outline"}
                  size="sm"
                  className={cn("flex-1", plan.status === "active" && "hover:text-red-300")}
                  onClick={() => toggleStatus(plan)}
                >
                  {plan.status === "active" ? "Deactivate" : "Activate"}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}

      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create Plan</DialogTitle>
            <DialogDescription>Set the price and how often members are billed.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div>
              <label htmlFor="mp-name" className={fieldLabel}>Plan Name</label>
              <Input id="mp-name" required type="text" autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Gold membership" />
            </div>
            <div>
              <label htmlFor="mp-desc" className={fieldLabel}>Description</label>
              <Textarea id="mp-desc" required className="h-20 resize-none" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="mp-price" className={fieldLabel}>Price</label>
                <Input id="mp-price" required type="number" inputMode="decimal" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
              </div>
              <div>
                <label htmlFor="mp-currency" className={fieldLabel}>Currency</label>
                <Input id="mp-currency" required type="text" autoComplete="off" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </div>
            </div>
            <div>
              <label htmlFor="mp-interval" className={fieldLabel}>Billing Interval</label>
              <select id="mp-interval" className={selectCls} value={form.interval} onChange={(e) => setForm({ ...form, interval: e.target.value })}>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
                <option value="one_time">One time</option>
              </select>
            </div>
            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setIsModalOpen(false)}>Cancel</Button>
              <Button type="submit">Create Plan</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
