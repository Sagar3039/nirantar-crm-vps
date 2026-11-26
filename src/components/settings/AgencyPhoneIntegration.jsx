import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Search, RefreshCw, Filter, MoreVertical, CheckCircle2, XCircle, Loader2, Phone, AlertCircle, Download, ExternalLink, KeyRound } from "lucide-react";
import { downloadCsvFile } from "@/utils/csvHelper";
import { PHONE_STATUS_FILTERS, filterSubAccountsByPhone, subAccountPhoneCsv } from "@/lib/phoneIntegrationModel";
import { PageHeader, PageTabs, Section, StatusPill, EmptyState, Toolbar } from "@/components/app/kit";
import { collection, getDocs, getDoc, doc, updateDoc, query, where } from "firebase/firestore";
import { useAuth } from "@/lib/AuthContext";
import {
  listTwilioStatuses,
  validateTwilioCredentials,
  saveTwilioCredentials,
  reprovisionTwilioVoice,
  deleteTwilioCredentials,
  setDefaultTwilioNumber,
} from "@/lib/twilioCredentialsService";
import { confirmAction } from "@/components/app/confirm";
import { industryOf } from "@/utils/businessTypes";

// Sub-accounts scoped to the current agency for Agency Owners (or all for Platform Admins)
async function listSubAccounts(user, activeAgencyId) {
  if (!user) return [];
  try {
    const targetAgencyId = activeAgencyId || user?.agency_id;
    const resultsMap = new Map();

    // 1. If agency ID is known, query by agency_id
    if (targetAgencyId) {
      try {
        const q = query(collection(db, "SubAccount"), where("agency_id", "==", targetAgencyId));
        const snap = await getDocs(q);
        snap.docs.forEach((d) => resultsMap.set(d.id, { id: d.id, ...d.data() }));
      } catch (err) {
        console.warn("Could not query SubAccount by agency_id:", err);
      }
    } else if (user?.isPlatformAdmin) {
      try {
        const snap = await getDocs(collection(db, "SubAccount"));
        snap.docs.forEach((d) => resultsMap.set(d.id, { id: d.id, ...d.data() }));
      } catch (err) {
        console.warn("Could not query all SubAccounts:", err);
      }
    }

    // 2. Also fetch any sub-accounts assigned to user directly by document ID (always allowed by rules)
    const assignedIds = Array.isArray(user?.assigned_subaccounts) ? user.assigned_subaccounts : [];
    if (assignedIds.length > 0) {
      await Promise.all(
        assignedIds.map(async (id) => {
          if (resultsMap.has(id)) return;
          try {
            const snap = await getDoc(doc(db, "SubAccount", id));
            if (snap.exists()) {
              resultsMap.set(snap.id, { id: snap.id, ...snap.data() });
            }
          } catch (e) {
            console.warn(`Could not get SubAccount ${id}:`, e);
          }
        })
      );
    }

    // 3. If results are still empty and user has uid, also try by owner_uid
    if (resultsMap.size === 0 && user?.uid) {
      try {
        const qOwner = query(collection(db, "SubAccount"), where("owner_uid", "==", user.uid));
        const snapOwner = await getDocs(qOwner);
        snapOwner.docs.forEach((d) => resultsMap.set(d.id, { id: d.id, ...d.data() }));
      } catch (e) {
        console.warn("AgencyPhoneIntegration: query by owner_uid failed:", e?.message);
      }
    }

    // 4. Auto-heal: If subaccount is missing agency_id, but user has an agency_id, link it!
    if (targetAgencyId) {
      for (const [id, acc] of resultsMap.entries()) {
        if (!acc.agency_id) {
          acc.agency_id = targetAgencyId;
          updateDoc(doc(db, "SubAccount", id), { agency_id: targetAgencyId }).catch((err) => {
            console.warn(`AgencyPhoneIntegration: failed to link agency_id on SubAccount ${id}:`, err);
          });
        }
      }
    }

    const results = Array.from(resultsMap.values());
    results.sort((a, b) => (b.created_date || "").localeCompare(a.created_date || ""));
    return results.slice(0, 100);
  } catch (err) {
    console.error("Failed to list sub-accounts:", err);
    return [];
  }
}

