import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  listSnapshots,
  restoreSettingsSnapshot,
  restoreContactsSnapshot,
  captureSettingsSnapshot,
  captureContactsSnapshot
} from "@/utils/versionHistory";
import { toast } from "sonner";
import {
  History, RotateCcw, Plus, Trash2, Settings as SettingsIcon,
  Users, Loader2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import { _getDocs, _deleteDoc } from "@/lib/firestoreCrud";
import { confirmAction } from "@/components/app/confirm";

function fmt(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

export default function VersionHistory() {
  const { accountId } = useParams();
  const [scope, setScope] = useState("settings");
  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null); // snapshot id being restored
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    const list = await listSnapshots(accountId, scope);
    setSnapshots(list);
    setLoading(false);
  };

  useEffect(() => {
    load();
     
  }, [accountId, scope]);

  const handleRestore = async (snap) => {
    const label = scope === "settings" ? "settings" : "contacts";
    if (!(await confirmAction({ title: `Restore this ${label} snapshot?`, description: `The current ${label} are overwritten with the snapshot from ${fmt(snap.created_date)}.`, confirmText: "Restore Snapshot", tone: "default" }))) return;
    setBusy(snap.id);
    try {
      if (scope === "settings") {
        await restoreSettingsSnapshot(accountId, snap);
        toast.success("Settings restored from snapshot");
      } else {
        const n = await restoreContactsSnapshot(snap);
        toast.success(`Restored ${n} contact${n !== 1 ? "s" : ""} from snapshot`);
      }
    } catch (e) {
      console.error(e);
      toast.error("Restore failed");
    } finally {
      setBusy(null);
    }
  };

  const handleCreateManual = async () => {
    setCreating(true);
    try {
      if (scope === "settings") {
        await captureSettingsSnapshot(accountId, "Manual settings snapshot");
        toast.success("Settings snapshot captured");
      } else {
        const res = await _getDocs("Contact", { sub_account_id: accountId });
        await captureContactsSnapshot(accountId, res || [], `Manual snapshot (${(res || []).length} contacts)`);
        toast.success("Contacts snapshot captured");
      }
      await load();
    } catch (e) {
      console.error(e);
      toast.error("Failed to create snapshot");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (snap) => {
    if (!(await confirmAction({ title: "Delete this snapshot?", description: "The snapshot is permanently deleted. This cannot be undone.", confirmText: "Delete Snapshot" }))) return;
    try {
      await _deleteDoc("VersionSnapshot", snap.id);
      setSnapshots(prev => prev.filter(s => s.id !== snap.id));
      toast.success("Snapshot deleted");
    } catch (e) {
      toast.error("Failed to delete snapshot");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Version History"
        description="Snapshots are taken before settings changes and bulk contact actions. Restore one to roll back."
        actions={
          <Button type="button" size="sm" onClick={handleCreateManual} disabled={creating}>
            {creating ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Plus aria-hidden="true" className="w-4 h-4" />}
            {creating ? "Capturing…" : "Capture Snapshot"}
          </Button>
        }
      >
        <PageTabs
          value={scope}
          onChange={setScope}
          items={[
            { key: "settings", label: "Account Settings", icon: SettingsIcon },
            { key: "contacts", label: "Contacts Data", icon: Users }
          ]}
        />
      </PageHeader>

      {/* Snapshot list */}
      <Section flush>
        {loading ? (
          <div className="flex items-center justify-center py-16 text-ink-4">
            <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin" />
            <span className="sr-only">Loading…</span>
          </div>
        ) : snapshots.length === 0 ? (
          <EmptyState
            icon={History}
            title="No snapshots yet"
            body="A snapshot is saved each time you change settings. Capture one now to keep the current state."
          />
        ) : (
          <ul className="divide-y divide-line">
          {snapshots.map(snap => (
            <li
              key={snap.id}
              className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-surface-2"
            >
              <div className="min-w-0 flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center flex-shrink-0">
                  {scope === "settings" ? <SettingsIcon aria-hidden="true" className="w-4 h-4" /> : <Users aria-hidden="true" className="w-4 h-4" />}
                </div>
                <div className="min-w-0">
                  <p className="text-[13.5px] font-medium text-ink truncate">{snap.summary || (scope === "settings" ? "Settings snapshot" : "Contacts snapshot")}</p>
                  <p className="text-[12px] text-ink-3 mt-0.5 tabular-nums">
                    {fmt(snap.created_date)} · by {snap.created_by_name || "System"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => handleRestore(snap)}
                  disabled={busy === snap.id}
                  className="flex items-center gap-1 h-7 px-2.5 text-[12.5px] font-medium text-ink-2 border border-line-2 hover:bg-surface-3 hover:text-ink rounded-md transition-colors disabled:opacity-60"
                  title="Restore this snapshot"
                >
                  {busy === snap.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw aria-hidden="true" className="w-3.5 h-3.5" />}
                  Restore
                </button>
                <button aria-label="Delete snapshot"
                  type="button"
                  onClick={() => handleDelete(snap)}
                  className="p-1.5 text-ink-3 hover:text-red-300 hover:bg-surface-3 rounded-lg transition-colors"
                  title="Delete snapshot"
                >
                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              </div>
            </li>
          ))}
          </ul>
        )}
      </Section>
    </div>
  );
}