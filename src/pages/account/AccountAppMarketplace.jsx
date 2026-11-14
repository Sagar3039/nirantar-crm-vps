import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Store, Search } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, EmptyState, StatusPill, Toolbar } from "@/components/app/kit";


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
  { id: "gbp", name: "Google Business Profile", mark: "G", category: "Reviews", desc: "Reply to reviews and update your Google listing without leaving the CRM." },
  { id: "fb_messenger", name: "Facebook Messenger", mark: "Fm", category: "Messaging", desc: "Answer Messenger chats in Conversations and save new leads as contacts." },
  { id: "whatsapp", name: "WhatsApp Business", mark: "Wa", category: "Messaging", desc: "Send and receive WhatsApp messages from the shared inbox." },
  { id: "stripe", name: "Stripe", mark: "S", category: "Payments", desc: "Take card payments on invoices, order forms and memberships." },
  { id: "wordpress", name: "WordPress", mark: "W", category: "Sites", desc: "Host your WordPress site alongside your funnels and forms." },
  { id: "listings_ai", name: "Listings AI", mark: "La", category: "Marketing", desc: "Keep your business details consistent across online directories." },
];

export default function AccountAppMarketplace() {
  const { accountId } = useParams();
  const [subAccount, setSubAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");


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
    return (
      <Page>
        <PageHeader title="App Marketplace" description="Loading…" />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="panel h-[168px] animate-pulse" />)}
        </div>
      </Page>
    );
  }

  const connectedApps = subAccount?.connected_apps || [];
  const q = search.trim().toLowerCase();
  const visibleApps = apps.filter(
    (a) => !q || a.name.toLowerCase().includes(q) || a.category.toLowerCase().includes(q) || a.desc.toLowerCase().includes(q)
  );

  return (
    <Page>
      <PageHeader
        title="App Marketplace"
        description="Connect the tools this account already uses."
        actions={<span className="text-[13px] text-ink-3 tabular-nums">{connectedApps.length} of {apps.length} connected</span>}
      />

      <Toolbar>
        <div className="relative w-full max-w-xs">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" />
          <Input
            type="search"
            aria-label="Search apps"
            autoComplete="off"
            placeholder="Search apps…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      </Toolbar>

      {visibleApps.length === 0 ? (
        <Section>
          <EmptyState
            compact
            icon={Store}
            title={`No apps match "${search}"`}
            body="Try a different name or category."
            action={<Button variant="outline" size="sm" onClick={() => setSearch("")}>Clear Search</Button>}
          />
        </Section>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visibleApps.map((app) => {
            const isConnected = connectedApps.includes(app.id);
            return (
              <li key={app.id} className="panel flex flex-col p-5 transition-colors hover:border-line-2">
                <div className="flex items-start gap-3">
                  <div
                    aria-hidden="true"
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-line-2 bg-surface-3 text-[13px] font-semibold tracking-[-0.01em] text-ink"
                  >
                    {app.mark}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="truncate text-[14px] font-semibold text-ink">{app.name}</h3>
                      {isConnected && <StatusPill tone="green">Connected</StatusPill>}
                    </div>
                    <p className="mt-0.5 text-[12px] text-ink-3">{app.category}</p>
                  </div>
                </div>
                <p className="mt-3 flex-1 text-[13px] leading-5 text-ink-2">{app.desc}</p>
                <div className="mt-4 flex justify-end border-t border-line pt-4">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => toggleConnection(app.id)}
                    aria-label={`${isConnected ? "Disconnect" : "Connect"} ${app.name}`}
                  >
                    {isConnected ? "Disconnect" : "Connect"}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}
