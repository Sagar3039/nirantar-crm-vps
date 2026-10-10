import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Store, Star, Check } from "lucide-react";
import { toast } from "sonner";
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

const apps = [
  { id: "gbp", name: "Google Business Profile", category: "Reviews", desc: "Manage your Google Business Profile within your CRM.", rating: 4.8, installs: "12k+", color: "bg-blue-500" },
  { id: "fb_messenger", name: "Facebook Messenger", category: "Messaging", desc: "Connect with prospects via Messenger and sync leads.", rating: 4.6, installs: "9k+", color: "bg-blue-600" },
  { id: "whatsapp", name: "WhatsApp Business", category: "Messaging", desc: "Integrate WhatsApp for instant, real-time communication.", rating: 4.9, installs: "20k+", color: "bg-green-500" },
  { id: "stripe", name: "Stripe Payments", category: "Payments", desc: "Connect Stripe to start accepting payments easily.", rating: 4.7, installs: "15k+", color: "bg-purple-600" },
  { id: "wordpress", name: "WordPress", category: "Sites", desc: "Move your WordPress site to our blazing fast hosting.", rating: 4.5, installs: "8k+", color: "bg-blue-400" },
  { id: "listings_ai", name: "Listings AI", category: "Marketing", desc: "Boost your online presence with AI-powered listings.", rating: 4.4, installs: "5k+", color: "bg-orange-500" },
];

export default function AccountAppMarketplace() {
  const { accountId } = useParams();
  const [subAccount, setSubAccount] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchSubAccount();
  }, [accountId]);

  const fetchSubAccount = async () => {
    try {
      const res = await _getDoc("SubAccount", accountId);
      setSubAccount(res);
    } catch (err) {
      toast.error("Failed to fetch sub-account details");
    } finally {
      setLoading(false);
    }
  };

  const toggleConnection = async (appId) => {
    if (!subAccount) return;
    const connected = subAccount.connected_apps || [];
    const isConnected = connected.includes(appId);

    let newConnected;
    if (isConnected) {
      newConnected = connected.filter(id => id !== appId);
    } else {
      newConnected = [...connected, appId];
    }

    try {
      const updated = await _updateDoc("SubAccount", accountId, { connected_apps: newConnected });
      setSubAccount(updated);
      toast.success(`App ${isConnected ? "disconnected" : "connected"} successfully`);
    } catch (err) {
      toast.error("Failed to update app connection");
    }
  };

  if (loading) {
    return <div className="p-8">Loading apps...</div>;
  }

  const connectedApps = subAccount?.connected_apps || [];

  return (
    <div className="p-8 space-y-6">
      <div>
        <h1 className="text-2xl font-bold">App Marketplace</h1>
        <p className="text-sm text-muted-foreground mt-1">Browse and install apps to extend your account capabilities</p>
      </div>

      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 bg-muted rounded-xl px-4 py-2.5 flex-1 max-w-sm">
          <Store className="w-4 h-4 text-muted-foreground" />
          <input placeholder="Search apps..." className="bg-transparent text-sm outline-none w-full placeholder:text-muted-foreground" />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {apps.map(app => {
          const isConnected = connectedApps.includes(app.id);
          return (
            <div key={app.id} className="bg-card border border-border rounded-2xl p-5 hover:shadow-md transition-shadow">
              <div className="flex items-start gap-3 mb-3">
                <div className={`w-12 h-12 ${app.color} rounded-xl flex items-center justify-center text-white font-bold text-lg flex-shrink-0`}>
                  {app.name[0]}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm">{app.name}</p>
                  <span className="text-xs bg-muted px-2 py-0.5 rounded-full text-muted-foreground">{app.category}</span>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mb-4 leading-relaxed">{app.desc}</p>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Star className="w-3.5 h-3.5 fill-yellow-400 text-yellow-400" />
                  <span>{app.rating}</span>
                  <span>· {app.installs} installs</span>
                </div>
                <button
                  onClick={() => toggleConnection(app.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1 ${
                    isConnected
                      ? "bg-green-100 text-green-700 hover:bg-green-200 border border-green-200"
                      : "bg-primary text-white hover:bg-primary/90"
                  }`}
                >
                  {isConnected && <Check className="w-3 h-3" />}
                  {isConnected ? "Connected" : "Connect"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}