import { useState, useEffect } from "react";
import { Bot, Plus, X } from "lucide-react";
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

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">AI Agents</h1>
        <button onClick={() => setIsModalOpen(true)} className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors">
          <Plus className="w-4 h-4" /> New Agent
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(agents || []).map((agent) => (
          <div key={agent.id} className="bg-card border border-border rounded-xl p-5 hover:shadow-sm transition-shadow">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center flex-shrink-0">
                <Bot className="w-5 h-5 text-primary" />
              </div>
              <div className="flex-1">
                <p className="font-semibold text-sm">{agent.name}</p>
                <p className="text-xs text-muted-foreground mt-1 capitalize">{agent.type.replace('_', ' ')}</p>
              </div>
              <span className={`text-xs px-2 py-1 rounded-full font-medium ${agent.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-700'}`}>
                {agent.status}
              </span>
            </div>
            <div className="mt-4 flex gap-2">
              <button className="flex-1 px-3 py-2 bg-muted text-sm rounded-lg hover:bg-muted/80 transition-colors font-medium">Configure</button>
              <button onClick={() => toggleStatus(agent)} className={`flex-1 px-3 py-2 text-white text-sm rounded-lg transition-colors font-medium ${agent.status === 'active' ? 'bg-red-500 hover:bg-red-600' : 'bg-primary hover:bg-primary/90'}`}>
                {agent.status === 'active' ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          </div>
        ))}
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 relative">
            <button onClick={() => setIsModalOpen(false)} className="absolute top-4 right-4 text-muted-foreground hover:text-foreground">
              <X className="w-5 h-5" />
            </button>
            <h2 className="text-lg font-bold mb-4">New AI Agent</h2>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Name</label>
                <input required type="text" className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Type</label>
                <select className="w-full px-3 py-2 border border-border rounded-xl bg-background" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  <option value="lead_qualifier">Lead Qualifier</option>
                  <option value="appointment_setter">Appointment Setter</option>
                  <option value="support">Support</option>
                </select>
              </div>
              <button type="submit" className="w-full py-2 bg-primary text-white rounded-xl font-medium hover:bg-primary/90">
                Create Agent
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}