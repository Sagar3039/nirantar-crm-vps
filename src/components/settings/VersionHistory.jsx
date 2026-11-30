import { useEffect, useState } from "react";
import { useOutletContext, useParams } from "react-router-dom";
import {
  listSnapshots,
  restoreSettingsSnapshot,
  restoreContactsSnapshot,
  captureSettingsSnapshotResult,
  captureContactsSnapshotResult,
  isPermissionDenied,
  snapshotTime,
  SNAPSHOT_DENIED
} from "@/utils/versionHistory";
import { toast } from "sonner";
import {
  History, RotateCcw, Plus, Trash2, Settings as SettingsIcon,
  Users, Loader2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import { _deleteDoc } from "@/lib/firestoreCrud";
import { createContact, updateContact, writesToPostgres } from "@/lib/contactsWrite";
import { pgGetContact } from "@/lib/contactsApi";
import { SMALL_ACCOUNT_MAX, countContacts, loadAccountContacts } from "@/lib/contactsData";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";

function fmt(ts) {
  const ms = snapshotTime(ts);
  if (ms === null) return "—";
  return new Date(ms).toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

const ADMIN_ONLY = "Only account admins can capture snapshots";
const CAPTURE_FAILED = "Couldn't capture the snapshot. Try again.";

export default function VersionHistory() {
  const { accountId } = useParams();
  const { user } = useAuth();
  // SubAccountLayout hands down who is an admin here (sub-account admin/owner role, the owner, the agency owner of this
  // sub-account's agency, platform admins); the fallback only keeps the page safe if it is mounted elsewhere.
  const access = useOutletContext()?.subAccountAccess;
  const fallbackScoped = access ? null : getScopedUser(user, accountId);
  const isAdmin = access ? Boolean(access.isAdmin) : Boolean(user?.isPlatformAdmin || fallbackScoped?.isSubAccountAdmin);
  const isViewer = !isAdmin && (access ? Boolean(access.isViewer) : Boolean(fallbackScoped?.isViewer));
  // Creating and deleting snapshots needs full write access to the sub-account (VersionSnapshot rule). A restore
  // writes the settings / contacts themselves, which every member except viewers may change.
  const canManage = isAdmin;
  const canRestore = !isViewer;
  const lockedNote = isViewer
    ? "Viewers can look at snapshots but can't capture, restore or delete them."
    : "Only account admins can capture or delete snapshots. You can still restore one.";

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
    if (!canRestore) return;
    const label = scope === "settings" ? "settings" : "contacts";
    const when = snapshotTime(snap.created_date) === null ? "" : ` from ${fmt(snap.created_date)}`;
    if (!(await confirmAction({ title: `Restore this ${label} snapshot?`, description: `The current ${label} are overwritten with the snapshot${when}.`, confirmText: "Restore Snapshot", tone: "default" }))) return;
    setBusy(snap.id);
    try {
      if (scope === "settings") {
        const ok = await restoreSettingsSnapshot(accountId, snap);
        if (ok) toast.success("Settings restored from snapshot");
        else toast.error("This snapshot has no settings that can be restored");
      } else {
        const total = snap?.payload?.contacts?.length || 0;
        // A sub-account on PostgreSQL restores through the VPS API (src/lib/contactsWrite.js).
        const pgWriter = writesToPostgres(accountId) ? {
          get: (id) => pgGetContact(accountId, id),
          update: (id, data) => updateContact(accountId, id, data),
          create: (data) => createContact(accountId, data),
        } : null;
        const n = await restoreContactsSnapshot(snap, pgWriter);
        if (n === total) toast.success(`Restored ${n} contact${n !== 1 ? "s" : ""} from snapshot`);
        else if (n > 0) toast.warning(`Restored ${n} of ${total} contacts. The rest couldn't be saved.`);
        else toast.error("No contacts could be restored");
      }
    } catch (e) {
      if (isPermissionDenied(e)) {
        toast.error(scope === "settings" ? "Your role can't change this account's settings" : "Your role can't edit contacts in this account");
      } else {
        console.warn("Version history restore failed:", e);
        toast.error("Restore failed");
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCreateManual = async () => {
    if (!canManage) return;
    setCreating(true);
    try {
      let result;
      if (scope === "settings") {
        result = await captureSettingsSnapshotResult(accountId, "Manual settings snapshot");
      } else {
        // A snapshot is one document (1 MB at most), so a large sub-account can't have one: say so instead of reading it all.
        const total = await countContacts(accountId);
        const list = total !== null && total > SMALL_ACCOUNT_MAX ? null : await loadAccountContacts(accountId);
        if (!list?.complete) {
          toast.error(`${total ? `${total.toLocaleString()} contacts are` : "There are"} too many contacts for one snapshot. Export them from Contacts to keep a copy.`);
          return;
        }
        result = await captureContactsSnapshotResult(accountId, list.contacts, `Manual snapshot (${list.contacts.length} contacts)`);
      }
      // Success only when a snapshot doc was actually written.
      if (result?.snapshot) {
        toast.success(scope === "settings" ? "Settings snapshot captured" : "Contacts snapshot captured");
        await load();
      } else if (result?.reason === SNAPSHOT_DENIED) {
        toast.error(ADMIN_ONLY);
      } else {
        toast.error(CAPTURE_FAILED);
      }
    } catch (e) {
      console.warn("Version history capture failed:", e);
      toast.error(CAPTURE_FAILED);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (snap) => {
    if (!canManage) return;
    if (!(await confirmAction({ title: "Delete this snapshot?", description: "The snapshot is permanently deleted. This cannot be undone.", confirmText: "Delete Snapshot" }))) return;
    try {
      await _deleteDoc("VersionSnapshot", snap.id); // the page's sub-account on the VPS: its account records (firestoreCrud)
      setSnapshots(prev => prev.filter(s => s.id !== snap.id));
      toast.success("Snapshot deleted");
    } catch (e) {
      toast.error(isPermissionDenied(e) ? "Only account admins can delete snapshots" : "Failed to delete snapshot");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Version History"
        description="Snapshots are taken before settings changes and bulk contact actions. Restore one to roll back."
        actions={
          <Button
            type="button"
            size="sm"
            onClick={handleCreateManual}
            disabled={creating || !canManage}
            title={canManage ? undefined : ADMIN_ONLY}
          >
            {creating ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Plus aria-hidden="true" className="w-4 h-4" />}
            {creating ? "Capturing…" : "Capture Snapshot"}
          </Button>
        }
      >
        {/* Waits for the list so an admin whose role is still loading doesn't see the note flash. */}
        {!canManage && !loading && <p className="text-[12.5px] text-ink-3">{lockedNote}</p>}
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
            body={canManage
              ? "A snapshot is saved each time you change settings. Capture one now to keep the current state."
              : "Snapshots are saved when an account admin changes settings or runs a bulk contact action."}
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
                  disabled={busy === snap.id || !canRestore}
                  className="flex items-center gap-1 h-7 px-2.5 text-[12.5px] font-medium text-ink-2 border border-line-2 hover:bg-surface-3 hover:text-ink rounded-md transition-colors disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-2"
                  title={canRestore ? "Restore this snapshot" : "Viewers can't restore snapshots"}
                >
                  {busy === snap.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw aria-hidden="true" className="w-3.5 h-3.5" />}
                  Restore
                </button>
                <button aria-label="Delete snapshot"
                  type="button"
                  onClick={() => handleDelete(snap)}
                  disabled={!canManage}
                  className="p-1.5 text-ink-3 hover:text-red-300 hover:bg-surface-3 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-3"
                  title={canManage ? "Delete snapshot" : "Only account admins can delete snapshots"}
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
