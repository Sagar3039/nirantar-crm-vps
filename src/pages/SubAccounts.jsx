import { createSubAccount, adoptLateSubAccounts, withVpsBornSubAccounts } from "@/lib/subAccountCreate";
import { listSnapshots, deploySnapshot, describeDeploy } from "@/lib/snapshotsApi";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Plus, Building2, Phone, Mail, MoreHorizontal, Edit, Trash2,
  ExternalLink, Search, RefreshCw, LayoutGrid, List, MapPin, Clock, X,
  CheckCircle2, Shield, Copy, Check, PauseCircle, PlayCircle, Undo2, SlidersHorizontal
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Page, PageHeader, Section, Segmented, StatCard, StatGrid, EmptyState, StatusPill, Toolbar, NativeSelect } from "@/components/app/kit";
import SubAccountForm from "@/components/subaccounts/SubAccountForm";
import CreateSubAccountWizard from "@/components/subaccounts/CreateSubAccountWizard";
import { assignSubAccountOwnerAfterSave, stripLegacyOwnerEmail } from "@/lib/subAccountOwner";
import { withCurrentRecordingSettings } from "@/utils/versionHistory";
import { subAccountOnVps, writeSubAccount } from "@/lib/tenancyWrites";
import { changedFields } from "@/lib/tenancyWritesModel";
import { collection, query, where, getDocs, doc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";
import { deletionConfirmWord, deletionBannerText } from "@/lib/dataRightsModel";
import { scopeSubAccounts, subAccountScopeHint } from "@/lib/subAccountScope";
import { browserTimeZone } from "@/lib/localeDefaults";

const _listDocs = async (coll, sortField, limitNum, user) => {
  try {
    const fetchedMap = new Map();
    if (coll === "SubAccount") {
      if (user?.isPlatformAdmin) {
        const snap = await getDocs(collection(db, coll));
        snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
      } else {
        if (user?.agency_id) {
          try {
            const snap = await getDocs(query(collection(db, coll), where("agency_id", "==", user.agency_id)));
            snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch (err) {
            console.warn("Failed to fetch subaccounts by agency_id:", err);
          }
        }
        const assigned = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];
        if (assigned.length > 0) {
          const snaps = await Promise.all(
            assigned.map((id) => getDoc(doc(db, coll, id)).catch((err) => {
              console.warn(`Failed to fetch assigned subaccount ${id}:`, err);
              return null;
            }))
          );
          snaps.filter((s) => s && s.exists()).forEach((s) => fetchedMap.set(s.id, { id: s.id, ...s.data() }));
        }
        if (user?.uid) {
          try {
            const ownSnap = await getDocs(query(collection(db, coll), where("owner_uid", "==", user.uid)));
            ownSnap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch (err) {
            console.warn("Failed to fetch subaccounts by owner_uid:", err);
          }
        }
        if (user?.email) {
          const cleanEmail = user.email.toLowerCase().trim();
          try {
            const emailSnap = await getDocs(query(collection(db, coll), where("owner_email", "==", cleanEmail)));
            emailSnap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
          } catch (err) {
            console.warn("Failed to fetch subaccounts by owner_email:", err);
          }
        }
      }
    } else {
      const snap = await getDocs(collection(db, coll));
      snap.docs.forEach((d) => fetchedMap.set(d.id, { id: d.id, ...d.data() }));
    }
    let results = Array.from(fetchedMap.values());
    if (sortField) {
      const desc = sortField.startsWith('-');
      const field = desc ? sortField.slice(1) : sortField;
      results.sort((a, b) => {
        const aVal = a[field] || '';
        const bVal = b[field] || '';
        return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
      });
    }
    if (limitNum) {
      results = results.slice(0, limitNum);
    }
    return results;
  } catch (err) {
    console.error("Failed to list sub-accounts:", err);
    return [];
  }
};

const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), {
    ...data,
    created_date: new Date().toISOString(),
  });
  return { id: ref.id, ...data };
};

const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), {
    ...data,
    updated_at: new Date().toISOString(),
  });
  return { id, ...data };
};


const STATUS_CONFIG = {
  active: { label: "Active", tone: "green" },
  trial: { label: "Trialing", tone: "blue" },
  suspended: { label: "Suspended", tone: "red" },
  paused: { label: "Paused", tone: "neutral" },
};

/** Agency pause / deletion state wins over the informational status field. */
const statusKey = (a) => (a.lifecycle_status === "paused" ? "paused" : a.status);

