import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { Search, RefreshCw, Filter, MoreVertical, CheckCircle2, XCircle, Loader2, Plus, Phone, AlertCircle } from "lucide-react";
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
        // Query might require index or fail under rules; ignore safely
      }
    }

    // 4. Auto-heal: If subaccount is missing agency_id, but user has an agency_id, link it!
    if (targetAgencyId) {
      for (const [id, acc] of resultsMap.entries()) {
        if (!acc.agency_id) {
          acc.agency_id = targetAgencyId;
          updateDoc(doc(db, "SubAccount", id), { agency_id: targetAgencyId }).catch(() => {});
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

  return (
    <div>
      <h1 className="text-2xl font-bold text-foreground mb-1">Phone Integration</h1>
      <p className="text-sm text-muted-foreground">Configure Twilio credentials, manage phone numbers, and control telephony settings for your agency and sub-accounts.</p>

      <div className="flex gap-0 border-b border-border mb-6 mt-4">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              "px-4 pb-3 text-sm font-medium border-b-2 transition-colors -mb-px",
              tab === t ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="flex items-center gap-2 p-3 bg-red-50 border border-red-100 rounded-xl mb-4">
          <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
          <p className="text-xs text-red-700 flex-1">{loadError}</p>
          <Button variant="outline" size="sm" onClick={reload} className="rounded-lg text-xs gap-1.5 flex-shrink-0">
            <RefreshCw className="w-3 h-3" /> Retry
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
        />
      )}
      {tab === "Account Creation" && (
        <AccountCreationTab accounts={accounts} statusByAccount={statusByAccount} reload={reload} />
      )}
    </div>
  );
}

function AgencySettingsTab({ statusByAccount, loading, reload }) {
  const agencyStatus = statusByAccount[AGENCY_ACCOUNT_ID] || null;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div>
      {agencyStatus?.connected && (
        <div className="flex items-center gap-3 p-4 bg-green-50 border border-green-100 rounded-2xl mb-6">
          <CheckCircle2 className="w-5 h-5 text-green-500 flex-shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-semibold text-foreground">Twilio Connected</p>
            <p className="text-xs text-muted-foreground font-mono">{agencyStatus.account_sid_masked}</p>
          </div>
          {agencyStatus.default_number && (
            <div className="text-right">
              <p className="text-[10px] text-muted-foreground uppercase tracking-wide font-semibold">Default Number</p>
              <p className="text-xs font-mono font-semibold text-foreground">{agencyStatus.default_number}</p>
            </div>
          )}
          {agencyStatus.voice_configured && (
            <span className="text-[10px] bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-1 rounded-full font-medium">
              WebRTC Enabled
            </span>
          )}
        </div>
      )}

      <CredentialsForm
        key={AGENCY_ACCOUNT_ID}
        accountId={AGENCY_ACCOUNT_ID}
        accountName="Agency Default"
        heading="Agency Default Twilio Settings"
        description="Configure default Twilio credentials for your agency. All sub-accounts will automatically inherit these numbers for calls and SMS."
        initialStatus={agencyStatus}
        reload={reload}
      />
    </div>
  );
}

