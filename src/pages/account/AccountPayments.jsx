import { useState, useEffect } from "react";
import { DollarSign, CreditCard, TrendingUp, Plus, X } from "lucide-react";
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

export default function AccountPayments() {
  const { accountId } = useParams();
  const [payments, setPayments] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [form, setForm] = useState({ amount: 0, currency: "USD", status: "completed", description: "", payment_method: "manual" });

  const loadPayments = () => {
    _getDocs("Payment", { sub_account_id: accountId }).then(res => {
      setPayments(res || []);
    }).catch(() => setPayments([]));
  };

  useEffect(() => {
    loadPayments();
  }, [accountId]);

  const handleCreate = async (e) => {
    e.preventDefault();
    await _addDoc("Payment", { ...form, amount: Number(form.amount), sub_account_id: accountId });
    setIsModalOpen(false);
    setForm({ amount: 0, currency: "USD", status: "completed", description: "", payment_method: "manual" });
    loadPayments();
  };

  const paymentList = payments || [];
  const totalRevenue = paymentList.filter(p => p.status === 'completed').reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);
  const pendingRevenue = paymentList.filter(p => p.status === 'pending').reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Payments</h1>
        <div className="flex gap-2">
          <button onClick={() => alert("Coming soon!")} className="px-4 py-2 bg-muted text-foreground rounded-xl text-sm font-medium hover:bg-muted/80 transition-colors">
            Connect Stripe
          </button>
          <button onClick={() => setIsModalOpen(true)} className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors">
            <Plus className="w-4 h-4" /> Record Manual Payment
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          { label: "Total Revenue", value: `$${totalRevenue.toFixed(2)}`, icon: DollarSign, color: "text-green-500", bg: "bg-green-50" },
          { label: "Pending", value: `$${pendingRevenue.toFixed(2)}`, icon: CreditCard, color: "text-yellow-500", bg: "bg-yellow-50" },
          { label: "This Month", value: `$${totalRevenue.toFixed(2)}`, icon: TrendingUp, color: "text-blue-500", bg: "bg-blue-50" },
        ].map((s, i) => (
          <div key={i} className="bg-card border border-border rounded-xl p-5">
            <div className={`w-10 h-10 rounded-xl ${s.bg} flex items-center justify-center mb-3`}>
              <s.icon className={`w-5 h-5 ${s.color}`} />
            </div>
            <p className="text-2xl font-bold">{s.value}</p>
            <p className="text-xs text-muted-foreground mt-1">{s.label}</p>
          </div>
        ))}
      </div>

      <div className="bg-card border border-border rounded-xl p-6">
        <h2 className="text-sm font-semibold mb-4">Recent Transactions</h2>
        {paymentList.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">
            <CreditCard className="w-12 h-12 mx-auto opacity-20 mb-3" />
            <p className="text-sm">No transactions yet</p>
          </div>
        ) : (
          <div className="space-y-4">
            {paymentList.map(payment => (
              <div key={payment.id} className="flex items-center justify-between p-4 border border-border rounded-xl">
                <div>
                  <p className="font-medium text-sm">{payment.description || 'Manual Payment'}</p>
                  <p className="text-xs text-muted-foreground mt-1">{payment.status}</p>
                </div>
                <div className="font-semibold">
                  {payment.currency || 'USD'} {Number(payment.amount || 0).toFixed(2)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 relative">
            <button onClick={() => setIsModalOpen(false)} className="absolute top-4 right-4 text-muted-foreground hover:text-foreground">
              <X className="w-5 h-5" />
            </button>
            <h2 className="text-lg font-bold mb-4">Record Manual Payment</h2>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Amount</label>
                <input required type="number" step="0.01" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Currency</label>
                <input required type="text" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Description</label>
                <input type="text" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </div>
              <button type="submit" className="w-full py-2 bg-primary text-white rounded-xl font-medium hover:bg-primary/90">
                Record Payment
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}