const TABS = ["Agency Settings", "Sub Account Settings", "Account Creation"];
const AGENCY_ACCOUNT_ID = "agency_default";

export default function AgencyPhoneIntegration() {
  const { user, activeAgencyId } = useAuth();
  const [tab, setTab] = useState("Agency Settings");
  const [accounts, setAccounts] = useState([]);
  const [statusByAccount, setStatusByAccount] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  // Sub-account whose Twilio form the "Account Creation" tab shows (set from a row's menu on the Sub-Accounts tab).
  const [credentialsAccountId, setCredentialsAccountId] = useState(null);
  const setUpTwilioFor = (account) => {
    setCredentialsAccountId(account.id);
    setTab("Account Creation");
  };

  const reload = () => {
    setLoading(true);
    setLoadError("");
    Promise.allSettled([
      listSubAccounts(user, activeAgencyId),
      listTwilioStatuses({ agencyId: activeAgencyId || user?.agency_id }),
    ])
      .then(([accsResult, statusesResult]) => {
        if (accsResult.status === "fulfilled") {
          setAccounts(accsResult.value || []);
        } else {
          console.error("Failed to list sub-accounts:", accsResult.reason);
        }

        if (statusesResult.status === "fulfilled") {
          setStatusByAccount(statusesResult.value || {});
        } else {
          console.error("Failed to list Twilio statuses:", statusesResult.reason);
          const msg = statusesResult.reason?.message || "Failed to load phone integration data.";
          setLoadError(msg);
        }
      })
      .finally(() => setLoading(false));
  };

  useEffect(reload, [user?.agency_id, user?.assigned_subaccounts?.length, activeAgencyId]);

  const tabItems = TABS.map((t) => ({ key: t, label: t === "Sub Account Settings" ? "Sub-Accounts" : t === "Agency Settings" ? "Agency" : t }));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Phone Integration"
        description="Connect Twilio, choose your numbers and control calling for your agency and sub-accounts."
      >
        <PageTabs items={tabItems} value={tab} onChange={setTab} />
      </PageHeader>

      {loadError && (
        <div role="alert" className="flex items-center gap-3 rounded-xl border border-red-500/25 bg-red-500/[0.06] px-4 py-3">
          <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-red-400" />
          <p className="flex-1 text-[13px] text-ink-2">{loadError}</p>
          <Button variant="outline" size="sm" onClick={reload} className="shrink-0">
            <RefreshCw aria-hidden="true" /> Retry
          </Button>
        </div>
      )}

      {tab === "Agency Settings" && (
        <AgencySettingsTab
          statusByAccount={statusByAccount}
          loading={loading}
          reload={reload}
        />
      )}
      {tab === "Sub Account Settings" && (
        <SubAccountSettingsTab
          accounts={accounts}
          statusByAccount={statusByAccount}
          loading={loading}
          reload={reload}
          onSetUpTwilio={setUpTwilioFor}
        />
      )}
      {tab === "Account Creation" && (
        <AccountCreationTab
          accounts={accounts}
          statusByAccount={statusByAccount}
          reload={reload}
          selectedId={credentialsAccountId}
          onSelect={setCredentialsAccountId}
        />
      )}
    </div>
  );
}

function AgencySettingsTab({ statusByAccount, loading, reload }) {
  const agencyStatus = statusByAccount[AGENCY_ACCOUNT_ID] || null;

  if (loading) {
    return (
      <Section>
        <p className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading phone settings…
        </p>
      </Section>
    );
  }

  return (
    <div className="flex max-w-[760px] flex-col gap-6">
      {agencyStatus?.connected && (
        <Section>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="text-[13.5px] font-medium text-ink">Twilio</p>
                <StatusPill tone="green">Connected</StatusPill>
                {agencyStatus.voice_configured && <StatusPill tone="blue" dot={false}>Browser calling on</StatusPill>}
              </div>
              <p className="mt-0.5 font-mono text-[12px] text-ink-3">{agencyStatus.account_sid_masked}</p>
            </div>
            {agencyStatus.default_number && (
              <div>
                <p className="text-[12px] text-ink-3">Default number</p>
                <p className="font-mono text-[13px] tabular-nums text-ink">{agencyStatus.default_number}</p>
              </div>
            )}
          </div>
        </Section>
      )}

      <CredentialsForm
        key={AGENCY_ACCOUNT_ID}
        accountId={AGENCY_ACCOUNT_ID}
        accountName="Agency Default"
        heading="Agency Twilio account"
        description="Sub-accounts use these credentials and numbers for calls and SMS unless they have their own."
        initialStatus={agencyStatus}
        reload={reload}
      />
    </div>
  );
}