/** GHL Manage Client actions: pause / resume / delete (24h undo) / undo. */
const lifecycleAction = (accountId, action, extra = {}) =>
  httpsCallable(functions, "subAccountLifecycle")({ accountId, action, ...extra }).then((r) => r.data);

const PLAN_CONFIG = {
  starter: { label: "Starter" },
  pro: { label: "Pro" },
  enterprise: { label: "Enterprise" },
};

const emptyForm = {
  name: "", business_type: "", first_name: "", last_name: "",
  email: "", phone: "", phone_country_code: "", address: "",
  city: "", state: "", country: "", postal_code: "", website: "",
  timezone: "", status: "active", plan: "starter", social_links: {}
};

export default function SubAccounts() {
  const navigate = useNavigate();
  const { user, activeAgencyId, setActiveAgencyId, refreshUserProfile } = useAuth();
  const ent = useEntitlements();
  const subLimit = ent.limit("sub_accounts");
  const subUsed = ent.usage?.sub_accounts ?? 0;
  const atLimit = !user?.isPlatformAdmin && subLimit !== -1 && subUsed >= subLimit;
  const [accounts, setAccounts] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showWizard, setShowWizard] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [lastCreated, setLastCreated] = useState(null); // the "add a phone number" nudge after a create
  const [copiedPassword, setCopiedPassword] = useState(false);
  // Optional snapshot loaded into a new sub-account right after it is created.
  const [snapshotOptions, setSnapshotOptions] = useState({ loading: false, items: [], error: "" });
  const [snapshotChoice, setSnapshotChoice] = useState("");
  const canUseSnapshots = Boolean(user?.isPlatformAdmin) || !ent.ready || ent.hasFeature("snapshots");

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [selectedAgencyFilter, setSelectedAgencyFilter] = useState(activeAgencyId || "all");
  const [viewMode, setViewMode] = useState("grid"); // 'grid' | 'table'

  useEffect(() => {
    setSelectedAgencyFilter(activeAgencyId || "all");
  }, [activeAgencyId]);

  const load = async () => {
    setLoading(true);
    try {
      if (user?.isPlatformAdmin) {
        const agSnap = await getDocs(collection(db, "Agency")).catch(() => ({ docs: [] }));
        setAgencies((agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() })));
      }
      const fsList = await _listDocs("SubAccount", "-created_date", 150, user);
      // sub-accounts on the VPS show their VPS state; ones created there without a Firebase copy are added
      const data = await withVpsBornSubAccounts(fsList, { agencyId: user?.isPlatformAdmin ? (activeAgencyId || null) : null });
      setAccounts(data);
      // safety net: one somebody still created on Firebase moves onto the VPS when it is empty
      if (user?.isPlatformAdmin || user?.isAgencyOwner) {
        adoptLateSubAccounts(fsList).then((r) => {
          if (r.adopted.length) toast.success(`${r.adopted.length} new sub-account${r.adopted.length === 1 ? " was" : "s were"} moved onto the new servers.`);
        });
      }
    } catch (err) {
      console.error("Failed to load subaccounts:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [user?.agency_id, user?.isPlatformAdmin]);

  const openNew = () => {
    setForm({
      ...emptyForm,
      // A new sub-account starts in the creator's own time zone (they can change it); never a US default.
      timezone: browserTimeZone(),
      agency_id: activeAgencyId || user?.agency_id || (agencies.length > 0 ? agencies[0].id : ""),
    });
    setEditing(null);
    setSnapshotChoice("");
    setShowWizard(true); // GoHighLevel's create flow (CreateSubAccountWizard); editing keeps the form dialog
    const agencyForSnapshots = user?.isPlatformAdmin ? (activeAgencyId || null) : (user?.agency_id || null);
    if (canUseSnapshots && agencyForSnapshots) {
      setSnapshotOptions({ loading: true, items: [], error: "" });
      listSnapshots(agencyForSnapshots)
        .then((res) => setSnapshotOptions({ loading: false, items: res.snapshots || [], error: "" }))
        .catch((err) => setSnapshotOptions({ loading: false, items: [], error: err.message || "Could not load snapshots." }));
    } else {
      setSnapshotOptions({ loading: false, items: [], error: "" });
    }
  };
  const openEdit = (a) => { setForm({...a}); setEditing(a.id); setShowForm(true); };

  /**
   * Creates a sub-account (on the VPS: src/lib/subAccountCreate.js), sets up its owner login and loads the chosen
   * snapshot. -> the created sub-account, or null (an error toast was shown). Used by the create wizard too.
   */
  const createAndSetUp = async ({ form: f, agencyId, snapshotId = "", snapshotName = "Snapshot", invite = true }) => {
    const cleanEmail = String(f.email || f.owner_email || "").trim().toLowerCase();
    const cleanForm = stripLegacyOwnerEmail({ ...f, email: cleanEmail, owner_email: cleanEmail });
    if (!invite) delete cleanForm.owner_email; // no owner login: the e-mail is only the sub-account's main e-mail
    // Created server-side so the plan's sub-account limit cannot be bypassed; live on the VPS at once.
    const created = await createSubAccount({ agencyId, account: cleanForm, isPlatformAdmin: Boolean(user?.isPlatformAdmin) });
    for (const w of created.warnings || []) toast.warning(w);
    if (created.agency_id && agencyId && created.agency_id !== agencyId) {
      toast.error(`The sub-account was created under another agency (${created.agency_id}) than the one chosen. Move it or delete it and try again.`);
    }
    let assignResult = null;
    if (invite && created.mirrored !== false && cleanEmail) {
      // The Firebase login of the owner (Firestore copy + Firebase Auth), as before; the VPS set up their access already.
      if (!created.onVps) await _updateDoc("SubAccount", created.id, { owner_email: cleanEmail, email: cleanEmail }).catch(() => {});
      assignResult = await assignSubAccountOwnerAfterSave(created.id, { ...cleanForm, phone: cleanForm.rep_phone || cleanForm.phone });
      if (assignResult?.uid && !created.onVps) {
        await _updateDoc("SubAccount", created.id, { owner_uid: assignResult.uid, owner_email: cleanEmail, email: cleanEmail }).catch(() => {});
      }
    } else if (invite && created.owner?.isNew) {
      toast.success(created.owner.emailSent ? `An invitation to sign in was e-mailed to ${cleanEmail}.` : `Owner added; the invitation e-mail could not be sent to ${cleanEmail}.`);
    }
    if (cleanEmail === user?.email?.toLowerCase() && typeof refreshUserProfile === "function") await refreshUserProfile();
    if (assignResult?.isNew && assignResult?.tempPassword) {
      setCreatedCredentials({ accountName: cleanForm.name, email: cleanEmail, tempPassword: assignResult.tempPassword, emailSent: assignResult.emailSent });
    }
    toast.success("Sub-account created successfully");
    if (snapshotId) {
      try {
        const res = await deploySnapshot(agencyId, snapshotId, created.id, "skip");
        toast.success(`Loaded "${snapshotName}" into ${cleanForm.name}: ${describeDeploy(res)}.`);
      } catch (deployErr) {
        // The sub-account exists either way; say so, and how to retry.
        toast.error(`${cleanForm.name} was created, but "${snapshotName}" could not be loaded: ${deployErr?.message || "unknown error"}. Deploy it again from Account Snapshots.`);
      }
    }
    setLastCreated(created);
    return created;
  };

  const handleSave = async () => {
    if (!form.name?.trim()) {
      toast.error("Please enter an Account Name.");
      return;
    }
    const cleanEmail = (form.email || "").trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      toast.error("Please enter a valid Owner Email address for this sub-account.");
      return;
    }

    setSaving(true);
    try {
      // A sub-account always belongs to exactly one agency. Agency owners can
      // only create inside their own agency; only a platform admin picks one.
      const targetAgencyId = user?.isPlatformAdmin
        ? (form.agency_id || activeAgencyId || null)
        : (user?.agency_id || null);
      if (!targetAgencyId) {
        toast.error("No agency is linked to your account yet. Please reload or contact support.");
        setSaving(false);
        return;
      }

      if (editing) {
        const cleanForm = stripLegacyOwnerEmail({ ...form, email: cleanEmail, owner_email: cleanEmail });
        // The form holds the whole row as it was when opened. Its settings.call_recording_* (changed only through the
        // saveRecordingSettings callable) are swapped for the stored values, so the save never touches them.
        const update = await withCurrentRecordingSettings(editing, {
          ...cleanForm, agency_id: targetAgencyId, email: cleanEmail, owner_email: cleanEmail,
        });
        // A VPS sub-account: only what the form changed goes to the VPS (the master) first, then to Firestore; the
        // row in this list is the Firebase copy and may be older than the VPS (src/lib/tenancyWrites.js).
        const onVps = subAccountOnVps(editing);
        const saveEdit = (data) => {
          if (!onVps) return _updateDoc("SubAccount", editing, data);
          const changed = changedFields(accounts.find((a) => a.id === editing) || {}, data);
          return Object.keys(changed).length ? writeSubAccount(editing, changed, { label: "Sub-account" }) : null;
        };
        await saveEdit(update);
        const assignResult = await assignSubAccountOwnerAfterSave(editing, cleanForm);
        if (assignResult?.uid) {
          await saveEdit({
            owner_uid: assignResult.uid,
            owner_email: cleanEmail,
            email: cleanEmail,
          }).catch(() => {});
        }
        if (cleanEmail === user?.email?.toLowerCase() && typeof refreshUserProfile === "function") {
          await refreshUserProfile();
        }
        toast.success("Sub-account updated successfully");
      } else {
        await createAndSetUp({ form: { ...form, email: cleanEmail, owner_email: cleanEmail }, agencyId: targetAgencyId, snapshotId: snapshotChoice,
          snapshotName: snapshotOptions.items.find((x) => x.id === snapshotChoice)?.name || "Snapshot" });
      }
      setShowForm(false);
      load();
    } catch (err) {
      console.error("Save error:", err);
      toast.error("Failed to save sub-account: " + (err?.message || ""));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id, name) => {
    // The name, or the id of a sub-account without one (the same word the server checks): never nothing to type.
    const word = deletionConfirmWord(name, id);
    const named = Boolean(String(name || "").trim());
    const description = "Its users are locked out right away and its published workflows stop. You can undo this for 24 hours; after that the sub-account and all its data (contacts, conversations, workflows, sites, uploaded files, call recordings…) are permanently deleted.\n\nTo keep a copy, cancel and export it first: open the account, then Settings > Export & Delete Data."
      + (named ? "" : "\n\nThis sub-account has no name: type its ID to confirm.");
    if (!(await confirmAction({ title: `Delete "${named ? String(name).trim() : word}"?`, description, confirmText: "Delete Sub-Account", typeToConfirm: word }))) return;
    try {
      const r = await lifecycleAction(id, "delete");
      // the server's purge time shows at once (the list row may be a Firebase copy that has not caught up)
      if (r?.purge_at) setAccounts((list) => list.map((a) => (a.id === id ? { ...a, lifecycle_status: "pending_deletion", purge_at: r.purge_at } : a)));
      toast.success("Sub-account scheduled for deletion", {
        description: "You have 24 hours to undo this.",
        action: { label: "Undo", onClick: () => handleUndoDelete(id) },
        duration: 10000,
      });
      load();
    } catch (err) {
      toast.error(err?.message || "Failed to delete sub-account");
    }
  };

  const handleUndoDelete = async (id) => {
    try {
      await lifecycleAction(id, "undo_delete");
      toast.success("Deletion undone");
      load();
    } catch (err) {
      toast.error(err?.message || "Could not undo the deletion");
    }
  };

  const handlePauseToggle = async (a) => {
    const pausing = a.lifecycle_status !== "paused";
    if (pausing && !(await confirmAction({ title: `Pause "${a.name || 'this account'}"?`, description: "Its users will not be able to log in and all its published workflows move to draft (they are not republished automatically when you resume). You can still open it as an agency admin.", confirmText: "Pause Sub-Account" }))) return;
    try {
      const r = await lifecycleAction(a.id, pausing ? "pause" : "resume");
      toast.success(pausing ? `Sub-account paused${r?.workflows_drafted ? ` · ${r.workflows_drafted} workflow(s) moved to draft` : ""}` : "Sub-account resumed");
      load();
    } catch (err) {
      toast.error(err?.message || "Action failed");
    }
  };

  // Filter accounts. A platform admin loads every agency's sub-accounts; with one agency selected, the stats, the
  // pending-deletion list and the table cover that agency only.
  const scopedAccounts = scopeSubAccounts(accounts, { isPlatformAdmin: Boolean(user?.isPlatformAdmin), agencyFilter: selectedAgencyFilter });
  const pendingDeletion = scopedAccounts.filter((a) => a.lifecycle_status === "pending_deletion");
  const filteredAccounts = scopedAccounts.filter((a) => {
    if (a.lifecycle_status === "pending_deletion") return false;
    const matchesStatus =
      statusFilter === "all" ||
      (statusFilter === "active" && statusKey(a) === "active") ||
      (statusFilter === "trial" && statusKey(a) === "trial") ||
      (statusFilter === "suspended" && ["suspended", "paused"].includes(statusKey(a)));

    const matchesPlan =
      planFilter === "all" ||
      (planFilter === "starter" && a.plan === "starter") ||
      (planFilter === "pro" && a.plan === "pro") ||
      (planFilter === "enterprise" && a.plan === "enterprise");

    const q = searchQuery.toLowerCase().trim();
    const matchesSearch =
      !q ||
      a.name?.toLowerCase().includes(q) ||
      a.business_type?.toLowerCase().includes(q) ||
      a.email?.toLowerCase().includes(q) ||
      a.city?.toLowerCase().includes(q);

    return matchesStatus && matchesPlan && matchesSearch;
  });

  const activeCount = scopedAccounts.filter(a => statusKey(a) === "active" && a.lifecycle_status !== "pending_deletion").length;
  const trialCount = scopedAccounts.filter(a => a.status === "trial").length;
  const enterpriseCount = scopedAccounts.filter(a => a.plan === "enterprise" || a.plan === "pro").length;
  const scopeHint = subAccountScopeHint({
    isPlatformAdmin: Boolean(user?.isPlatformAdmin),
    agencyFilter: selectedAgencyFilter,
    agencyName: agencies.find((ag) => ag.id === selectedAgencyFilter)?.name || "",
  });

  const accountMenu = (a) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
        <Button aria-label={`Actions for ${a.name || "sub-account"}`} variant="ghost" size="icon" className="relative z-10 h-7 w-7 text-ink-4 hover:text-ink">
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()} className="w-52 p-1">
        <DropdownMenuItem onClick={() => navigate(`/account/${a.id}/launchpad`)} className="cursor-pointer gap-2 text-[13px]">
          <ExternalLink className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Open Account
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openEdit(a)} className="cursor-pointer gap-2 text-[13px]">
          <Edit className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Edit Details
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate(`/sub-accounts/${a.id}/config`)} className="cursor-pointer gap-2 text-[13px]">
          <SlidersHorizontal className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Configure Account
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => handlePauseToggle(a)} className="cursor-pointer gap-2 text-[13px]">
          {a.lifecycle_status === "paused"
            ? <><PlayCircle className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Resume Account</>
            : <><PauseCircle className="h-3.5 w-3.5 text-ink-4" aria-hidden="true" /> Pause Account</>}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => handleDelete(a.id, a.name)} className="cursor-pointer gap-2 text-[13px] text-red-300 focus:text-red-300">
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete Account
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const agencyName = (a) => agencies.find((ag) => ag.id === a.agency_id)?.name || a.agency_id;

  const avatar = (a, size = "h-8 w-8") => (
    <span className={cn("grid flex-shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-3 text-[12px] font-semibold text-ink-2 ring-1 ring-line-2", size)}>
      {a.logo_url ? <img src={a.logo_url} alt="" className="h-full w-full object-cover" /> : (a.name?.[0]?.toUpperCase() || "A")}
    </span>
  );

  const usageLabel = `${subUsed} of ${subLimit} used`;

  return (
    <Page>
      <PageHeader
        title={<span className="inline-flex items-center gap-2">Sub-accounts <StatusPill tone="neutral" dot={false}>{scopedAccounts.length} Sub-account{scopedAccounts.length === 1 ? "" : "s"}</StatusPill></span>}
        description="Each client gets its own CRM workspace with contacts, pipelines, inbox and phone."
        actions={
          <>
            {subLimit !== -1 && !user?.isPlatformAdmin && (
              <StatusPill tone={atLimit ? "red" : "neutral"} dot={atLimit}>{usageLabel}</StatusPill>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={load}
              disabled={loading}
              aria-label="Refresh sub-accounts"
              title="Refresh"
              className="h-8 w-8 text-ink-3"
            >
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              disabled={atLimit}
              title={atLimit ? "Your plan's sub-account limit is reached. Upgrade in Settings → Billing." : undefined}
              onClick={openNew}
            >
              <Plus aria-hidden="true" />
              Create Sub-Account
            </Button>
          </>
        }
      />

      <StatGrid>
        <StatCard label="Total Accounts" value={scopedAccounts.length} hint={scopeHint} icon={Building2} />
        <StatCard
          label="Active"
          value={activeCount}
          hint={`${scopedAccounts.length ? Math.round((activeCount / scopedAccounts.length) * 100) : 0}% of these accounts`}
          icon={CheckCircle2}
        />
        <StatCard label="Trialing" value={trialCount} hint="Still onboarding" icon={Clock} />
        <StatCard label="Pro & Enterprise" value={enterpriseCount} hint="Accounts on paid tiers" icon={Shield} />
      </StatGrid>

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" aria-hidden="true" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Sub-Account"
              aria-label="Search sub-accounts"
              className="h-8 pl-8 pr-8 text-[13px]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-ink-4 hover:text-ink-2"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {user?.isPlatformAdmin && agencies.length > 0 && (
              <label className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-1 pl-2.5 pr-1 text-[12.5px] text-ink-2">
                <Shield className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" />
                <span className="sr-only">Filter by agency</span>
                <select
                  value={selectedAgencyFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedAgencyFilter(val);
                    if (val !== "all") setActiveAgencyId(val);
                    else setActiveAgencyId(null);
                  }}
                  className="h-full cursor-pointer bg-transparent pr-1 text-[12.5px] font-medium text-ink-2 outline-none"
                >
                  <option value="all">All Agencies ({accounts.length})</option>
                  {agencies.map((ag) => (
                    <option key={ag.id} value={ag.id}>{ag.name}</option>
                  ))}
                </select>
              </label>
            )}

            <Segmented
              items={[
                { key: "all", label: "All" },
                { key: "active", label: "Active" },
                { key: "trial", label: "Trial" },
                { key: "suspended", label: "Suspended" },
              ]}
              value={statusFilter}
              onChange={setStatusFilter}
            />

            <div role="radiogroup" aria-label="View" className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-line bg-surface-1 p-0.5">
              {[
                { key: "grid", label: "Grid view", icon: LayoutGrid },
                { key: "table", label: "Table view", icon: List },
              ].map((v) => (
                <button
                  key={v.key}
                  type="button"
                  role="radio"
                  aria-checked={viewMode === v.key}
                  aria-label={v.label}
                  title={v.label}
                  onClick={() => setViewMode(v.key)}
                  className={cn(
                    "grid h-full w-7 place-items-center rounded-md transition-colors",
                    viewMode === v.key ? "bg-surface-4 text-ink" : "text-ink-4 hover:text-ink"
                  )}
                >
                  <v.icon className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </Toolbar>

        {pendingDeletion.length > 0 && (
          <ul className="divide-y divide-red-500/20 border-b border-line bg-red-500/[0.06]">
            {pendingDeletion.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-5 py-2.5 text-[13px] text-red-300">
                <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="flex-1">
                  {deletionBannerText(a.name, a.purge_at, { requestedAt: a.deletion_requested_at })}
                </span>
                <Button size="sm" variant="outline" className="h-7" onClick={() => handleUndoDelete(a.id)}>
                  <Undo2 aria-hidden="true" /> Undo Delete
                </Button>
              </li>
            ))}
          </ul>
        )}

        {loading ? (
          <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading sub-accounts…">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-[148px] animate-pulse rounded-xl border border-line bg-surface-2" />
            ))}
          </div>
        ) : filteredAccounts.length === 0 ? (
          searchQuery || statusFilter !== "all" ? (
            <EmptyState
              icon={Search}
              title="No sub-accounts match"
              body={searchQuery ? `Nothing matches "${searchQuery}". Try another name, city or email.` : "No accounts have this status."}
              action={
                <Button variant="outline" size="sm" onClick={() => { setSearchQuery(""); setStatusFilter("all"); }}>
                  Clear Filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Building2}
              title="No sub-accounts yet"
              body="Create a sub-account for each client. They get their own contacts, pipelines and inbox."
              action={
                <Button size="sm" onClick={openNew} disabled={atLimit}>
                  <Plus aria-hidden="true" /> Create Sub-Account
                </Button>
              }
            />
          )
        ) : viewMode === "grid" ? (
          <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
            {filteredAccounts.map((a) => {
              const statusCfg = STATUS_CONFIG[statusKey(a)] || STATUS_CONFIG.active;
              const planCfg = PLAN_CONFIG[a.plan] || PLAN_CONFIG.starter;
              const location = [a.address, a.city, a.state, a.postal_code].filter(Boolean).join(", ");
              const day = (v) => { const t = v ? new Date(typeof v === "string" ? v : v?.toDate?.() || v) : null; return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString() : null; };
              return (
                <article
                  key={a.id}
                  className="group relative flex flex-col rounded-xl border border-line bg-surface-1 p-4 transition-colors hover:border-line-2 hover:bg-surface-2"
                >
                  <div className="flex items-start gap-3">
                    {avatar(a, "h-9 w-9")}
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[14px] font-semibold text-ink">
                        <Link
                          to={`/account/${a.id}/launchpad`}
                          className="rounded-sm after:absolute after:inset-0 after:rounded-xl after:content-['']"
                        >
                          {a.name}
                        </Link>
                      </h3>
                      <p className="truncate text-[12.5px] text-ink-3">{a.business_type || "Client account"}</p>
                    </div>
                    {accountMenu(a)}
                  </div>

                  {a.lifecycle_status === "paused" ? (
                    <p role="status" className="relative z-10 mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[12px] text-amber-300">
                      Account Paused: Manual Action.{" "}
                      <button type="button" className="font-medium underline" onClick={() => handlePauseToggle(a)}>Click here</button> to resume.
                    </p>
                  ) : null}
                  <dl className="mt-4 space-y-1.5 text-[12.5px] text-ink-3">
                    {[
                      { icon: MapPin, value: location, label: "Address" },
                      { icon: Phone, value: a.phone, label: "Phone" },
                      { icon: Mail, value: a.email, label: "Email" },
                    ].filter((m) => m.value).map((m) => (
                      <div key={m.label} className="flex items-center gap-2">
                        <dt className="sr-only">{m.label}</dt>
                        <m.icon className="h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" />
                        <dd className="truncate">{m.value}</dd>
                      </div>
                    ))}
                  </dl>

                  <dl className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
                    <div><dt className="text-ink-4">Date Added</dt><dd className="text-ink-2">{day(a.created_date || a.created_at) || "—"}</dd></div>
                    <div><dt className="text-ink-4">Last Login</dt><dd className="text-ink-2">{day(a.last_login_at || a.last_active_at) || "—"}</dd></div>
                  </dl>
                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-4">
                    <StatusPill tone={statusCfg.tone}>{statusCfg.label}</StatusPill>
                    <StatusPill tone="neutral" dot={false}>{planCfg.label}</StatusPill>
                    {user?.isPlatformAdmin && a.agency_id && (
                      <span className="max-w-[140px] truncate text-[12px] text-ink-3">{agencyName(a)}</span>
                    )}
                    <Button size="sm" variant="outline" className="relative z-10 ml-auto h-7" onClick={() => navigate(`/account/${a.id}/launchpad`)}>
                      Switch to Sub-Account
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="h-9 border-b border-line text-[12px] font-medium text-ink-3">
                  <th className="px-5 font-medium">Name</th>
                  {user?.isPlatformAdmin && <th className="px-3 font-medium">Agency</th>}
                  <th className="px-3 font-medium">Business Type</th>
                  <th className="px-3 font-medium">Contact</th>
                  <th className="px-3 font-medium">Location</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="px-3 font-medium">Plan</th>
                  <th className="w-12 px-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-[13px]">
                {filteredAccounts.map((a) => {
                  const statusCfg = STATUS_CONFIG[statusKey(a)] || STATUS_CONFIG.active;
                  const planCfg = PLAN_CONFIG[a.plan] || PLAN_CONFIG.starter;
                  return (
                    <tr
                      key={a.id}
                      onClick={() => navigate(`/account/${a.id}/launchpad`)}
                      className="h-12 cursor-pointer transition-colors hover:bg-surface-2"
                    >
                      <td className="px-5">
                        <div className="flex items-center gap-2.5">
                          {avatar(a, "h-7 w-7")}
                          <Link
                            to={`/account/${a.id}/launchpad`}
                            onClick={(e) => e.stopPropagation()}
                            className="truncate font-medium text-ink hover:underline"
                          >
                            {a.name}
                          </Link>
                        </div>
                      </td>
                      {user?.isPlatformAdmin && <td className="px-3 text-ink-2">{agencyName(a) || "—"}</td>}
                      <td className="px-3 text-ink-2">{a.business_type || "Client account"}</td>
                      <td className="px-3 text-ink-3">
                        <div className="truncate">{a.email || "—"}</div>
                        {a.phone && <div className="text-[12px] text-ink-4">{a.phone}</div>}
                      </td>
                      <td className="px-3 text-ink-3">{[a.city, a.state].filter(Boolean).join(", ") || "—"}</td>
                      <td className="px-3"><StatusPill tone={statusCfg.tone}>{statusCfg.label}</StatusPill></td>
                      <td className="px-3 text-ink-2">{planCfg.label}</td>
                      <td className="px-3 text-right" onClick={(e) => e.stopPropagation()}>
                        {accountMenu(a)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {/* GoHighLevel's create flow: start screen (snapshot or blank) + 4-step wizard; live on the VPS at once */}
      <CreateSubAccountWizard
        open={showWizard}
        onOpenChange={(o) => { setShowWizard(o); if (!o && lastCreated) { setLastCreated(null); load(); } }}
        snapshots={snapshotOptions}
        canUseSnapshots={canUseSnapshots}
        defaultTimezone={browserTimeZone()}
        agencies={user?.isPlatformAdmin ? agencies : []}
        agencyId={activeAgencyId || user?.agency_id || (agencies.length > 0 ? agencies[0].id : "")}
        onCreate={async ({ form: f, agencyId: picked, account, snapshot }) => {
          // Platform admins: the wizard's Agency field decides (never the header filter); agency owners: their agency.
          const targetAgencyId = user?.isPlatformAdmin ? (picked || f.agency_id || null) : (user?.agency_id || null);
          if (!targetAgencyId) { toast.error("No agency is linked to your account yet. Please reload or contact support."); return null; }
          try {
            return await createAndSetUp({ form: { ...account, agency_id: targetAgencyId }, agencyId: targetAgencyId, snapshotId: snapshot?.id || "", snapshotName: snapshot?.name || "Snapshot", invite: f.invite_owner !== false });
          } catch (err) {
            toast.error("Failed to create the sub-account: " + (err?.message || ""));
            throw err;
          }
        }}
        onSwitch={(c) => { setShowWizard(false); navigate(`/account/${c.id}/launchpad`); }}
        onAddPhone={(c) => { setShowWizard(false); navigate(`/account/${c.id}/settings?tab=phone&buy=1`); }}
      />

      {/* Edit Sub-Account Modal (and the old create form, kept for no-JS-wizard fallbacks) */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Sub-Account" : "Add Sub-Account"}</DialogTitle>
            <DialogDescription>
              {editing ? "Update this client's details." : "Create a workspace for a client. The owner gets a login by email."}
            </DialogDescription>
          </DialogHeader>

          <div className="py-2">
            <SubAccountForm form={form} setForm={setForm} agencies={user?.isPlatformAdmin ? agencies : []} editingId={editing || null} />
            {!editing && canUseSnapshots && (
              <div className="mt-5 space-y-1.5 border-t border-line pt-4">
                <label htmlFor="sa-snapshot" className="block text-[12.5px] font-medium text-ink-2">Load a snapshot</label>
                <NativeSelect
                  id="sa-snapshot"
                  value={snapshotChoice}
                  onChange={(e) => setSnapshotChoice(e.target.value)}
                  disabled={snapshotOptions.loading}
                  aria-describedby="sa-snapshot-hint"
                >
                  <option value="">{snapshotOptions.loading ? "Loading snapshots…" : "Start empty (no snapshot)"}</option>
                  {snapshotOptions.items.map((sn) => (
                    <option key={sn.id} value={sn.id}>{sn.name}{sn.is_prebuilt ? " (industry template)" : ""}</option>
                  ))}
                </NativeSelect>
                <p id="sa-snapshot-hint" className={snapshotOptions.error ? "text-[12px] text-red-400" : "text-[12px] text-ink-3"}>
                  {snapshotOptions.error || "Its workflows, templates, pipelines, calendars and fields are copied in after the sub-account is created. Workflows start as drafts."}
                </p>
              </div>
            )}
          </div>

          <DialogFooter className="border-t border-line pt-4">
            <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving || !form.name}>
              {saving ? "Saving…" : editing ? "Save Changes" : "Create Sub-Account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Newly Created Owner Credentials Modal */}
      <Dialog open={Boolean(createdCredentials)} onOpenChange={(open) => !open && setCreatedCredentials(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Owner Login Created</DialogTitle>
            <DialogDescription>
              The owner of <span className="font-medium text-ink">{createdCredentials?.accountName}</span> can now sign in with these details.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-3 rounded-lg border border-line bg-surface-2 p-3.5">
              <div>
                <p className="text-[12px] font-medium text-ink-3">Owner email</p>
                <p className="mt-0.5 text-[13px] text-ink">{createdCredentials?.email}</p>
              </div>
              <div>
                <p className="text-[12px] font-medium text-ink-3">Temporary password</p>
                <div className="mt-1 flex items-center gap-2">
                  <code className="flex-1 truncate rounded-md border border-line bg-surface-1 px-2.5 py-1.5 font-mono text-[12.5px] text-ink">
                    {createdCredentials?.tempPassword}
                  </code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      navigator.clipboard.writeText(`Email: ${createdCredentials?.email}\nPassword: ${createdCredentials?.tempPassword}`);
                      setCopiedPassword(true);
                      setTimeout(() => setCopiedPassword(false), 2000);
                      toast.success("Credentials copied to clipboard");
                    }}
                    className="shrink-0"
                  >
                    {copiedPassword ? <Check className="text-emerald-400" aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    {copiedPassword ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
            </div>

            {createdCredentials?.emailSent ? (
              <p className="flex items-center gap-1.5 text-[12.5px] text-emerald-300">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Sign-in details were emailed to {createdCredentials?.email}.
              </p>
            ) : (
              <p className="text-[12.5px] text-amber-300">
                The invite email could not be sent. Copy these details and share them with your client.
              </p>
            )}
          </div>

          <DialogFooter>
            <Button onClick={() => setCreatedCredentials(null)} className="w-full">Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
