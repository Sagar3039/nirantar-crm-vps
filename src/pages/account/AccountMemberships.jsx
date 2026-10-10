import { useState, useEffect } from "react";
import { Lock, Plus, X, Tag } from "lucide-react";
import { useParams } from "react-router-dom";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";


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

  return (
    <div className="p-8">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Memberships</h1>
          <p className="text-sm text-muted-foreground mt-1">Create and manage membership plans for your clients</p>
        </div>
        <button onClick={() => setIsModalOpen(true)} className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors">
          <Plus className="w-4 h-4" /> Create Plan
        </button>
      </div>

      {membershipList.length === 0 ? (
        <div className="bg-card border border-border rounded-2xl p-16 text-center text-muted-foreground">
          <Lock className="w-12 h-12 mx-auto mb-4 opacity-20" />
          <h2 className="text-lg font-semibold text-foreground mb-2">No Memberships Yet</h2>
          <p className="text-sm max-w-sm mx-auto">Create membership plans to offer exclusive content and recurring billing to your customers.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {membershipList.map((plan) => (
            <div key={plan.id} className="bg-card border border-border rounded-xl p-6 hover:shadow-md transition-shadow relative overflow-hidden">
              <div className="flex items-center justify-between mb-4">
                <div className="w-12 h-12 bg-primary/10 rounded-xl flex items-center justify-center">
                  <Tag className="w-6 h-6 text-primary" />
                </div>
                <span className={`text-xs px-3 py-1 rounded-full font-medium ${plan.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-700'}`}>
                  {plan.status}
                </span>
              </div>
              <h3 className="text-lg font-bold mb-1">{plan.name}</h3>
              <p className="text-sm text-muted-foreground mb-4 h-10 line-clamp-2">{plan.description}</p>
              <div className="flex items-baseline gap-1 mb-6">
                <span className="text-2xl font-bold">{plan.currency || 'USD'} {Number(plan.price || 0).toFixed(2)}</span>
                <span className="text-muted-foreground text-sm">/{plan.interval ? plan.interval.replace('_', ' ') : 'monthly'}</span>
              </div>
              <div className="flex gap-2">
                <button className="flex-1 px-4 py-2 bg-muted text-sm font-medium rounded-lg hover:bg-muted/80 transition-colors">Edit</button>
                <button onClick={() => toggleStatus(plan)} className={`flex-1 px-4 py-2 text-sm font-medium rounded-lg text-white transition-colors ${plan.status === 'active' ? 'bg-red-500 hover:bg-red-600' : 'bg-primary hover:bg-primary/90'}`}>
                  {plan.status === 'active' ? 'Deactivate' : 'Activate'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 relative">
            <button onClick={() => setIsModalOpen(false)} className="absolute top-4 right-4 text-muted-foreground hover:text-foreground">
              <X className="w-5 h-5" />
            </button>
            <h2 className="text-lg font-bold mb-4">Create Membership Plan</h2>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Plan Name</label>
                <input required type="text" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Description</label>
                <textarea required className="w-full px-3 py-2 border border-border rounded-xl bg-background h-20 resize-none" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}></textarea>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-1">Price</label>
                  <input required type="number" step="0.01" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Currency</label>
                  <input required type="text" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Billing Interval</label>
                <select className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.interval} onChange={(e) => setForm({ ...form, interval: e.target.value })}>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                  <option value="one_time">One Time</option>
                </select>
              </div>
              <button type="submit" className="w-full py-2 bg-primary text-white rounded-xl font-medium hover:bg-primary/90">
                Create Plan
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}