function SubAccountSettingsTab({ accounts, statusByAccount, loading, reload, onSetUpTwilio }) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const filtered = filterSubAccountsByPhone(accounts, statusByAccount, { search, status: statusFilter });
  const filterLabel = PHONE_STATUS_FILTERS.find((f) => f.key === statusFilter)?.label || "All";

  const exportCsv = () => {
    if (filtered.length === 0) {
      toast.error("No sub-accounts to export.");
      return;
    }
    downloadCsvFile(subAccountPhoneCsv(filtered, statusByAccount), "sub-account-phone-settings.csv");
    toast.success(`Exported ${filtered.length} sub-account${filtered.length === 1 ? "" : "s"}.`);
  };

  return (
    <Section
      flush
      title="Sub-account phone settings"
      description={`${accounts.length} ${accounts.length === 1 ? "sub-account" : "sub-accounts"} · sub-accounts without their own Twilio account use the agency's`}
      actions={
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={loading || filtered.length === 0}>
          <Download aria-hidden="true" /> Export CSV
        </Button>
      }
    >
      <Toolbar className="border-y border-line px-5 py-3">
        <div className="relative w-full max-w-[280px]">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-4" />
          <Input
            type="search"
            aria-label="Search sub-accounts"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sub-accounts…"
            className="h-8 pl-8 text-[13px]"
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className={cn(statusFilter !== "all" && "border-primary/40 text-blue-300")}>
                <Filter aria-hidden="true" />
                {statusFilter === "all" ? "Filter" : filterLabel}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel>Phone provider</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={statusFilter} onValueChange={setStatusFilter}>
                {PHONE_STATUS_FILTERS.map((f) => (
                  <DropdownMenuRadioItem key={f.key} value={f.key} className="cursor-pointer">{f.label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button aria-label="Refresh" variant="ghost" size="icon" className="h-8 w-8" onClick={reload}><RefreshCw aria-hidden="true" /></Button>
        </div>
      </Toolbar>

      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">Sub-account</th>
              <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Provider</th>
              <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Default number</th>
              <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Browser calling</th>
              <th scope="col" className="w-12 px-5 py-2.5"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              [0, 1, 2].map((i) => (
                <tr key={i} className="h-12 border-b border-line last:border-0">
                  <td colSpan={5} className="px-5"><div className="h-3 w-48 animate-pulse rounded bg-surface-3" /></td>
                </tr>
              ))
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={5}>
                  <EmptyState
                    compact
                    icon={Phone}
                    title={search || statusFilter !== "all" ? "No sub-accounts match" : "No sub-accounts yet"}
                    body={search || statusFilter !== "all" ? "Try a different name or filter." : "Sub-accounts you create will be listed here."}
                  />
                </td>
              </tr>
            ) : (
              filtered.map((acc) => (
                <SubAccountRow key={acc.id} account={acc} status={statusByAccount[acc.id]} onSetUpTwilio={onSetUpTwilio} />
              ))
            )}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/**
 * One sub-account: provider, default caller ID and browser calling, read-only (usage rebilling is set per
 * sub-account in Billing > Rebilling). The menu opens that sub-account's own phone settings or its Twilio
 * credentials form here.
 */
function SubAccountRow({ account, status, onSetUpTwilio }) {
  const navigate = useNavigate();
  const connected = Boolean(status?.connected);
  return (
    <tr className="h-12 border-b border-line transition-colors last:border-0 hover:bg-surface-2">
      <td className="px-5 py-2">
        <p className="text-[13px] font-medium text-ink">{account.name}</p>
        {status?.account_sid_masked && (
          <p className="font-mono text-[11.5px] text-ink-3">{status.account_sid_masked}</p>
        )}
      </td>
      <td className="px-3 py-2">
        {connected ? <StatusPill tone="green">Twilio</StatusPill> : <span className="text-[12.5px] text-ink-4">Not set</span>}
      </td>
      <td className="px-3 py-2">
        {connected && status.default_number
          ? <span className="font-mono text-[12.5px] tabular-nums text-ink-2">{status.default_number}</span>
          : <span className="text-[12.5px] text-ink-4">—</span>}
      </td>
      <td className="px-3 py-2">
        {connected ? <span className="text-[12.5px] text-ink-3">{status.voice_configured ? "On" : "Off"}</span> : <span className="text-[12.5px] text-ink-4">—</span>}
      </td>
      <td className="px-5 py-2 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label={`More actions for ${account.name}`} variant="ghost" size="icon" className="h-7 w-7"><MoreVertical aria-hidden="true" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuItem onSelect={() => navigate(`/account/${account.id}/settings-account?tab=phone`)} className="cursor-pointer gap-2">
              <ExternalLink aria-hidden="true" className="h-4 w-4 text-ink-3" /> Open phone settings
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onSetUpTwilio?.(account)} className="cursor-pointer gap-2">
              <KeyRound aria-hidden="true" className="h-4 w-4 text-ink-3" /> {connected ? "Edit Twilio credentials" : "Set up its own Twilio account"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </td>
    </tr>
  );
}

function NumberSelectorCard({ numbers, selectedNumber, onSelect, manualNumber, onManualChange }) {
  const [useCustom, setUseCustom] = useState(false);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p id="caller-id-label" className="text-[12.5px] font-medium text-ink-2">Default caller ID</p>
        <button type="button" onClick={() => setUseCustom(!useCustom)} className="text-[12px] font-medium text-ink-3 underline-offset-4 transition-colors hover:text-ink hover:underline">
          {useCustom ? "Choose From List" : "Enter a Number"}
        </button>
      </div>

      {useCustom ? (
        <div>
          <Input
            aria-labelledby="caller-id-label"
            type="tel"
            value={manualNumber}
            onChange={(e) => { onManualChange(e.target.value); onSelect(e.target.value); }}
            placeholder="+15551234567"
            className="font-mono text-[12.5px]"
          />
          <p className="mt-1.5 text-[12px] text-ink-3">
            Any active or verified Twilio number, with country code (+1, +44, +91…).
          </p>
        </div>
      ) : numbers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-2 px-4 py-4 text-center text-[12.5px] text-ink-3">
          No numbers yet. Use Fetch Numbers to load them from Twilio, or enter one yourself.
        </p>
      ) : (
        <div role="radiogroup" aria-labelledby="caller-id-label" className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
          {numbers.map((n, idx) => {
            const numStr = typeof n === "string" ? n : n.phone_number || n.phoneNumber || "";
            const friendly = typeof n === "object" ? n.friendly_name || n.friendlyName || "" : "";
            const isSelected = selectedNumber === numStr || (!selectedNumber && idx === 0);

            return (
              <button
                type="button"
                role="radio"
                aria-checked={isSelected}
                key={numStr || idx}
                onClick={() => onSelect(numStr)}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors",
                  isSelected ? "border-line-2 bg-surface-3" : "border-line bg-surface-1 hover:bg-surface-2"
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-mono text-[12.5px] tabular-nums text-ink">{numStr}</span>
                  {friendly && friendly !== numStr && <span className="block truncate text-[11.5px] text-ink-3">{friendly}</span>}
                </span>
                {isSelected && <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-400" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Shared credentials form used by both "Agency Settings" (fixed account:
 * agency_default) and "Account Creation" (per selected sub-account).
 * Previously these were two near-identical ~150-line copies of the same
 * form, each with its own state and its own direct Firestore writes of
 * the raw secrets; this is the one implementation both tabs render now.
 */
function CredentialsForm({ accountId, accountName, heading, description, initialStatus, reload }) {
  const [form, setForm] = useState({ account_sid: "", auth_token: "", twiml_app_sid: "", api_key_sid: "", api_secret: "", default_number: "", whatsapp_number: "" });
  const [status, setStatus] = useState(initialStatus || null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [fetchingNumbers, setFetchingNumbers] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [phoneNumbers, setPhoneNumbers] = useState(initialStatus?.cached_numbers || []);
  const [showAdvancedVoice, setShowAdvancedVoice] = useState(false);
  const [reprovisioning, setReprovisioning] = useState(false);
  const [forceReprovisionVoice, setForceReprovisionVoice] = useState(false);

  useEffect(() => {
    setStatus(initialStatus || null);
    setForm({ account_sid: "", auth_token: "", twiml_app_sid: "", api_key_sid: "", api_secret: "", default_number: initialStatus?.default_number || "", whatsapp_number: "" });
    setPhoneNumbers(initialStatus?.cached_numbers || []);
    setError(""); setSuccess("");
    setForceReprovisionVoice(false);
  }, [accountId, initialStatus]);

  const handleReprovisionVoice = async () => {
    setReprovisioning(true);
    setError(""); setSuccess("");
    try {
      const res = await reprovisionTwilioVoice(accountId);
      setStatus(res);
      setSuccess("WebRTC Voice credentials successfully re-provisioned! Fresh API Key and TwiML App active.");
      toast.success("WebRTC credentials re-provisioned successfully!");
      reload?.();
    } catch (err) {
      const msg = err?.message || "Failed to re-provision Twilio Voice.";
      setError(msg);
      toast.error(msg, { duration: 6000 });
    } finally {
      setReprovisioning(false);
    }
  };

  const fetchNumbers = async () => {
    if (!form.account_sid.trim() || !form.auth_token.trim()) {
      setError("Please enter your Account SID and Auth Token first.");
      toast.error("Please enter your Account SID and Auth Token first.");
      return;
    }
    setFetchingNumbers(true);
    setError(""); setSuccess("");
    try {
      const res = await validateTwilioCredentials({
        accountId,
        account_sid: form.account_sid.trim(),
        auth_token: form.auth_token.trim(),
        api_key_sid: form.api_key_sid.trim(),
        api_secret: form.api_secret.trim(),
      });
      const nums = res.numbers || [];
      setFetchingNumbers(false);
      if (nums.length > 0) {
        setPhoneNumbers(nums);
        if (!form.default_number || !nums.some((n) => n.phone_number === form.default_number)) {
          setForm((f) => ({ ...f, default_number: nums[0].phone_number }));
        }
        setSuccess(`Found ${nums.length} Twilio phone numbers! Click to select your default caller ID.`);
        toast.success(`Found ${nums.length} phone number${nums.length > 1 ? "s" : ""} from Twilio!`, { duration: 4000 });
      } else {
        setError("No phone numbers found on this Twilio account. You can add one manually.");
        toast.warning("No phone numbers found on this Twilio account.", { duration: 4000 });
      }
    } catch (err) {
      setFetchingNumbers(false);
      // Firebase callable errors have details in err.message; fall back to a helpful default
      const msg = err?.message || "";
      const errorMsg = msg && msg.length > 10
        ? msg
        : "Could not validate Twilio credentials. Please verify your Account SID and Auth Token are correct and try again.";
      setError(errorMsg);
      toast.error(errorMsg, { duration: 5000 });
    }
  };

  const save = async (e) => {
    if (e) e.preventDefault();
    if (!status?.connected && (!form.account_sid.trim() || !form.auth_token.trim())) {
      setError("Please fill in Twilio Account SID and Auth Token");
      toast.error("Please fill in Twilio Account SID and Auth Token");
      return;
    }

    // Warn if browser calling fields are partially filled
    const voiceFields = [form.twiml_app_sid.trim(), form.api_key_sid.trim(), form.api_secret.trim()];
    const filledVoice = voiceFields.filter(Boolean).length;
    if (filledVoice > 0 && filledVoice < 3 && !status?.voice_configured) {
      const missing = [];
      if (!form.twiml_app_sid.trim()) missing.push("TwiML App SID (AP...)");
      if (!form.api_key_sid.trim()) missing.push("API Key SID (SK...)");
      if (!form.api_secret.trim()) missing.push("API Secret");
      setError(`Browser calling requires all 3 fields. Missing: ${missing.join(", ")}`);
      toast.error(`Missing for browser calling: ${missing.join(", ")}`, { duration: 5000 });
      return;
    }

    setSaving(true);
    setError(""); setSuccess("");

    try {
      const saved = await saveTwilioCredentials({
        accountId,
        accountName,
        account_sid: form.account_sid.trim(),
        auth_token: form.auth_token.trim(),
        twiml_app_sid: form.twiml_app_sid.trim(),
        api_key_sid: form.api_key_sid.trim(),
        api_secret: form.api_secret.trim(),
        forceReprovisionVoice,
        whatsapp_number: form.whatsapp_number.trim(),
        default_number: form.default_number.trim(),
        phone_numbers: phoneNumbers,
      });

      if (form.default_number.trim()) {
        try {
          await setDefaultTwilioNumber(accountId, form.default_number.trim());
          saved.default_number = form.default_number.trim();
        } catch (numErr) {
          console.warn("Could not set default Twilio number:", numErr);
        }
      }

      setStatus(saved);
      setForm((f) => ({ ...f, account_sid: "", auth_token: "", api_secret: "" })); // clear sensitive fields after save
      setSaving(false);
      if (saved.warning) {
        setError(saved.warning);
        toast.warning(saved.warning, { duration: 8000 });
      } else {
        setSuccess("Twilio credentials saved successfully!");
        toast.success(saved.voice_configured ? "Twilio connected — browser calling is ready to go!" : "Twilio credentials saved successfully!", { duration: 4000 });
      }
      reload?.();
    } catch (err) {
      setSaving(false);
      const msg = err.message || "Failed to save Twilio credentials";
      setError(msg);
      toast.error(msg, { duration: 5000 });
    }
  };

  const remove = async () => {
    if (!(await confirmAction({ title: "Remove the Twilio integration?", description: "All phone features for this account are disconnected.", confirmText: "Remove Integration" }))) {
      return;
    }
    setRemoving(true);
    setError(""); setSuccess("");
    try {
      await deleteTwilioCredentials(accountId);
      setStatus(null);
      setForm({ account_sid: "", auth_token: "", twiml_app_sid: "", api_key_sid: "", api_secret: "", default_number: "", whatsapp_number: "" });
      setPhoneNumbers([]);
      toast.success("Twilio integration removed successfully.", { duration: 4000 });
      reload?.();
    } catch (err) {
      const msg = err.message || "Failed to remove Twilio integration";
      setError(msg);
      toast.error(msg, { duration: 5000 });
    } finally {
      setRemoving(false);
    }
  };

  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const fid = (name) => `${accountId}-${name}`;

  return (
    <Section flush title={heading} description={description}>
      <form onSubmit={save}>
        <div className="space-y-4 border-t border-line px-5 py-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={fid("sid")} className={fieldLabel}>
                Account SID {!status?.connected && <span aria-hidden="true" className="text-ink-4">*</span>}
              </label>
              <Input
                id={fid("sid")}
                autoComplete="off"
                spellCheck={false}
                value={form.account_sid}
                onChange={(e) => setForm((f) => ({ ...f, account_sid: e.target.value }))}
                placeholder={status?.connected ? `Saved (${status.account_sid_masked})` : "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}
                className="font-mono text-[12.5px]"
              />
            </div>
            <div>
              <label htmlFor={fid("token")} className={fieldLabel}>
                Auth token {!status?.connected && <span aria-hidden="true" className="text-ink-4">*</span>}
              </label>
              <Input
                id={fid("token")}
                type="password"
                autoComplete="off"
                value={form.auth_token}
                onChange={(e) => setForm((f) => ({ ...f, auth_token: e.target.value }))}
                placeholder={status?.connected ? "Saved" : "••••••••••••••••••••••••••••••••"}
                className="font-mono text-[12.5px]"
              />
            </div>
          </div>
          {status?.connected && (
            <p className="-mt-2 text-[12px] text-ink-3">Leave both blank to keep the saved credentials.</p>
          )}

          {status?.voice_configured ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3.5 py-3">
              <div className="min-w-[200px] flex-1">
                <p className="flex items-center gap-2 text-[13px] font-medium text-ink">
                  Browser calling <StatusPill tone="green">On</StatusPill>
                </p>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  If calls fail with Twilio error 20101, regenerate the keys.
                </p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={handleReprovisionVoice} disabled={reprovisioning || saving} className="shrink-0">
                {reprovisioning ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
                {reprovisioning ? "Regenerating…" : "Regenerate Keys"}
              </Button>
            </div>
          ) : (
            <p className="text-[12px] text-ink-3">
              Browser calling is set up automatically from your Account SID and Auth Token.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={showAdvancedVoice}
              onClick={() => setShowAdvancedVoice((v) => !v)}
              className="text-[12px] font-medium text-ink-3 underline-offset-4 transition-colors hover:text-ink hover:underline"
            >
              {showAdvancedVoice ? "Hide Advanced Options" : "Use My Own API Key and TwiML App"}
            </button>
            {status?.connected && (
              <label className="flex cursor-pointer select-none items-center gap-1.5 text-[12px] text-ink-3">
                <input
                  type="checkbox"
                  checked={forceReprovisionVoice}
                  onChange={(e) => setForceReprovisionVoice(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-line-2 accent-[#2563eb]"
                />
                Regenerate voice keys when saving
              </label>
            )}
          </div>
          {showAdvancedVoice && (
            <div className="grid grid-cols-1 gap-3 rounded-lg border border-line p-3.5 sm:grid-cols-3">
              <div>
                <label htmlFor={fid("twiml")} className={fieldLabel}>TwiML App SID</label>
                <Input
                  id={fid("twiml")}
                  autoComplete="off"
                  spellCheck={false}
                  value={form.twiml_app_sid}
                  onChange={(e) => setForm((f) => ({ ...f, twiml_app_sid: e.target.value }))}
                  placeholder={status?.voice_configured ? "Saved" : "APxxxxxxxx…"}
                  className="font-mono text-[12.5px]"
                />
                <p className="mt-1 text-[11.5px] text-ink-4">Console → Voice → TwiML Apps</p>
              </div>
              <div>
                <label htmlFor={fid("keysid")} className={fieldLabel}>API Key SID</label>
                <Input
                  id={fid("keysid")}
                  autoComplete="off"
                  spellCheck={false}
                  value={form.api_key_sid}
                  onChange={(e) => setForm((f) => ({ ...f, api_key_sid: e.target.value }))}
                  placeholder={status?.voice_configured ? "Saved" : "SKxxxxxxxx…"}
                  className="font-mono text-[12.5px]"
                />
                <p className="mt-1 text-[11.5px] text-ink-4">Console → Account → API Keys</p>
              </div>
              <div>
                <label htmlFor={fid("secret")} className={fieldLabel}>API secret</label>
                <Input
                  id={fid("secret")}
                  type="password"
                  autoComplete="off"
                  value={form.api_secret}
                  onChange={(e) => setForm((f) => ({ ...f, api_secret: e.target.value }))}
                  placeholder={status?.voice_configured ? "Saved" : "••••••••••••"}
                  className="font-mono text-[12.5px]"
                />
                <p className="mt-1 text-[11.5px] text-ink-4">Shown once when you create the key</p>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-4 border-t border-line px-5 py-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-ink-3">
              {status?.connected && !form.account_sid.trim()
                ? "To load numbers for the saved account, enter its Account SID and Auth Token again."
                : "Load the numbers on this Twilio account to pick a caller ID."}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={fetchNumbers}
              disabled={fetchingNumbers || !form.account_sid.trim() || !form.auth_token.trim()}
            >
              {fetchingNumbers ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Search aria-hidden="true" />}
              {fetchingNumbers ? "Fetching…" : "Fetch Numbers"}
            </Button>
          </div>

          <NumberSelectorCard
            numbers={phoneNumbers}
            selectedNumber={form.default_number}
            onSelect={(num) => setForm((f) => ({ ...f, default_number: num }))}
            manualNumber={form.default_number}
            onManualChange={(num) => setForm((f) => ({ ...f, default_number: num }))}
          />

          <div>
            <label htmlFor={fid("wa")} className={fieldLabel}>
              WhatsApp sender <span className="font-normal text-ink-4">(optional)</span>
            </label>
            <Input
              id={fid("wa")}
              type="tel"
              value={form.whatsapp_number}
              onChange={(e) => setForm((f) => ({ ...f, whatsapp_number: e.target.value }))}
              placeholder={status?.whatsapp_configured ? "Saved" : "+14155238886"}
              className="font-mono text-[12.5px]"
              aria-describedby={fid("wa-hint")}
            />
            <p id={fid("wa-hint")} className="mt-1.5 text-[12px] text-ink-3">
              A WhatsApp-enabled Twilio number: the Sandbox number for testing, or your approved WhatsApp Business sender.
            </p>
          </div>

          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
              <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              {error}
            </p>
          )}
          {success && (
            <p role="status" className="flex items-start gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2.5 text-[12.5px] text-emerald-200">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              {success}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
          <div>
            {status?.connected && (
              <Button type="button" variant="ghost" size="sm" onClick={remove} disabled={removing} className="text-red-300 hover:bg-red-500/10 hover:text-red-200">
                {removing && <Loader2 aria-hidden="true" className="animate-spin" />}
                {removing ? "Removing…" : "Remove Twilio"}
              </Button>
            )}
          </div>
          <Button type="submit" size="sm" disabled={saving}>
            {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
            {saving ? "Saving…" : status?.connected ? "Update Credentials" : "Save Credentials"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function AccountCreationTab({ accounts, statusByAccount, reload, selectedId, onSelect }) {
  // The chosen sub-account (kept by the parent, so a row's "Set up its own Twilio account" lands on it); the first
  // one when nothing is chosen or the chosen one is gone.
  const selected = accounts.find((a) => a.id === selectedId) || accounts[0] || null;
  const setSelected = (acc) => onSelect?.(acc?.id || null);

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
      <Section flush title="Sub-accounts" description="Choose one to set its own Twilio account.">
        {accounts.length === 0 ? (
          <div className="border-t border-line">
            <EmptyState compact icon={Phone} title="No sub-accounts yet" body="Create a sub-account first, then give it its own Twilio credentials." />
          </div>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {accounts.map((acc) => {
              const connected = statusByAccount[acc.id]?.connected;
              const isSel = selected?.id === acc.id;
              return (
                <li key={acc.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(acc)}
                    aria-current={isSel ? "true" : undefined}
                    className={cn(
                      "flex h-12 w-full items-center gap-3 px-5 text-left transition-colors",
                      isSel ? "bg-surface-3" : "hover:bg-surface-2"
                    )}
                  >
                    <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-surface-2 text-[11.5px] font-semibold text-ink-2">
                      {acc.name?.[0]?.toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{acc.name}</span>
                      <span className="block truncate text-[11.5px] text-ink-3">{industryOf(acc) || acc.plan || "Sub-account"}</span>
                    </span>
                    {connected ? <StatusPill tone="green">Connected</StatusPill> : <StatusPill>Not set</StatusPill>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {!selected ? (
        <Section>
          <EmptyState compact icon={Phone} title="No sub-account selected" body="Choose a sub-account on the left to set its Twilio credentials." />
        </Section>
      ) : (
        <CredentialsForm
          key={selected.id}
          accountId={selected.id}
          accountName={selected.name}
          heading={`Twilio for ${selected.name}`}
          description="Leave blank to use the agency's Twilio account."
          initialStatus={statusByAccount[selected.id] || null}
          reload={reload}
        />
      )}
    </div>
  );
}