function SubAccountSettingsTab({ accounts, statusByAccount, loading, reload }) {
  const [search, setSearch] = useState("");

  const filtered = accounts.filter((a) => !search || a.name?.toLowerCase().includes(search.toLowerCase()));

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="text-base font-semibold text-foreground">Phone Setting For Sub-Accounts</h2>
            <span className="text-xs bg-primary/10 text-primary px-2.5 py-1 rounded-full font-medium">
              {accounts.length} Sub-accounts
            </span>
          </div>
          <p className="text-sm text-muted-foreground mt-0.5">Manage sub-account phone settings and keep track of their features.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="rounded-xl gap-1.5 text-xs">Export</Button>
          <Button size="sm" className="rounded-xl gap-1.5 text-xs">Move Numbers</Button>
        </div>
      </div>

      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2 bg-muted rounded-lg px-3 py-1.5 w-60">
            <Search className="w-3.5 h-3.5 text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search sub-accounts by n..." className="bg-transparent text-xs outline-none flex-1" />
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="gap-1.5 text-xs rounded-lg h-8"><Filter className="w-3 h-3" />Filter</Button>
            <Button variant="outline" size="icon" className="rounded-lg h-8 w-8" onClick={reload}><RefreshCw className="w-3.5 h-3.5" /></Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground">Sub-Account Name</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground">Number Intelligence</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground">Rebilling</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground">Managed By</th>
                <th className="px-4 py-3 w-10"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={5} className="text-center py-12 text-muted-foreground text-sm">Loading...</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={5} className="text-center py-12 text-muted-foreground text-sm">No sub-accounts found</td></tr>
              ) : (
                filtered.map((acc) => (
                  <SubAccountRow key={acc.id} account={acc} status={statusByAccount[acc.id]} />
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function SubAccountRow({ account, status }) {
  // number_intelligence/rebilling toggles aren't wired to a Cloud Function
  // yet - they were cosmetic in the original code too (nothing ever read
  // them back on load besides this same field). Left as local UI state
  // rather than silently writing to a collection with no rules protecting it.
  const [numIntelligence, setNumIntelligence] = useState(status?.number_intelligence || false);
  const [rebilling, setRebilling] = useState(status?.rebilling || false);

  return (
    <tr className="border-b border-border/50 hover:bg-muted/20 transition-colors">
      <td className="px-4 py-4">
        <p className="text-sm font-medium text-foreground">{account.name}</p>
        {status?.account_sid_masked && (
          <p className="text-xs text-muted-foreground font-mono mt-0.5">{status.account_sid_masked}</p>
        )}
      </td>
      <td className="px-4 py-4">
        <div className="flex items-center gap-2">
          <Switch checked={numIntelligence} onCheckedChange={setNumIntelligence} disabled={!status?.connected} />
          <span className="text-xs text-muted-foreground">{numIntelligence ? "Enabled" : "Disabled"}</span>
        </div>
      </td>
      <td className="px-4 py-4">
        <div className="flex items-center gap-2">
          <Switch checked={rebilling} onCheckedChange={setRebilling} disabled={!status?.connected} />
          <span className="text-xs text-muted-foreground">{rebilling ? "Enabled" : "Disabled"}</span>
        </div>
      </td>
      <td className="px-4 py-4">
        {status?.connected ? (
          <span className="text-xs bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-1 rounded font-medium">Twilio</span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-4 py-4 text-right">
        <Button variant="ghost" size="icon" className="w-7 h-7 rounded-lg"><MoreVertical className="w-3.5 h-3.5" /></Button>
      </td>
    </tr>
  );
}

function NumberSelectorCard({ numbers, selectedNumber, onSelect, manualNumber, onManualChange }) {
  const [useCustom, setUseCustom] = useState(false);

  return (
    <div className="space-y-3 pt-1">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-semibold text-foreground uppercase tracking-wide flex items-center gap-2">
          <Phone className="w-3.5 h-3.5 text-primary" /> Select Active Caller ID / Primary Number
        </Label>
        <button type="button" onClick={() => setUseCustom(!useCustom)} className="text-xs text-primary hover:underline font-medium">
          {useCustom ? "Select from list" : "+ Enter custom number"}
        </button>
      </div>

      {useCustom ? (
        <div>
          <Input
            value={manualNumber}
            onChange={(e) => { onManualChange(e.target.value); onSelect(e.target.value); }}
            placeholder="+15551234567"
            className="rounded-xl font-mono text-xs"
          />
          <p className="text-[11px] text-muted-foreground mt-1">
            Enter any active or verified Twilio number with country code (+1..., +44..., +91...).
          </p>
        </div>
      ) : numbers.length === 0 ? (
        <div className="p-4 rounded-xl border border-dashed border-border bg-muted/20 text-center">
          <p className="text-xs text-muted-foreground">
            No phone numbers loaded yet. Click <strong>"Fetch Numbers"</strong> above to retrieve all numbers from your Twilio account, or enter one manually.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">Click on any number below to set it as your primary outgoing & incoming number:</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto p-1">
            {numbers.map((n, idx) => {
              const numStr = typeof n === "string" ? n : n.phone_number || n.phoneNumber || "";
              const friendly = typeof n === "object" ? n.friendly_name || n.friendlyName || "" : "";
              const isSelected = selectedNumber === numStr || (!selectedNumber && idx === 0);

              return (
                <button
                  type="button"
                  key={numStr || idx}
                  onClick={() => onSelect(numStr)}
                  className={cn(
                    "flex items-center justify-between p-3 rounded-xl border text-left transition-all",
                    isSelected ? "border-primary bg-primary/10 ring-2 ring-primary/20 shadow-sm" : "border-border bg-background hover:bg-muted/40 hover:border-border/80"
                  )}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-1.5">
                      <Phone className={cn("w-3.5 h-3.5 flex-shrink-0", isSelected ? "text-primary font-bold" : "text-muted-foreground")} />
                      <span className={cn("text-xs font-mono font-semibold truncate", isSelected ? "text-primary" : "text-foreground")}>{numStr}</span>
                    </div>
                    {friendly && friendly !== numStr && <p className="text-[10px] text-muted-foreground truncate mt-0.5 ml-5">{friendly}</p>}
                  </div>
                  {isSelected ? (
                    <span className="flex-shrink-0 text-[10px] bg-primary text-white font-semibold px-2 py-0.5 rounded-full flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> Selected
                    </span>
                  ) : (
                    <span className="flex-shrink-0 text-[10px] text-muted-foreground border border-border px-2 py-0.5 rounded-full">Select</span>
                  )}
                </button>
              );
            })}
          </div>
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
    if (!window.confirm("Are you sure you want to remove the Twilio integration? This will disconnect all phone features for this account.")) {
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

  return (
    <div className="max-w-2xl">
      {heading && (
        <div className="mb-6">
          <h2 className="text-lg font-bold text-foreground">{heading}</h2>
          {description && <p className="text-sm text-muted-foreground mt-0.5">{description}</p>}
        </div>
      )}

      <form onSubmit={save} className="bg-card border border-border rounded-2xl p-6 space-y-4">
        <div>
          <Label className="text-xs font-medium">
            Twilio Account SID {!status?.connected && <span className="text-red-500">*</span>}
          </Label>
          <Input
            value={form.account_sid}
            onChange={(e) => setForm((f) => ({ ...f, account_sid: e.target.value }))}
            placeholder={status?.connected ? `Saved (${status.account_sid_masked}) — leave blank to keep` : "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}
            className="mt-1 rounded-xl font-mono text-xs"
          />
        </div>
        <div>
          <Label className="text-xs font-medium">
            Auth Token {!status?.connected && <span className="text-red-500">*</span>}
          </Label>
          <Input
            type="password"
            value={form.auth_token}
            onChange={(e) => setForm((f) => ({ ...f, auth_token: e.target.value }))}
            placeholder={status?.connected ? "•••••••••••••••••••• (saved — leave blank to keep)" : "••••••••••••••••••••••••••••••••"}
            className="mt-1 rounded-xl font-mono text-xs"
          />
        </div>

        <div className="space-y-3 pt-1">
          {status?.voice_configured ? (
            <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 bg-muted/40 border border-border rounded-xl">
              <div className="flex-1 min-w-[200px]">
                <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />
                  Browser WebRTC Calling Active
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  TwiML App & API Key configured. If you see Twilio Error 20101, click regenerate to refresh your Twilio keys.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleReprovisionVoice}
                disabled={reprovisioning || saving}
                className="rounded-lg text-xs gap-1.5 h-8 font-medium shrink-0"
              >
                {reprovisioning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                {reprovisioning ? "Regenerating..." : "Regenerate WebRTC Keys"}
              </Button>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Browser calling will be set up automatically from your Account SID and Auth Token — no extra fields needed.
            </p>
          )}

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowAdvancedVoice((v) => !v)}
              className="text-[11px] font-medium text-primary hover:underline"
            >
              {showAdvancedVoice ? "Hide advanced options" : "Advanced: use my own API Key / TwiML App instead"}
            </button>
            {status?.connected && (
              <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-muted-foreground select-none">
                <input
                  type="checkbox"
                  checked={forceReprovisionVoice}
                  onChange={(e) => setForceReprovisionVoice(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary w-3.5 h-3.5"
                />
                Force re-provision voice keys on save
              </label>
            )}
          </div>
          {showAdvancedVoice && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs font-medium">TwiML App SID <span className="text-muted-foreground font-normal">(optional override)</span></Label>
                <Input
                  value={form.twiml_app_sid}
                  onChange={(e) => setForm((f) => ({ ...f, twiml_app_sid: e.target.value }))}
                  placeholder={status?.voice_configured ? "Saved — leave blank to keep" : "APxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}
                  className="mt-1 rounded-xl font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground mt-0.5">Console → Voice → TwiML Apps</p>
              </div>
              <div>
                <Label className="text-xs font-medium">API Key SID <span className="text-muted-foreground font-normal">(optional override)</span></Label>
                <Input
                  value={form.api_key_sid}
                  onChange={(e) => setForm((f) => ({ ...f, api_key_sid: e.target.value }))}
                  placeholder={status?.voice_configured ? "Saved — leave blank to keep" : "SKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}
                  className="mt-1 rounded-xl font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground mt-0.5">Console → Account → API Keys</p>
              </div>
              <div>
                <Label className="text-xs font-medium">API Secret <span className="text-muted-foreground font-normal">(optional override)</span></Label>
                <Input
                  type="password"
                  value={form.api_secret}
                  onChange={(e) => setForm((f) => ({ ...f, api_secret: e.target.value }))}
                  placeholder={status?.voice_configured ? "•••••••••••••••••••• (saved)" : "••••••••••••••••••••••••••••••••"}
                  className="mt-1 rounded-xl font-mono text-xs"
                />
                <p className="text-[10px] text-muted-foreground mt-0.5">Shown once when creating API Key</p>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchNumbers}
            disabled={fetchingNumbers || !form.account_sid.trim() || !form.auth_token.trim()}
            className="rounded-xl text-xs gap-1.5"
          >
            {fetchingNumbers ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            {fetchingNumbers ? "Fetching numbers..." : "Fetch Numbers from Twilio"}
          </Button>
        </div>
        {status?.connected && !form.account_sid.trim() && (
          <p className="text-[11px] text-muted-foreground -mt-2">
            To fetch numbers for the already-saved account, re-enter its Account SID and Auth Token above first.
          </p>
        )}

        <NumberSelectorCard
          numbers={phoneNumbers}
          selectedNumber={form.default_number}
          onSelect={(num) => setForm((f) => ({ ...f, default_number: num }))}
          manualNumber={form.default_number}
          onManualChange={(num) => setForm((f) => ({ ...f, default_number: num }))}
        />

        <div className="pt-1">
          <Label className="text-xs font-medium">
            WhatsApp Sender Number <span className="text-muted-foreground font-normal">(optional)</span>
          </Label>
          <Input
            value={form.whatsapp_number}
            onChange={(e) => setForm((f) => ({ ...f, whatsapp_number: e.target.value }))}
            placeholder={status?.whatsapp_configured ? "Saved — leave blank to keep" : "+14155238886"}
            className="mt-1 rounded-xl font-mono text-xs"
          />
          <p className="text-[10px] text-muted-foreground mt-0.5">
            A Twilio number enabled for WhatsApp — the Sandbox number for testing, or your approved WhatsApp Business sender for production. Required to send/receive WhatsApp messages.
          </p>
        </div>

        {error && (
          <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-100 rounded-xl">
            <XCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <p className="text-xs text-amber-800">{error}</p>
          </div>
        )}
        {success && (
          <div className="flex items-center gap-2 p-3 bg-green-50 border border-green-100 rounded-xl">
            <CheckCircle2 className="w-4 h-4 text-green-500 flex-shrink-0" />
            <p className="text-xs text-green-700">{success}</p>
          </div>
        )}

        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={saving} className="rounded-xl flex-1 gap-1.5 bg-blue-600 hover:bg-blue-700 text-white">
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            {saving ? "Saving..." : status?.connected ? "Update Credentials" : "Save Credentials"}
          </Button>
        </div>

        {status?.connected && (
          <Button type="button" variant="outline" onClick={remove} disabled={removing} className="w-full rounded-xl text-destructive hover:text-destructive border-destructive/30 hover:bg-destructive/5 text-xs gap-1.5">
            {removing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            {removing ? "Removing..." : "Remove Twilio Integration"}
          </Button>
        )}
      </form>
    </div>
  );
}

function AccountCreationTab({ accounts, statusByAccount, reload }) {
  const [selected, setSelected] = useState(accounts[0] || null);

  useEffect(() => {
    if (selected && accounts.length > 0) {
      const found = accounts.find((a) => a.id === selected.id);
      if (found) setSelected(found);
      else setSelected(accounts[0] || null);
    } else if (!selected && accounts.length > 0) {
      setSelected(accounts[0]);
    }
  }, [accounts]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div>
        <h2 className="text-base font-semibold mb-3">Select Sub-Account</h2>
        <div className="bg-card border border-border rounded-2xl overflow-hidden divide-y divide-border">
          {accounts.length === 0 ? (
            <p className="text-center py-8 text-sm text-muted-foreground">No sub-accounts found</p>
          ) : (
            accounts.map((acc) => {
              const connected = statusByAccount[acc.id]?.connected;
              return (
                <button
                  key={acc.id}
                  onClick={() => setSelected(acc)}
                  className={cn(
                    "w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 transition-colors",
                    selected?.id === acc.id && "bg-primary/5 border-l-2 border-primary"
                  )}
                >
                  <div className="w-8 h-8 bg-primary/10 rounded-lg flex items-center justify-center text-primary font-bold text-xs flex-shrink-0">
                    {acc.name?.[0]?.toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{acc.name}</p>
                    <p className="text-xs text-muted-foreground">{acc.business_type || acc.plan || "Sub Account"}</p>
                  </div>
                  {connected ? (
                    <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">Connected</span>
                  ) : (
                    <span className="text-xs bg-muted text-muted-foreground px-2 py-0.5 rounded-full">Not set</span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      <div>
        <h2 className="text-base font-semibold mb-3">{selected ? `Twilio Credentials — ${selected.name}` : "Twilio Credentials"}</h2>
        {!selected ? (
          <div className="bg-card border border-border rounded-2xl p-8 text-center text-muted-foreground">
            <p className="text-sm">Select a sub-account to configure its Twilio credentials.</p>
          </div>
        ) : (
          <CredentialsForm
            key={selected.id}
            accountId={selected.id}
            accountName={selected.name}
            heading={`Configure Twilio — ${selected.name}`}
            description="Enter Twilio credentials for this sub-account. Leave fields blank to inherit from the agency default."
            initialStatus={statusByAccount[selected.id] || null}
            reload={reload}
          />
        )}
      </div>
    </div>
  );
}
