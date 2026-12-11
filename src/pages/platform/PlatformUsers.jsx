import { useState, useEffect } from "react";
import { listAgencyDocs, listSubAccountDocs, docsSnap } from "@/lib/tenancyApi";
import { vpsCallable } from "@/lib/vpsCallable";
import {
  Users, Search, Shield, RefreshCw, KeyRound
} from "lucide-react";
import { sendResetLink } from "@/components/auth/sendResetLink";
import ResetReadiness from "@/components/auth/ResetReadiness";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";
import { SkeletonInline, SkeletonLines, SkeletonTable } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

// Labels: platform:users.roles.<value>.
const ROLE_OPTIONS = [
  { value: "platform_admin", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
  { value: "agency_owner", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
  { value: "sub_account_admin", style: "text-sky-300 bg-sky-500/10 border-sky-500/30" },
  { value: "staff", style: "text-ink-2 bg-surface-3 border-line" },
  { value: "viewer", style: "text-amber-300 bg-amber-500/10 border-amber-500/30" },
];

const SCOPED_ROLES = ["sub_account_admin", "staff", "viewer"];
const roleLabel = (t, value) => (ROLE_OPTIONS.some((r) => r.value === value) ? t(`users.roles.${value}`) : value);

/**
 * Changing someone's role says WHERE it applies: an agency owner owns one agency; a sub-account admin, staff member or
 * viewer holds that role in the sub-accounts chosen here (roles they hold in other agencies' sub-accounts are kept).
 */
function ChangeRoleDialog({ target, role, agencies, onClose, onSaved }) {
  const { t } = useTranslation("platform");
  const isScoped = SCOPED_ROLES.includes(role);
  const [agencyId, setAgencyId] = useState(target?.agency_id || agencies[0]?.id || "");
  const [subs, setSubs] = useState([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [picked, setPicked] = useState(() => new Set(
    Object.entries(target?.subaccount_access || {}).filter(([, v]) => v?.role === role).map(([id]) => id)
  ));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isScoped || !agencyId) { setSubs([]); return; }
    let alive = true;
    setLoadingSubs(true);
    listSubAccountDocs({ agencyId: agencyId }).then(docsSnap)
      .then((snap) => { if (alive) setSubs(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))); })
      .catch(() => { if (alive) setSubs([]); })
      .finally(() => { if (alive) setLoadingSubs(false); });
    return () => { alive = false; };
  }, [isScoped, agencyId]);

  const inAgency = [...picked].filter((id) => subs.some((s) => s.id === id));
  const moving = role === "agency_owner" && target?.agency_id && agencyId && target.agency_id !== agencyId;
  const canSave = role === "platform_admin" || (agencyId && (!isScoped || inAgency.length > 0));

  const save = async () => {
    setSaving(true);
    try {
      const payload = role === "platform_admin"
        ? { uid: target.id, role }
        : role === "agency_owner"
          ? { uid: target.id, role, agency_id: agencyId }
          : { uid: target.id, role, agency_id: agencyId, assigned_subaccounts: inAgency, scoped_role: true };
      await vpsCallable("setUserStatus")(payload);
      const who = { name: target.display_name || target.email, role: roleLabel(t, role) };
      toast.success(role === "agency_owner"
        ? t("users.change_role.done_owner", { ...who, agency: agencies.find((a) => a.id === agencyId)?.name || t("users.change_role.the_agency") })
        : isScoped ? t("users.change_role.done_scoped", { ...who, count: inAgency.length }) : t("users.change_role.done", who));
      onSaved();
    } catch (err) {
      toast.error(err.message || t("users.change_role.failed"));
    } finally {
      setSaving(false);
    }
  };

  const fieldCls = "h-9 w-full rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60";
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("users.change_role.title", { name: target.display_name || target.email, role: roleLabel(t, role) })}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {role === "platform_admin" && t("users.change_role.platform_admin_note")}
            {role === "agency_owner" && t("users.change_role.agency_owner_note")}
            {isScoped && t("users.change_role.scoped_note", { role: roleLabel(t, role) })}
          </DialogDescription>
        </DialogHeader>
        {role !== "platform_admin" ? (
          <label className="flex flex-col gap-1 text-[12.5px] font-medium text-ink-2">
            {t("users.change_role.agency")}
            <select value={agencyId} onChange={(e) => { setAgencyId(e.target.value); }} className={fieldCls}>
              <option value="" disabled>{t("users.change_role.choose_agency")}</option>
              {agencies.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
            </select>
          </label>
        ) : null}
        {moving ? (
          <p role="alert" className="text-[12.5px] text-amber-500">{t("users.change_role.moving", { agency: agencies.find((a) => a.id === target.agency_id)?.name || t("users.change_role.another_agency") })}</p>
        ) : null}
        {isScoped && agencyId ? (
          <fieldset className="max-h-64 overflow-y-auto rounded-lg border border-line p-2">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2">{t("users.change_role.subaccounts")}</legend>
            {loadingSubs ? <SkeletonLines lines={4} className="px-1 py-2" label={t("common:status.loading")} /> : null}
            {!loadingSubs && subs.length === 0 ? <p className="px-1 py-2 text-[12.5px] text-ink-3">{t("users.change_role.no_subaccounts")}</p> : null}
            {subs.map((sub) => (
              <label key={sub.id} className="flex items-center gap-2 rounded px-1 py-1 text-[13px] text-ink hover:bg-surface-2">
                <input
                  type="checkbox"
                  checked={picked.has(sub.id)}
                  onChange={(e) => setPicked((prev) => { const next = new Set(prev); if (e.target.checked) next.add(sub.id); else next.delete(sub.id); return next; })}
                />
                {sub.name || sub.id}
              </label>
            ))}
          </fieldset>
        ) : null}
        {isScoped && agencyId && !loadingSubs && subs.length > 0 && inAgency.length === 0 ? (
          <p className="text-[12px] text-ink-3">{t("users.change_role.pick_min")}</p>
        ) : null}
        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>{t("common:actions.cancel")}</Button>
          <Button size="sm" onClick={save} disabled={saving || !canSave}>{saving ? t("common:status.saving") : t("users.change_role.make", { role: roleLabel(t, role) })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PlatformUsers() {
  const { t } = useTranslation("platform");
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [agencyFilter, setAgencyFilter] = useState("all");
  const [workingUid, setWorkingUid] = useState(null);
  const [roleChange, setRoleChange] = useState(null); // { target, role }: the dialog asking where the role applies

  const loadUsers = async () => {
    setLoading(true);
    try {
      const [agSnap, res] = await Promise.all([
        listAgencyDocs().then(docsSnap).catch(() => ({ docs: [] })),
        vpsCallable("listUsers")({}),
      ]);

      setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      setUsers(res.data?.users || []);
    } catch (err) {
      console.error("Error loading users:", err);
      toast.error(err.message || t("users.toasts.load_failed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const handleUpdateUser = async (uid, patch) => {
    setWorkingUid(uid);
    setUsers((prev) => prev.map((u) => (u.id === uid ? { ...u, ...patch } : u)));
    try {
      await vpsCallable("setUserStatus")({ uid, ...patch });
      toast.success(t("users.toasts.updated"));
    } catch (err) {
      console.error("Error updating user:", err);
      toast.error(err.message || t("users.toasts.update_failed"));
      loadUsers();
    } finally {
      setWorkingUid(null);
    }
  };

  const filteredUsers = users.filter((u) => {
    const matchesRole = roleFilter === "all" || u.role === roleFilter;
    const matchesAgency = agencyFilter === "all" || u.agency_id === agencyFilter;
    const q = search.toLowerCase().trim();
    const matchesSearch =
      !q ||
      u.display_name?.toLowerCase().includes(q) ||
      u.email?.toLowerCase().includes(q) ||
      u.phone_number?.toLowerCase().includes(q) ||
      agencies.find((a) => a.id === u.agency_id)?.name?.toLowerCase().includes(q);
    return matchesRole && matchesAgency && matchesSearch;
  });

  const selectCls =
    "h-8 cursor-pointer rounded-lg border border-line bg-surface-1 px-2.5 text-[12.5px] font-medium text-ink-2 outline-none transition-colors hover:border-line-2 focus-visible:border-blue-500 focus-visible:ring-1 focus-visible:ring-blue-500";
  const statusMeta = {
    active: { tone: "green", label: t("users.status.active") },
    pending: { tone: "amber", label: t("users.status.pending") },
    suspended: { tone: "red", label: t("users.status.suspended") },
  };

  return (
    <Page>
      <PageHeader
        title={t("users.title")}
        description={loading && users.length === 0 ? <SkeletonInline className="w-72 max-w-full" /> : t("users.description", { count: users.length })}
        actions={
          <Button
            variant="ghost"
            size="icon"
            onClick={loadUsers}
            disabled={loading}
            aria-label={t("common:actions.refresh")}
            title={t("common:actions.refresh")}
            className="h-8 w-8 text-ink-3"
          >
            <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
          </Button>
        }
      />

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" aria-hidden="true" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("users.search_placeholder")}
              aria-label={t("users.search_label")}
              className="h-8 pl-8 text-[13px]"
            />
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select value={agencyFilter} onChange={(e) => setAgencyFilter(e.target.value)} aria-label={t("users.filter_agency")} className={selectCls}>
              <option value="all">{t("users.all_agencies", { count: users.length })}</option>
              {agencies.map((ag) => (
                <option key={ag.id} value={ag.id}>{ag.name}</option>
              ))}
            </select>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label={t("users.filter_role")} className={selectCls}>
              <option value="all">{t("users.all_roles")}</option>
              {ROLE_OPTIONS.map((ro) => (
                <option key={ro.value} value={ro.value}>{roleLabel(t, ro.value)}</option>
              ))}
            </select>
          </div>
        </Toolbar>

        {loading ? (
          <SkeletonTable rows={8} cols={4} label={t("users.loading")} />
        ) : filteredUsers.length === 0 ? (
          <EmptyState icon={Users} title={t("users.empty.title")} body={t("users.empty.body")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="h-9 border-b border-line text-[12px] text-ink-3">
                  <th className="px-5 font-medium">{t("users.table.user")}</th>
                  <th className="px-3 font-medium">{t("users.table.agency")}</th>
                  <th className="px-3 font-medium">{t("users.table.role")}</th>
                  <th className="px-3 font-medium">{t("users.table.status")}</th>
                  <th className="px-5"><span className="sr-only">{t("users.table.actions")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser?.uid;
                  const parentAgency = agencies.find((a) => a.id === u.agency_id);
                  const roleMeta = ROLE_OPTIONS.find((r) => r.value === u.role) || ROLE_OPTIONS[3];
                  const st = statusMeta[u.status];

                  return (
                    <tr key={u.id} className="transition-colors hover:bg-surface-2">
                      <td className="px-5 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-full bg-surface-4 text-[11px] font-semibold text-ink ring-1 ring-line-2">
                            {(u.display_name || u.email || "U")[0].toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="flex items-center gap-2 truncate font-medium text-ink">
                              {u.display_name || u.email?.split("@")[0]}
                              {isSelf && <StatusPill tone="blue" dot={false}>{t("users.you")}</StatusPill>}
                            </p>
                            <p className="truncate text-[12px] text-ink-3">
                              {u.email}{u.phone_number ? ` · ${u.phone_number}` : ""}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 text-ink-2">{parentAgency?.name || u.agency_id || t("users.platform")}</td>

                      <td className="px-3">
                        {!isSelf ? (
                          <select
                            value={u.role || "staff"}
                            disabled={workingUid === u.id}
                            onChange={(e) => { if (e.target.value !== (u.role || "staff")) setRoleChange({ target: u, role: e.target.value }); }}
                            aria-label={t("users.role_for", { name: u.email || u.display_name })}
                            className={cn(selectCls, "h-7 disabled:opacity-50")}
                          >
                            {ROLE_OPTIONS.map((ro) => (
                              <option key={ro.value} value={ro.value} className="bg-surface-1 text-ink">{roleLabel(t, ro.value)}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-ink-2">
                            <Shield className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" />
                            {roleLabel(t, roleMeta.value)}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-1.5">
                        {st && <StatusPill tone={st.tone}>{st.label}</StatusPill>}
                        <ResetReadiness verification={u.contact_verification} />
                      </td>

                      <td className="px-5 text-right">
                        {!isSelf && (
                          <div className="flex items-center justify-end gap-1">
                            {u.email && u.status !== "pending" && (
                              <Button size="sm" variant="ghost" className="h-7" title={t("users.actions.send_reset_title")} onClick={() => sendResetLink(u.email)}>
                                <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
                                {t("users.actions.send_reset")}
                              </Button>
                            )}
                            {u.status === "pending" && (
                              <Button size="sm" variant="outline" className="h-7" onClick={() => handleUpdateUser(u.id, { status: "active" })}>
                                {t("users.actions.approve")}
                              </Button>
                            )}
                            {u.status === "active" && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 text-red-300 hover:bg-red-500/10 hover:text-red-300"
                                onClick={() => handleUpdateUser(u.id, { status: "suspended" })}
                              >
                                {t("users.actions.suspend")}
                              </Button>
                            )}
                            {u.status === "suspended" && (
                              <Button size="sm" variant="outline" className="h-7" onClick={() => handleUpdateUser(u.id, { status: "active" })}>
                                {t("users.actions.reactivate")}
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {roleChange ? (
        <ChangeRoleDialog
          target={roleChange.target}
          role={roleChange.role}
          agencies={agencies}
          onClose={() => setRoleChange(null)}
          onSaved={() => { setRoleChange(null); loadUsers(); }}
        />
      ) : null}
    </Page>
  );
}
