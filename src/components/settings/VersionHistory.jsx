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
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

function fmt(ts) {
  const ms = snapshotTime(ts);
  if (ms === null) return "—";
  return formatDateTime(ms, {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

export default function VersionHistory() {
  const { t } = useTranslation("settings");
  const ADMIN_ONLY = t("versions.toasts.admin_only");
  const CAPTURE_FAILED = t("versions.toasts.capture_failed");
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
    ? t("versions.locked.viewer")
    : t("versions.locked.member");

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
    const which = scope === "settings" ? "settings" : "contacts";
    const dated = snapshotTime(snap.created_date) !== null;
    if (!(await confirmAction({
      title: t(`versions.restore.title_${which}`),
      description: dated ? t(`versions.restore.body_${which}_dated`, { date: fmt(snap.created_date) }) : t(`versions.restore.body_${which}`),
      confirmText: t("versions.restore.confirm"),
      tone: "default"
    }))) return;
    setBusy(snap.id);
    try {
      if (scope === "settings") {
        const ok = await restoreSettingsSnapshot(accountId, snap);
        if (ok) toast.success(t("versions.toasts.settings_restored"));
        else toast.error(t("versions.toasts.settings_none"));
      } else {
        const total = snap?.payload?.contacts?.length || 0;
        // A sub-account on PostgreSQL restores through the VPS API (src/lib/contactsWrite.js).
        const pgWriter = writesToPostgres(accountId) ? {
          get: (id) => pgGetContact(accountId, id),
          update: (id, data) => updateContact(accountId, id, data),
          create: (data) => createContact(accountId, data),
        } : null;
        const n = await restoreContactsSnapshot(snap, pgWriter);
        if (n === total) toast.success(t("versions.toasts.contacts_restored", { count: n }));
        else if (n > 0) toast.warning(t("versions.toasts.contacts_partial", { count: n, total }));
        else toast.error(t("versions.toasts.contacts_none"));
      }
    } catch (e) {
      if (isPermissionDenied(e)) {
        toast.error(scope === "settings" ? t("versions.toasts.denied_settings") : t("versions.toasts.denied_contacts"));
      } else {
        console.warn("Version history restore failed:", e);
        toast.error(t("versions.toasts.restore_failed"));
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
          toast.error(total ? t("versions.toasts.over_limit_count", { count: total, total: formatNumber(total) }) : t("versions.toasts.over_limit"));
          return;
        }
        result = await captureContactsSnapshotResult(accountId, list.contacts, `Manual snapshot (${list.contacts.length} contacts)`);
      }
      // Success only when a snapshot doc was actually written.
      if (result?.snapshot) {
        toast.success(scope === "settings" ? t("versions.toasts.settings_captured") : t("versions.toasts.contacts_captured"));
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
    if (!(await confirmAction({ title: t("versions.delete.title"), description: t("versions.delete.body"), confirmText: t("versions.delete.confirm") }))) return;
    try {
      await _deleteDoc("VersionSnapshot", snap.id); // the page's sub-account on the VPS: its account records (firestoreCrud)
      setSnapshots(prev => prev.filter(s => s.id !== snap.id));
      toast.success(t("versions.toasts.deleted"));
    } catch (e) {
      toast.error(isPermissionDenied(e) ? t("versions.admin_only_delete") : t("versions.toasts.delete_failed"));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("versions.title")}
        description={t("versions.description")}
        actions={
          <Button
            type="button"
            size="sm"
            onClick={handleCreateManual}
            disabled={creating || !canManage}
            title={canManage ? undefined : ADMIN_ONLY}
          >
            {creating ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Plus aria-hidden="true" className="w-4 h-4" />}
            {creating ? t("versions.capturing") : t("versions.capture")}
          </Button>
        }
      >
        {/* Waits for the list so an admin whose role is still loading doesn't see the note flash. */}
        {!canManage && !loading && <p className="text-[12.5px] text-ink-3">{lockedNote}</p>}
        <PageTabs
          value={scope}
          onChange={setScope}
          items={[
            { key: "settings", label: t("versions.tabs.settings"), icon: SettingsIcon },
            { key: "contacts", label: t("versions.tabs.contacts"), icon: Users }
          ]}
        />
      </PageHeader>

      {/* Snapshot list */}
      <Section flush>
        {loading ? (
          <div className="flex items-center justify-center py-16 text-ink-4">
            <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin" />
            <span className="sr-only">{t("common:status.loading")}</span>
          </div>
        ) : snapshots.length === 0 ? (
          <EmptyState
            icon={History}
            title={t("versions.empty.title")}
            body={canManage
              ? t("versions.empty.body_admin")
              : t("versions.empty.body_member")}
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
                  <p className="text-[13.5px] font-medium text-ink truncate">{snap.summary || (scope === "settings" ? t("versions.row.settings") : t("versions.row.contacts"))}</p>
                  <p className="text-[12px] text-ink-3 mt-0.5 tabular-nums">
                    {t("versions.row.meta", { date: fmt(snap.created_date), name: snap.created_by_name || t("versions.row.system") })}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => handleRestore(snap)}
                  disabled={busy === snap.id || !canRestore}
                  className="flex items-center gap-1 h-7 px-2.5 text-[12.5px] font-medium text-ink-2 border border-line-2 hover:bg-surface-3 hover:text-ink rounded-md transition-colors disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-2"
                  title={canRestore ? t("versions.row.restore_title") : t("versions.row.restore_denied")}
                >
                  {busy === snap.id ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw aria-hidden="true" className="w-3.5 h-3.5" />}
                  {t("common:actions.restore")}
                </button>
                <button aria-label={t("versions.row.delete")}
                  type="button"
                  onClick={() => handleDelete(snap)}
                  disabled={!canManage}
                  className="p-1.5 text-ink-3 hover:text-red-300 hover:bg-surface-3 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-3"
                  title={canManage ? t("versions.row.delete") : t("versions.admin_only_delete")}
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
