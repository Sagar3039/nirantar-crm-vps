import { useState, useEffect, useId, useMemo, useRef } from "react";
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
import { functions, db } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { collection, getDocs } from "firebase/firestore";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { bill } from "@/lib/billingApi";
import { currencySymbol, normalizeCurrency } from "@/lib/money";
import { ADJUST_REASON_MAX, MICROS_PER_MINOR, adjustmentDraft, newRequestId } from "@/lib/billingProviderModel";
import { ErrorBox, Notice, useAsync, fmtDate, fmtMicros, fmtMoney } from "@/components/billing/shared";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill } from "@/components/app/kit";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";

const ADJUST_KINDS = [{ key: "wallet", label: "Wallet balance" }, { key: "credit", label: "Account credit" }];
const ADJUST_DIRECTIONS = [{ key: "add", label: "Add" }, { key: "remove", label: "Remove" }];
const KIND_NAME = { wallet: "Wallet balance", credit: "Account credit" };
const KIND_SHORT = { wallet: "Wallet", credit: "Credit" };

/**
 * Platform admin: add or remove an agency's wallet balance or account credit, with a required reason
 * (billing callable: summary, admin_adjust, admin_adjustments). Mounted per opening, so each opening starts with a
 * fresh request_id; a double click or a retry after an error reuses it (the server applies it once), and a success
 * replaces it for the next adjustment.
 */
