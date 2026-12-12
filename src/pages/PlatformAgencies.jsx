import { useState, useEffect, useId, useMemo, useRef } from "react";
import { listSubAccountDocs, listUserDocs, docsSnap } from "@/lib/tenancyApi";
import { vpsCallable } from "@/lib/vpsCallable";
import { useNavigate } from "react-router-dom";
import {
  Shield, Building2, Plus, RefreshCw, Ban, CheckCircle2, Trash2,
  Users as UsersIcon, ArrowRight, Edit3, Check, Layers, Wallet, ScrollText, Loader2
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { bill } from "@/lib/billingApi";
import { currencySymbol, normalizeCurrency } from "@/lib/money";
import { ADJUST_REASON_MAX, MICROS_PER_MINOR, adjustmentDraft, newRequestId } from "@/lib/billingProviderModel";
import { ErrorBox, Notice, useAsync, fmtDate, fmtMicros, fmtMoney } from "@/components/billing/shared";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";

// Kinds and directions are server values; their labels are translated where they are shown.
const adjustKinds = (t) => [{ key: "wallet", label: t("platformAgencies.adjust.kind.wallet") }, { key: "credit", label: t("platformAgencies.adjust.kind.credit") }];
const adjustDirections = (t) => [{ key: "add", label: t("platformAgencies.adjust.direction.add") }, { key: "remove", label: t("platformAgencies.adjust.direction.remove") }];
const kindName = (t, kind) => (kind === "wallet" ? t("platformAgencies.adjust.kind.wallet") : kind === "credit" ? t("platformAgencies.adjust.kind.credit") : undefined);
const kindShort = (t, kind) => (kind === "wallet" ? t("platformAgencies.adjust.kind_short.wallet") : kind === "credit" ? t("platformAgencies.adjust.kind_short.credit") : undefined);

/**
 * Platform admin: add or remove an agency's wallet balance or account credit, with a required reason
 * (billing callable: summary, admin_adjust, admin_adjustments). Mounted per opening, so each opening starts with a
 * fresh request_id; a double click or a retry after an error reuses it (the server applies it once), and a success
 * replaces it for the next adjustment.
 */
function AdjustBalanceDialog({ agency, onClose }) {
  const { t } = useTranslation("pages");
  const uid = useId();
  const ids = { amount: `${uid}-amount`, reason: `${uid}-reason`, reasonHint: `${uid}-reason-hint`, blocked: `${uid}-blocked`, history: `${uid}-history` };
  const target = useMemo(() => ({ scope: "agency", agencyId: agency.id }), [agency.id]);
  const summary = useAsync(() => bill(target, "summary"), [agency.id]);
  const history = useAsync(() => bill(target, "admin_adjustments"), [agency.id]);
  const [form, setForm] = useState({ kind: "wallet", direction: "add", amount: "", reason: "" });
  const [requestId, setRequestId] = useState(() => newRequestId());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setError(""); };

  const account = summary.data?.account || null;
  const currency = normalizeCurrency(account?.currency, "USD");
  const money = (minor, opts) => fmtMoney(minor, currency, opts);
  const balances = account
    ? { walletMinor: Math.floor(Number(account.wallet?.balance_micros || 0) / MICROS_PER_MINOR), creditMinor: Number(account.credit_cents || 0) }
    : {};
  const draft = adjustmentDraft(form, currency, balances);
  const blockers = account ? draft.blockers : [summary.error ? t("platformAgencies.adjust.balances_failed") : t("platformAgencies.adjust.balances_loading")];
  const blocked = blockers.length > 0;
  const adjustments = [...(history.data?.adjustments || [])].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));

  const submit = async (e) => {
    e?.preventDefault();
    if (blocked || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError("");
    try {
      const res = await bill(target, "admin_adjust", { kind: form.kind, amount_minor: draft.amountMinor, reason: draft.reason, request_id: requestId });
      const adj = res?.adjustment || {};
      const amount = fmtMoney(adj.amount_minor ?? draft.amountMinor, adj.currency || currency, { sign: true });
      const what = kindName(t, adj.kind || form.kind);
      toast.success(res?.duplicate ? t("platformAgencies.adjust.toast_duplicate", { what, amount }) : t("platformAgencies.adjust.toast_done", { what, amount }));
      setRequestId(newRequestId());
      setForm((f) => ({ ...f, amount: "", reason: "" }));
      summary.reload();
      history.reload();
    } catch (err) {
      setError(err?.message || t("platformAgencies.adjust.save_failed"));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const submitLabel = draft.amountMinor
    ? (form.direction === "remove"
      ? t("platformAgencies.adjust.submit_remove", { amount: money(Math.abs(draft.amountMinor)), target: kindShort(t, form.kind) })
      : t("platformAgencies.adjust.submit_add", { amount: money(Math.abs(draft.amountMinor)), target: kindShort(t, form.kind) }))
    : t("platformAgencies.adjust.submit");
  const segmentLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !submitting) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col gap-0 p-0">
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
          <div className="border-b border-line px-5 py-4 pr-12">
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("platformAgencies.adjust.title")}</DialogTitle>
            <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{t("platformAgencies.adjust.desc", { name: agency.name })}</DialogDescription>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {summary.error ? (
              <ErrorBox message={summary.error} onRetry={summary.reload} />
            ) : !account ? (
              <SkeletonGroup label={t("platformAgencies.adjust.loading_balances")} className="grid grid-cols-2 gap-3">
                {[t("platformAgencies.adjust.kind.wallet"), t("platformAgencies.adjust.kind.credit")].map((label) => (
                  <div key={label} className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                    <p className="text-[12px] text-ink-3">{label}</p>
                    <Skeleton className="mb-1 mt-1.5 h-3.5 w-24" />
                  </div>
                ))}
              </SkeletonGroup>
            ) : (
              <dl className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                  <dt className="text-[12px] text-ink-3">{t("platformAgencies.adjust.kind.wallet")}</dt>
                  <dd className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink">{fmtMicros(account.wallet?.balance_micros || 0, 2, currency)}</dd>
                </div>
                <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                  <dt className="text-[12px] text-ink-3">{t("platformAgencies.adjust.kind.credit")}</dt>
                  <dd className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink">{money(account.credit_cents || 0)}</dd>
                </div>
              </dl>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <span className={segmentLabel} aria-hidden="true">{t("platformAgencies.adjust.field_kind")}</span>
                <Segmented aria-label={t("platformAgencies.adjust.field_kind_aria")} items={adjustKinds(t)} value={form.kind} onChange={(k) => set("kind", k)} />
              </div>
              <div>
                <span className={segmentLabel} aria-hidden="true">{t("platformAgencies.adjust.field_direction")}</span>
                <Segmented aria-label={t("platformAgencies.adjust.field_direction_aria")} items={adjustDirections(t)} value={form.direction} onChange={(k) => set("direction", k)} />
              </div>
            </div>

            <div>
              <Label htmlFor={ids.amount} className={segmentLabel}>{t("platformAgencies.adjust.amount", { symbol: currencySymbol(currency) })}</Label>
              <Input id={ids.amount} name="amount" inputMode="decimal" autoComplete="off" placeholder="0.00" className="tabular-nums sm:max-w-[220px]"
                value={form.amount} onChange={(e) => set("amount", e.target.value)} />
            </div>

            <div>
              <Label htmlFor={ids.reason} className={segmentLabel}>{t("platformAgencies.adjust.reason")}<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></Label>
              <Textarea id={ids.reason} name="reason" rows={3} required aria-describedby={ids.reasonHint}
                placeholder={t("platformAgencies.adjust.reason_ph")}
                value={form.reason} onChange={(e) => set("reason", e.target.value)} />
              <p id={ids.reasonHint} className={cn("mt-1.5 text-[12px] tabular-nums", form.reason.trim().length > ADJUST_REASON_MAX ? "text-red-400" : "text-ink-3")}>
                {t("platformAgencies.adjust.reason_hint", { max: ADJUST_REASON_MAX, length: form.reason.trim().length })}
              </p>
            </div>

            <Notice tone="neutral" icon={ScrollText}>
              {t("platformAgencies.adjust.notice")}
            </Notice>

            {error && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{error}</p>}

            <section aria-labelledby={ids.history} className="border-t border-line pt-4">
              <h3 id={ids.history} className="text-[13px] font-semibold text-ink">{t("platformAgencies.adjust.history_title")}</h3>
              {history.error ? (
                <div className="mt-2"><ErrorBox message={history.error} onRetry={history.reload} /></div>
              ) : !history.data ? (
                <SkeletonList rows={3} dense avatar={false} className="mt-2 rounded-lg border border-line" label={t("common:status.loading")} />
              ) : adjustments.length === 0 ? (
                <p className="mt-1 text-[12.5px] text-ink-3">{t("platformAgencies.adjust.history_empty")}</p>
              ) : (
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                  {adjustments.map((a) => (
                    <li key={a.id} className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-[12px] text-ink-3">
                          <StatusPill dot={false}>{kindShort(t, a.kind) || a.kind}</StatusPill>
                          {fmtDate(a.created_at, true)}
                        </span>
                        <span className={cn("text-[13px] font-semibold tabular-nums", a.amount_minor < 0 ? "text-ink" : "text-emerald-300")}>
                          {fmtMoney(a.amount_minor, a.currency || currency, { sign: true })}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[12.5px] text-ink-2">{a.reason}</p>
                      <p className="mt-0.5 text-[12px] text-ink-3">
                        {a.balance_after_minor != null && Number.isFinite(Number(a.balance_after_minor))
                          ? t("platformAgencies.adjust.by_after", { who: a.admin_email || a.admin_uid || t("platformAgencies.adjust.by_fallback"), what: kindName(t, a.kind) || t("platformAgencies.adjust.balance_fallback"), amount: fmtMoney(a.balance_after_minor, a.currency || currency) })
                          : t("platformAgencies.adjust.by", { who: a.admin_email || a.admin_uid || t("platformAgencies.adjust.by_fallback") })}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
            <p id={ids.blocked} className="mr-auto min-w-0 flex-1 text-[12px] text-ink-3">{blocked ? blockers.join(" ") : null}</p>
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>{t("common:actions.close")}</Button>
            <Button type="submit" aria-disabled={blocked || submitting || undefined} aria-busy={submitting || undefined}
              aria-describedby={blocked ? ids.blocked : undefined}
              className={cn((blocked || submitting) && "cursor-not-allowed opacity-50")}>
              {submitting && <Loader2 aria-hidden="true" className="animate-spin" />}
              {submitting ? t("common:status.saving") : submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function PlatformAgencies() {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const [agencies, setAgencies] = useState([]);
  const [subAccountCounts, setSubAccountCounts] = useState({});
  const [userCounts, setUserCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editAgency, setEditAgency] = useState(null);
  const [adjustAgency, setAdjustAgency] = useState(null);
  const [form, setForm] = useState({ name: "", owner_email: "" });
  const [editForm, setEditForm] = useState({ name: "", owner_email: "", status: "active" });

  const load = async () => {
    setLoading(true);
    try {
      const res = await vpsCallable("listAgencies")({});
      const list = res.data?.agencies || [];
      setAgencies(list);

      const [subAccSnap, usersSnap] = await Promise.all([
        listSubAccountDocs().then(docsSnap),
        listUserDocs().then(docsSnap),
      ]);
      const subCounts = {};
      subAccSnap.docs.forEach((d) => {
        const agencyId = d.data().agency_id;
        if (agencyId) subCounts[agencyId] = (subCounts[agencyId] || 0) + 1;
      });
      const uCounts = {};
      usersSnap.docs.forEach((d) => {
        const agencyId = d.data().agency_id;
        if (agencyId) uCounts[agencyId] = (uCounts[agencyId] || 0) + 1;
      });
      setSubAccountCounts(subCounts);
      setUserCounts(uCounts);
    } catch (err) {
      console.error("Failed to load agencies:", err);
      toast.error(t("platformAgencies.toast.load_failed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleCreate = async () => {
    if (!form.name.trim()) return;
    setCreating(true);
    try {
      const res = await vpsCallable("createAgency")({
        name: form.name.trim(),
        owner_email: form.owner_email.trim() || null
      });
      toast.success(t("platformAgencies.toast.created"));
      setShowForm(false);
      setForm({ name: "", owner_email: "" });
      if (res.data?.id) {
        setActiveAgencyId(res.data.id);
      }
      load();
    } catch (err) {
      console.error(err);
      toast.error(err.message || t("platformAgencies.toast.create_failed"));
    } finally {
      setCreating(false);
    }
  };

  const handleUpdate = async () => {
    if (!editAgency || !editForm.name.trim()) return;
    setUpdating(true);
    try {
      await vpsCallable("updateAgency")({
        agencyId: editAgency.id,
        name: editForm.name.trim(),
        status: editForm.status,
      });
      toast.success(t("platformAgencies.toast.updated"));
      setEditAgency(null);
      load();
    } catch (err) {
      console.error(err);
      toast.error(err.message || t("platformAgencies.toast.update_failed"));
    } finally {
      setUpdating(false);
    }
  };

  const handleSwitchAgency = (agency) => {
    setActiveAgencyId(agency.id);
    toast.success(t("platformAgencies.toast.switched", { name: agency.name }));
    navigate("/dashboard");
  };

  const handleViewAllAgencies = () => {
    setActiveAgencyId(null);
    toast.info(t("platformAgencies.toast.view_all"));
  };

  const toggleStatus = async (agency) => {
    const nextStatus = agency.status === "suspended" ? "active" : "suspended";
    // Suspending locks a whole agency out at once, so it is confirmed (it used to happen on one icon click).
    if (nextStatus === "suspended") {
      const subs = subAccountCounts[agency.id] || 0;
      const ok = await confirmAction({
        title: t("platformAgencies.suspend.title", { name: agency.name || t("platformAgencies.suspend.this_agency") }),
        description: subs ? t("platformAgencies.suspend.desc_subs", { count: subs }) : t("platformAgencies.suspend.desc"),
        confirmText: t("platformAgencies.suspend.confirm"),
        tone: "danger",
      });
      if (!ok) return;
    }
    try {
      await vpsCallable("updateAgency")({ agencyId: agency.id, status: nextStatus });
      toast.success(nextStatus === "suspended" ? t("platformAgencies.toast.suspended") : t("platformAgencies.toast.reactivated"));
      load();
    } catch (err) {
      toast.error(err.message || t("platformAgencies.toast.update_failed"));
    }
  };

  const handleDelete = async (agency) => {
    if (!(await confirmAction({ title: t("platformAgencies.delete.title", { name: agency.name }), description: t("platformAgencies.delete.desc"), confirmText: t("platformAgencies.delete.confirm"), typeToConfirm: agency.name || undefined }))) return;
    try {
      await vpsCallable("deleteAgency")({ agencyId: agency.id });
      if (activeAgencyId === agency.id) {
        setActiveAgencyId(null);
      }
      toast.success(t("platformAgencies.toast.deleted"));
      load();
    } catch (err) {
      toast.error(err.message || t("platformAgencies.toast.delete_failed"));
    }
  };

  const totalSubAccounts = Object.values(subAccountCounts).reduce((a, b) => a + b, 0);
  const totalUsers = Object.values(userCounts).reduce((a, b) => a + b, 0);
  const activeAgenciesCount = agencies.filter((a) => a.status !== "suspended").length;

  const waiting = loading && agencies.length === 0; // nothing has come yet: grey instead of zeros
  const labelCls = "mb-1.5 block text-[12.5px] font-medium text-ink-3";
  const focusName = activeAgencyId ? (agencies.find((a) => a.id === activeAgencyId)?.name || activeAgencyId) : t("platformAgencies.scope.all");
  // Status ids stay English (compared and saved); only the label is translated.
  const statusLabel = (s) => (s === "suspended" ? t("platformAgencies.status.suspended") : !s || s === "active" ? t("platformAgencies.status.active") : s);

  return (
    <Page>
      <PageHeader
        title={t("platformAgencies.title")}
        description={t("platformAgencies.description")}
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={load}
              disabled={loading}
              aria-label={t("common:actions.refresh")}
              title={t("common:actions.refresh")}
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button size="sm" onClick={() => setShowForm(true)}>
              <Plus aria-hidden="true" />
              {t("platformAgencies.create")}
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatCard label={t("platformAgencies.stats.agencies")} value={waiting ? <SkeletonInline /> : agencies.length} hint={waiting ? <SkeletonInline className="w-20" /> : t("platformAgencies.stats.active", { count: activeAgenciesCount })} icon={Shield} />
        <StatCard label={t("platformAgencies.stats.sub_accounts")} value={waiting ? <SkeletonInline /> : totalSubAccounts} hint={t("platformAgencies.stats.sub_accounts_hint")} icon={Building2} />
        <StatCard label={t("platformAgencies.stats.members")} value={waiting ? <SkeletonInline /> : totalUsers} hint={t("platformAgencies.stats.members_hint")} icon={UsersIcon} />
        <div className="panel p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[12.5px] font-medium text-ink-3">{t("platformAgencies.scope.current")}</p>
            <Layers aria-hidden="true" className="h-4 w-4 text-ink-4" />
          </div>
          <p className="mt-2 truncate text-[18px] font-semibold leading-8 tracking-[-0.01em] text-ink">{focusName}</p>
          {activeAgencyId ? (
            <button type="button" onClick={handleViewAllAgencies} className="mt-1 text-[12px] font-medium text-blue-300 hover:underline">
              {t("platformAgencies.scope.reset")}
            </button>
          ) : (
            <p className="mt-1 text-[12px] text-ink-3">{t("platformAgencies.scope.viewing_all")}</p>
          )}
        </div>
      </StatGrid>

      <Section title={t("platformAgencies.scope.all")} flush>
        {waiting ? (
          <SkeletonList rows={5} avatar="square" className="border-t border-line" label={t("common:status.loading")} />
        ) : agencies.length === 0 ? (
          <EmptyState
            icon={Shield}
            title={t("platformAgencies.empty.title")}
            body={t("platformAgencies.empty.body")}
            action={<Button size="sm" onClick={() => setShowForm(true)}><Plus aria-hidden="true" /> {t("platformAgencies.create")}</Button>}
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {agencies.map((agency) => {
              const isSelected = activeAgencyId === agency.id;
              const suspended = agency.status === "suspended";
              return (
                <li
                  key={agency.id}
                  className={cn("flex flex-col gap-3 px-5 py-3 md:flex-row md:items-center", isSelected && "bg-surface-2")}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg bg-surface-3 text-[12px] font-semibold text-ink-2 ring-1 ring-line-2">
                      {agency.name?.[0]?.toUpperCase() || "A"}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[13.5px] font-medium text-ink">{agency.name}</span>
                        <StatusPill tone={suspended ? "red" : "green"} className="capitalize">{statusLabel(agency.status)}</StatusPill>
                        {isSelected && (
                          <StatusPill tone="blue" dot={false}><Check className="h-3 w-3" aria-hidden="true" /> {t("platformAgencies.scope.current")}</StatusPill>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-ink-3">
                        {agency.owner_email ? `${agency.owner_email} · ` : ""}
                        {t("platformAgencies.row.sub_accounts", { count: subAccountCounts[agency.id] || 0 })} · {t("platformAgencies.row.members", { count: userCounts[agency.id] || 0 })}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-shrink-0 items-center gap-1">
                    <Button size="sm" variant="outline" className="h-7" onClick={() => handleSwitchAgency(agency)}>
                      {isSelected ? t("platformAgencies.row.open_dashboard") : t("platformAgencies.row.manage")}
                      <ArrowRight aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={t("platformAgencies.row.edit_aria", { name: agency.name })}
                      title={t("platformAgencies.row.edit_title")}
                      onClick={() => {
                        setEditAgency(agency);
                        setEditForm({ name: agency.name || "", owner_email: agency.owner_email || "", status: agency.status || "active" });
                      }}
                    >
                      <Edit3 aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={t("platformAgencies.row.adjust_aria", { name: agency.name })}
                      title={t("platformAgencies.row.adjust_title")}
                      onClick={() => setAdjustAgency(agency)}
                    >
                      <Wallet aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={suspended ? t("platformAgencies.row.reactivate_aria", { name: agency.name }) : t("platformAgencies.row.suspend_aria", { name: agency.name })}
                      title={suspended ? t("platformAgencies.row.reactivate_title") : t("platformAgencies.row.suspend_title")}
                      onClick={() => toggleStatus(agency)}
                    >
                      {suspended ? <CheckCircle2 aria-hidden="true" /> : <Ban aria-hidden="true" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                      aria-label={t("platformAgencies.row.delete_aria", { name: agency.name })}
                      title={t("platformAgencies.row.delete_title")}
                      onClick={() => handleDelete(agency)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {/* New Agency Modal */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("platformAgencies.create")}</DialogTitle>
            <DialogDescription>{t("platformAgencies.form.create_desc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="new-agency-name" className={labelCls}>{t("platformAgencies.form.name")}</Label>
              <Input
                id="new-agency-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={t("platformAgencies.form.name_ph")}
              />
            </div>
            <div>
              <Label htmlFor="new-agency-owner" className={labelCls}>{t("platformAgencies.form.owner")}</Label>
              <Input
                id="new-agency-owner"
                value={form.owner_email}
                onChange={(e) => setForm((f) => ({ ...f, owner_email: e.target.value }))}
                placeholder={t("platformAgencies.form.owner_ph")}
                type="email"
                name="owner_email"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowForm(false)}>{t("common:actions.cancel")}</Button>
            <Button onClick={handleCreate} disabled={creating || !form.name.trim()}>
              {creating ? t("platformAgencies.form.creating") : t("platformAgencies.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Agency Modal */}
      <Dialog open={Boolean(editAgency)} onOpenChange={(open) => !open && setEditAgency(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("platformAgencies.form.edit_title")}</DialogTitle>
            <DialogDescription>{t("platformAgencies.form.edit_desc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="edit-agency-name" className={labelCls}>{t("platformAgencies.form.name")}</Label>
              <Input
                id="edit-agency-name"
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label htmlFor="edit-agency-status" className={labelCls}>{t("platformAgencies.form.status")}</Label>
              <select
                id="edit-agency-status"
                value={editForm.status}
                onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink"
              >
                <option value="active">{t("platformAgencies.form.status_active")}</option>
                <option value="suspended">{t("platformAgencies.form.status_suspended")}</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditAgency(null)}>{t("common:actions.cancel")}</Button>
            <Button onClick={handleUpdate} disabled={updating || !editForm.name.trim()}>
              {updating ? t("common:status.saving") : t("common:actions.save_changes")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {adjustAgency && <AdjustBalanceDialog key={adjustAgency.id} agency={adjustAgency} onClose={() => setAdjustAgency(null)} />}
    </Page>
  );
}