function AdjustBalanceDialog({ agency, onClose }) {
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
  const blockers = account ? draft.blockers : [summary.error ? "The current balances couldn't be loaded." : "Loading the current balances…"];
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
      const what = KIND_NAME[adj.kind || form.kind];
      toast.success(res?.duplicate ? `Already recorded: ${what} ${amount}. It was not applied twice.` : `${what} adjusted: ${amount}`);
      setRequestId(newRequestId());
      setForm((f) => ({ ...f, amount: "", reason: "" }));
      summary.reload();
      history.reload();
    } catch (err) {
      setError(err?.message || "The adjustment couldn't be saved. Try again.");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const submitLabel = draft.amountMinor
    ? `${form.direction === "remove" ? "Remove" : "Add"} ${money(Math.abs(draft.amountMinor))} ${form.direction === "remove" ? "from" : "to"} ${KIND_SHORT[form.kind]}`
    : "Apply Adjustment";
  const segmentLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !submitting) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col gap-0 p-0">
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
          <div className="border-b border-line px-5 py-4 pr-12">
            <DialogTitle className="text-[15px] font-semibold text-ink">Adjust Balance</DialogTitle>
            <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">Add or remove wallet balance or account credit for {agency.name}.</DialogDescription>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {summary.error ? (
              <ErrorBox message={summary.error} onRetry={summary.reload} />
            ) : !account ? (
              <p role="status" className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading balances…</p>
            ) : (
              <dl className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                  <dt className="text-[12px] text-ink-3">Wallet balance</dt>
                  <dd className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink">{fmtMicros(account.wallet?.balance_micros || 0, 2, currency)}</dd>
                </div>
                <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                  <dt className="text-[12px] text-ink-3">Account credit</dt>
                  <dd className="mt-0.5 text-[15px] font-semibold tabular-nums text-ink">{money(account.credit_cents || 0)}</dd>
                </div>
              </dl>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <span className={segmentLabel} aria-hidden="true">Adjust</span>
                <Segmented aria-label="What to adjust" items={ADJUST_KINDS} value={form.kind} onChange={(k) => set("kind", k)} />
              </div>
              <div>
                <span className={segmentLabel} aria-hidden="true">Direction</span>
                <Segmented aria-label="Add or remove" items={ADJUST_DIRECTIONS} value={form.direction} onChange={(k) => set("direction", k)} />
              </div>
            </div>

            <div>
              <Label htmlFor={ids.amount} className={segmentLabel}>Amount ({currencySymbol(currency)})</Label>
              <Input id={ids.amount} name="amount" inputMode="decimal" autoComplete="off" placeholder="0.00" className="tabular-nums sm:max-w-[220px]"
                value={form.amount} onChange={(e) => set("amount", e.target.value)} />
            </div>

            <div>
              <Label htmlFor={ids.reason} className={segmentLabel}>Reason<span aria-hidden="true" className="ml-0.5 text-red-400">*</span></Label>
              <Textarea id={ids.reason} name="reason" rows={3} required aria-describedby={ids.reasonHint}
                placeholder="e.g. Goodwill credit for the SMS outage on 18 Nov"
                value={form.reason} onChange={(e) => set("reason", e.target.value)} />
              <p id={ids.reasonHint} className={cn("mt-1.5 text-[12px] tabular-nums", form.reason.trim().length > ADJUST_REASON_MAX ? "text-red-400" : "text-ink-3")}>
                3 to {ADJUST_REASON_MAX} characters · {form.reason.trim().length}/{ADJUST_REASON_MAX}
              </p>
            </div>

            <Notice tone="neutral" icon={ScrollText}>
              Every adjustment is recorded in the agency&rsquo;s ledger and audit log with your name.
            </Notice>

            {error && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{error}</p>}

            <section aria-labelledby={ids.history} className="border-t border-line pt-4">
              <h3 id={ids.history} className="text-[13px] font-semibold text-ink">Recent Adjustments</h3>
              {history.error ? (
                <div className="mt-2"><ErrorBox message={history.error} onRetry={history.reload} /></div>
              ) : !history.data ? (
                <p role="status" className="mt-2 text-[12.5px] text-ink-3">Loading…</p>
              ) : adjustments.length === 0 ? (
                <p className="mt-1 text-[12.5px] text-ink-3">No adjustments yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                  {adjustments.map((a) => (
                    <li key={a.id} className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-[12px] text-ink-3">
                          <StatusPill dot={false}>{KIND_SHORT[a.kind] || a.kind}</StatusPill>
                          {fmtDate(a.created_at, true)}
                        </span>
                        <span className={cn("text-[13px] font-semibold tabular-nums", a.amount_minor < 0 ? "text-ink" : "text-emerald-300")}>
                          {fmtMoney(a.amount_minor, a.currency || currency, { sign: true })}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[12.5px] text-ink-2">{a.reason}</p>
                      <p className="mt-0.5 text-[12px] text-ink-3">
                        By {a.admin_email || a.admin_uid || "a platform admin"}
                        {a.balance_after_minor != null && Number.isFinite(Number(a.balance_after_minor))
                          ? ` · ${KIND_NAME[a.kind] || "Balance"} after: ${fmtMoney(a.balance_after_minor, a.currency || currency)}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
            <p id={ids.blocked} className="mr-auto min-w-0 flex-1 text-[12px] text-ink-3">{blocked ? blockers.join(" ") : null}</p>
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>Close</Button>
            <Button type="submit" aria-disabled={blocked || submitting || undefined} aria-busy={submitting || undefined}
              aria-describedby={blocked ? ids.blocked : undefined}
              className={cn((blocked || submitting) && "cursor-not-allowed opacity-50")}>
              {submitting && <Loader2 aria-hidden="true" className="animate-spin" />}
              {submitting ? "Saving…" : submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function PlatformAgencies() {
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
      const res = await httpsCallable(functions, "listAgencies")({});
      const list = res.data?.agencies || [];
      setAgencies(list);

      const [subAccSnap, usersSnap] = await Promise.all([
        getDocs(collection(db, "SubAccount")),
        getDocs(collection(db, "Users")),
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
      toast.error("Failed to load agencies");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleCreate = async () => {
    if (!form.name.trim()) return;
    setCreating(true);
    try {
      const res = await httpsCallable(functions, "createAgency")({
        name: form.name.trim(),
        owner_email: form.owner_email.trim() || null
      });
      toast.success("Agency created successfully");
      setShowForm(false);
      setForm({ name: "", owner_email: "" });
      if (res.data?.id) {
        setActiveAgencyId(res.data.id);
      }
      load();
    } catch (err) {
      console.error(err);
      toast.error(err.message || "Failed to create agency");
    } finally {
      setCreating(false);
    }
  };

  const handleUpdate = async () => {
    if (!editAgency || !editForm.name.trim()) return;
    setUpdating(true);
    try {
      await httpsCallable(functions, "updateAgency")({
        agencyId: editAgency.id,
        name: editForm.name.trim(),
        status: editForm.status,
      });
      toast.success("Agency updated successfully");
      setEditAgency(null);
      load();
    } catch (err) {
      console.error(err);
      toast.error(err.message || "Failed to update agency");
    } finally {
      setUpdating(false);
    }
  };

  const handleSwitchAgency = (agency) => {
    setActiveAgencyId(agency.id);
    toast.success(`Switched active context to: ${agency.name}`);
    navigate("/dashboard");
  };

  const handleViewAllAgencies = () => {
    setActiveAgencyId(null);
    toast.info("Switched to Global Multi-Agency Overview");
  };

  const toggleStatus = async (agency) => {
    const nextStatus = agency.status === "suspended" ? "active" : "suspended";
    // Suspending locks a whole agency out at once, so it is confirmed (it used to happen on one icon click).
    if (nextStatus === "suspended") {
      const subs = subAccountCounts[agency.id] || 0;
      const ok = await confirmAction({
        title: `Suspend "${agency.name || "this agency"}"?`,
        description: `Everyone in this agency${subs ? ` and its ${subs} sub-account${subs === 1 ? "" : "s"}` : ""} is locked out until you reactivate it. Nothing is deleted.`,
        confirmText: "Suspend Agency",
        tone: "danger",
      });
      if (!ok) return;
    }
    try {
      await httpsCallable(functions, "updateAgency")({ agencyId: agency.id, status: nextStatus });
      toast.success(nextStatus === "suspended" ? "Agency suspended" : "Agency reactivated");
      load();
    } catch (err) {
      toast.error(err.message || "Failed to update agency");
    }
  };

  const handleDelete = async (agency) => {
    if (!(await confirmAction({ title: `Delete "${agency.name}"?`, description: "The agency is permanently deleted. This only works if it has no sub-accounts left.", confirmText: "Delete Agency", typeToConfirm: agency.name || undefined }))) return;
    try {
      await httpsCallable(functions, "deleteAgency")({ agencyId: agency.id });
      if (activeAgencyId === agency.id) {
        setActiveAgencyId(null);
      }
      toast.success("Agency deleted");
      load();
    } catch (err) {
      toast.error(err.message || "Failed to delete agency");
    }
  };

  const totalSubAccounts = Object.values(subAccountCounts).reduce((a, b) => a + b, 0);
  const totalUsers = Object.values(userCounts).reduce((a, b) => a + b, 0);
  const activeAgenciesCount = agencies.filter((a) => a.status !== "suspended").length;

  const labelCls = "mb-1.5 block text-[12.5px] font-medium text-ink-3";
  const focusName = activeAgencyId ? (agencies.find((a) => a.id === activeAgencyId)?.name || activeAgencyId) : "All Agencies";

  return (
    <Page>
      <PageHeader
        title="Agencies"
        description="Create, open, suspend and remove agencies on the platform."
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={load}
              disabled={loading}
              aria-label="Refresh"
              title="Refresh"
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button size="sm" onClick={() => setShowForm(true)}>
              <Plus aria-hidden="true" />
              Create Agency
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatCard label="Agencies" value={agencies.length} hint={`${activeAgenciesCount} active`} icon={Shield} />
        <StatCard label="Sub-Accounts" value={totalSubAccounts} hint="Across all agencies" icon={Building2} />
        <StatCard label="Members" value={totalUsers} hint="Owners, admins and staff" icon={UsersIcon} />
        <div className="panel p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[12.5px] font-medium text-ink-3">Current Scope</p>
            <Layers aria-hidden="true" className="h-4 w-4 text-ink-4" />
          </div>
          <p className="mt-2 truncate text-[18px] font-semibold leading-8 tracking-[-0.01em] text-ink">{focusName}</p>
          {activeAgencyId ? (
            <button type="button" onClick={handleViewAllAgencies} className="mt-1 text-[12px] font-medium text-blue-300 hover:underline">
              Reset to All Agencies
            </button>
          ) : (
            <p className="mt-1 text-[12px] text-ink-3">Viewing every agency</p>
          )}
        </div>
      </StatGrid>

      <Section title="All Agencies" flush>
        {!loading && agencies.length === 0 ? (
          <EmptyState
            icon={Shield}
            title="No agencies yet"
            body="Create the first agency, then invite its owner."
            action={<Button size="sm" onClick={() => setShowForm(true)}><Plus aria-hidden="true" /> Create Agency</Button>}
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
                        <StatusPill tone={suspended ? "red" : "green"} className="capitalize">{agency.status || "active"}</StatusPill>
                        {isSelected && (
                          <StatusPill tone="blue" dot={false}><Check className="h-3 w-3" aria-hidden="true" /> Current Scope</StatusPill>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-ink-3">
                        {agency.owner_email ? `${agency.owner_email} · ` : ""}
                        {subAccountCounts[agency.id] || 0} sub-accounts · {userCounts[agency.id] || 0} members
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-shrink-0 items-center gap-1">
                    <Button size="sm" variant="outline" className="h-7" onClick={() => handleSwitchAgency(agency)}>
                      {isSelected ? "Open Dashboard" : "Manage Agency"}
                      <ArrowRight aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={`Edit ${agency.name}`}
                      title="Edit agency"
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
                      aria-label={`Adjust balance for ${agency.name}`}
                      title="Adjust balance"
                      onClick={() => setAdjustAgency(agency)}
                    >
                      <Wallet aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3"
                      aria-label={suspended ? `Reactivate ${agency.name}` : `Suspend ${agency.name}`}
                      title={suspended ? "Reactivate agency" : "Suspend agency"}
                      onClick={() => toggleStatus(agency)}
                    >
                      {suspended ? <CheckCircle2 aria-hidden="true" /> : <Ban aria-hidden="true" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                      aria-label={`Delete ${agency.name}`}
                      title="Delete agency"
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
            <DialogTitle>Create Agency</DialogTitle>
            <DialogDescription>Each agency is a separate workspace with its own sub-accounts and team.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="new-agency-name" className={labelCls}>Agency name *</Label>
              <Input
                id="new-agency-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Apex Digital Media"
              />
            </div>
            <div>
              <Label htmlFor="new-agency-owner" className={labelCls}>Owner email (optional)</Label>
              <Input
                id="new-agency-owner"
                value={form.owner_email}
                onChange={(e) => setForm((f) => ({ ...f, owner_email: e.target.value }))}
                placeholder="e.g. owner@apexdigital.com"
                type="email"
                name="owner_email"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={handleCreate} disabled={creating || !form.name.trim()}>
              {creating ? "Creating…" : "Create Agency"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Agency Modal */}
      <Dialog open={Boolean(editAgency)} onOpenChange={(open) => !open && setEditAgency(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Agency</DialogTitle>
            <DialogDescription>Change the agency name or status.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="edit-agency-name" className={labelCls}>Agency name *</Label>
              <Input
                id="edit-agency-name"
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div>
              <Label htmlFor="edit-agency-status" className={labelCls}>Status</Label>
              <select
                id="edit-agency-status"
                value={editForm.status}
                onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                className="h-9 w-full rounded-lg border border-line-2 bg-surface-2 px-3 text-[13px] text-ink"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditAgency(null)}>Cancel</Button>
            <Button onClick={handleUpdate} disabled={updating || !editForm.name.trim()}>
              {updating ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {adjustAgency && <AdjustBalanceDialog key={adjustAgency.id} agency={adjustAgency} onClose={() => setAdjustAgency(null)} />}
    </Page>
  );
}
