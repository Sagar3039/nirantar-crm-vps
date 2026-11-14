import { useParams } from "react-router-dom";
import SubAccountBilling from "@/components/billing/SubAccountBilling";
import { useEffect, useState } from "react";
import SubAccountPhoneSystem from "@/components/settings/SubAccountPhoneSystem";
import CustomFieldsManager from "@/components/settings/CustomFieldsManager";
import CustomValuesManager from "@/components/settings/CustomValuesManager";
import VersionHistory from "@/components/settings/VersionHistory";
import IntegrationsView from "@/components/settings/IntegrationsView";
import BasicDetailsTab from "@/components/settings/BasicDetailsTab";
import SubAccountStaffManager from "@/components/settings/SubAccountStaffManager";
import EmailServicesSettings from "@/components/settings/EmailServicesSettings";
import EmailSynchronizationSection from "@/components/settings/EmailSynchronizationSection";
import TagsManager from "@/components/settings/TagsManager";
import ImportDataSection from "@/components/settings/ImportDataSection";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import { captureSnapshot } from "@/utils/versionHistory";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { GitBranch,
  MessageCircle, Lock, Activity, Palette,
  Boxes, Target, Globe, Headphones,
  Eye, EyeOff, ShieldCheck, AlertCircle, Shield, History
} from "lucide-react";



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

function Placeholder({ title, desc, icon: Icon }) {
  return (
    <>
      <PageHeader title={title} description={desc} />
      <Section>
        <EmptyState
          icon={Icon}
          title={`${title} is not available yet`}
          body="Options for this area will appear here once it is enabled for your sub-account."
        />
      </Section>
    </>
  );
}

/** Label + description on the left, control on the right. Stacks on small screens. */
function SettingRow({ title, desc, htmlFor, children }) {
  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 border-b border-line last:border-0">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="text-[13.5px] font-medium text-ink">{title}</label>
        {desc && <p className="mt-0.5 text-[12.5px] text-ink-3">{desc}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function BusinessProfile({ accountId }) {
  return <BasicDetailsTab accountId={accountId} />;
}

function MyStaff({ accountId }) {
  return <SubAccountStaffManager accountId={accountId} />;
}

function TagsSection({ accountId }) {
  return <TagsManager accountId={accountId} />;
}

function AuditLogs({ accountId }) {
  const [logs, setLogs] = useState([]);

  useEffect(() => {
    _getDocs("Activity", { sub_account_id: accountId }).then(res => {
      if (res) {
        setLogs(res.sort((a, b) => new Date(b.created_date) - new Date(a.created_date)).slice(0, 50));
      }
    });
  }, [accountId]);

  return (
    <>
      <PageHeader title="Audit Logs" description="The last 50 events recorded in this sub-account." />
      <Section flush>
        {logs.length === 0 ? (
          <EmptyState icon={History} title="No activity yet" body="Changes to contacts, deals and settings will be listed here as they happen." />
        ) : (
          <ul className="max-h-[640px] overflow-y-auto divide-y divide-line">
            {logs.map(log => (
              <li key={log.id} className="flex items-start justify-between gap-4 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-medium text-ink truncate">{log.title || "Activity"}</p>
                  <p className="mt-0.5 text-[12px] text-ink-3 truncate">{log.type} · {log.contact_name || log.owner_email}</p>
                  {log.description && <p className="mt-1 text-[12.5px] text-ink-2">{log.description}</p>}
                </div>
                <time className="shrink-0 text-[12px] text-ink-3 tabular-nums">{new Date(log.created_date).toLocaleString()}</time>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function LabsSection({ accountId }) {
  const [labsFeatures, setLabsFeatures] = useState({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    _getDoc("SubAccount", accountId).then(res => {
      if (res) setLabsFeatures(res.labs_features || {});
      setLoading(false);
    });
  }, [accountId]);

  const toggle = async (key) => {
    const next = { ...labsFeatures, [key]: !labsFeatures[key] };
    setLabsFeatures(next);
    await captureSnapshot({ subAccountId: accountId, scope: "settings", payload: { labs_features: labsFeatures }, summary: "Labs features (before toggle)" });
    await _updateDoc("SubAccount", accountId, { labs_features: next });
  };

  const features = [
    { id: "new_conversation_ui", name: "New Conversation UI", desc: "Try the new conversation interface" },
    { id: "ai_writing_assistant", name: "AI Writing Assistant", desc: "AI-powered writing suggestions" },
    { id: "advanced_analytics", name: "Advanced Analytics", desc: "Beta analytics dashboard" },
  ];

  if (loading) return <p className="text-[13px] text-ink-3">Loading…</p>;

  return (
    <>
      <PageHeader title="Labs" description="Try features before they are released. Changes apply to everyone in this sub-account." />
      <Section title="Experimental Features" description="Turn a feature on or off. You can switch it back at any time.">
        {features.map(f => (
          <SettingRow key={f.id} title={f.name} desc={f.desc} htmlFor={`lab-${f.id}`}>
            <Switch id={`lab-${f.id}`} checked={!!labsFeatures[f.id]} onCheckedChange={() => toggle(f.id)} />
          </SettingRow>
        ))}
      </Section>
    </>
  );
}

function AccessDeniedSection({ message }) {
  return (
    <Section>
      <EmptyState
        icon={Shield}
        title="You do not have access to this page"
        body={`${message} Ask an administrator of this sub-account to change your role.`}
      />
    </Section>
  );
}

function ProfilePasswordSection({ user, accountId }) {
  const { clearMustChangePassword, refreshUserProfile } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [account, setAccount] = useState(null);

  useEffect(() => {
    if (accountId) {
      _getDoc("SubAccount", accountId).then(setAccount).catch(() => {});
    }
  }, [accountId]);

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!currentPassword) {
      toast.error("Please enter your current password");
      return;
    }
    if (!newPassword) {
      toast.error("Please enter your new password");
      return;
    }
    if (newPassword.length < 6) {
      toast.error("New password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }

    setLoading(true);
    try {
      if (auth.currentUser && auth.currentUser.email) {
        const credential = EmailAuthProvider.credential(auth.currentUser.email, currentPassword);
        await reauthenticateWithCredential(auth.currentUser, credential);
        await updatePassword(auth.currentUser, newPassword);
        if (typeof clearMustChangePassword === "function") {
          await clearMustChangePassword();
        }
        if (typeof refreshUserProfile === "function") {
          await refreshUserProfile();
        }
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        toast.success("Password updated successfully!");
      } else {
        throw new Error("No active user session found");
      }
    } catch (err) {
      console.error("Password update error:", err);
      if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
        toast.error("Current password is incorrect");
      } else {
        toast.error(err.message || "Failed to update password");
      }
    } finally {
      setLoading(false);
    }
  };

  const isOwner =
    account &&
    (account.owner_uid === user?.uid ||
      (account.owner_email && user?.email && account.owner_email.toLowerCase() === user.email.toLowerCase()) ||
      (account.email && user?.email && account.email.toLowerCase() === user.email.toLowerCase()));

  const isSubAdmin =
    Boolean(isOwner) ||
    user?.subaccount_access?.[accountId]?.role === "sub_account_admin" ||
    user?.subaccount_access?.[accountId]?.role === "sub_account_owner" ||
    user?.role === "sub_account_admin" ||
    user?.role === "sub_account_owner";

  const isAgencyOwner = user?.role === "agency_owner" || user?.isAgencyOwner;

  const roleLabel =
    user?.role === "platform_admin" ? "Platform Admin" :
    isAgencyOwner ? (isSubAdmin ? "Account Admin" : "Staff Member") :
    isSubAdmin ? "Account Admin" :
    user?.role === "viewer" ? "Viewer" : "Staff Member";

  return (
    <>
      <PageHeader title="Profile & Password" description="Your details in this sub-account and the password you sign in with." />

      {user?.must_change_password && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <p className="text-[13px] font-medium text-amber-300">Set a personal password</p>
            <p className="mt-0.5 text-[12.5px] text-ink-2">Your account was created with a temporary password. Choose a new one below.</p>
          </div>
        </div>
      )}

      <Section title="Profile" description="Contact an administrator to change your email or role.">
        <div className="flex items-center gap-3 pb-4 border-b border-line">
          <div aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-full border border-line-2 bg-surface-3 text-[14px] font-semibold text-ink-2">
            {user?.name?.[0] || user?.email?.[0]?.toUpperCase() || "U"}
          </div>
          <div className="min-w-0">
            <p className="text-[14px] font-semibold text-ink truncate">{user?.name || "Your Profile"}</p>
            <p className="text-[12.5px] text-ink-3 truncate">{user?.email}</p>
          </div>
        </div>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 pt-4 sm:grid-cols-2">
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Role</dt>
            <dd className="mt-1"><StatusPill tone="blue" dot={false}><ShieldCheck aria-hidden="true" className="w-3 h-3" />{roleLabel}</StatusPill></dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Status</dt>
            <dd className="mt-1"><StatusPill tone="green">Active</StatusPill></dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Email</dt>
            <dd className="mt-1 font-mono text-[12.5px] text-ink-2 break-all">{user?.email || "—"}</dd>
          </div>
          {user?.phone_number && (
            <div>
              <dt className="text-[12px] font-medium text-ink-3">Phone</dt>
              <dd className="mt-1 font-mono text-[12.5px] text-ink-2">{user?.phone_number}</dd>
            </div>
          )}
        </dl>
      </Section>

      <section className="panel">
        <div className="px-5 pt-4 pb-3">
          <h2 className="text-[14px] font-semibold text-ink">Change Password</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3">Use at least 6 characters. You stay signed in on this device.</p>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 gap-4 px-5 pb-5 sm:grid-cols-2">
            <div className="sm:col-span-2 sm:max-w-[calc(50%-8px)]">
              <div className="space-y-1.5">
                <label htmlFor="current-password" className="block text-[12.5px] font-medium text-ink-2">Current Password</label>
                <div className="relative">
                  <Input id="current-password" name="current-password" autoComplete="current-password"
                    type={showCurrent ? "text" : "password"}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter your current password"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent(!showCurrent)}
                    aria-label={showCurrent ? "Hide password" : "Show password"}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
                  >
                    {showCurrent ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
              <div className="space-y-1.5">
                <label htmlFor="new-password" className="block text-[12.5px] font-medium text-ink-2">New Password</label>
                <div className="relative">
                  <Input id="new-password" name="new-password" autoComplete="new-password"
                    type={showNew ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew(!showNew)}
                    aria-label={showNew ? "Hide password" : "Show password"}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
                  >
                    {showNew ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="confirm-password" className="block text-[12.5px] font-medium text-ink-2">Confirm New Password</label>
                <div className="relative">
                  <Input id="confirm-password" name="confirm-password" autoComplete="new-password"
                    type={showConfirm ? "text" : "password"}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat the new password"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm(!showConfirm)}
                    aria-label={showConfirm ? "Hide password" : "Show password"}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
                  >
                    {showConfirm ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                  </button>
                </div>
              </div>
          </div>
          <div className="flex justify-end border-t border-line px-5 py-3">
            <Button type="submit" size="sm" disabled={loading}>
              {loading ? "Updating…" : "Update Password"}
            </Button>
          </div>
        </form>
      </section>

      <EmailSynchronizationSection currentUserEmail={user?.email} />
    </>
  );
}

const WIDE_TABS = new Set(["business-profile", "billing", "my-staff", "calendars", "custom-fields", "custom-values", "tags", "integrations", "import-data", "version-history", "phone"]);

export default function AccountSettings() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const searchParams = new URLSearchParams(window.location.search);
  const tab = searchParams.get('tab') || 'business-profile';

  const isPlatformAdmin = user?.isPlatformAdmin === true;
  const isAgencyOwner = user?.isAgencyOwner === true || user?.role === "agency_owner";
  const isSubAccountAdmin = user?.isSubAccountAdmin === true || user?.role === "sub_account_admin" || user?.role === "sub_account_owner" || user?.isSubAccountOwner === true;
  const isViewer = user?.isViewer === true || user?.role === "viewer";
  const [account, setAccount] = useState(null);

  useEffect(() => {
    if (accountId) {
      _getDoc("SubAccount", accountId).then(setAccount).catch(() => {});
    }
  }, [accountId]);

  const isOwner =
    account &&
    (account.owner_uid === user?.uid ||
      (account.owner_email && user?.email && account.owner_email.toLowerCase() === user.email.toLowerCase()) ||
      (account.email && user?.email && account.email.toLowerCase() === user.email.toLowerCase()));

  const effectiveIsSubAccountAdmin =
    Boolean(isOwner) ||
    user?.subaccount_access?.[accountId]?.role === "sub_account_admin" ||
    user?.subaccount_access?.[accountId]?.role === "sub_account_owner" ||
    (!isAgencyOwner && isSubAccountAdmin);

  // In a sub-account, sub-account admin has the most power; agency owner is a normal user
  const canManageStaff = isPlatformAdmin || effectiveIsSubAccountAdmin;
  const canManageBilling = isPlatformAdmin || isAgencyOwner;
  const canManageAdvancedSettings = isPlatformAdmin || effectiveIsSubAccountAdmin;

  return (
    <Page width={WIDE_TABS.has(tab) ? "wide" : "narrow"}>
      {tab === "business-profile" && <BusinessProfile accountId={accountId} />}
      {tab === "my-profile" && <ProfilePasswordSection user={user} accountId={accountId} />}
      {tab === "billing" && (
        canManageBilling ? (
          <SubAccountBilling accountId={accountId} canManage={canManageBilling} />
        ) : (
          <AccessDeniedSection message="Billing settings are restricted to Agency Owners." />
        )
      )}
      {tab === "my-staff" && (
        canManageStaff ? (
          <MyStaff accountId={accountId} />
        ) : (
          <AccessDeniedSection message="Staff management is restricted to Sub-Account Administrators." />
        )
      )}
      {tab === "opportunities-pipelines" && <Placeholder title="Opportunities & Pipelines" desc="Manage pipelines in the CRM page instead." icon={GitBranch} />}
      {tab === "calendars" && <CalendarSettingsTab accountId={accountId} />}
      {tab === "email-services" && <EmailServicesSettings subAccountId={accountId} />}
      {tab === "email-sync" && (
        <>
          <PageHeader title="Email Synchronization" description="Connect a mailbox so emails you send from Nirantar come from your own address." />
          <EmailSynchronizationSection currentUserEmail={user?.email} />
        </>
      )}
      {tab === "phone" && (
        <>
          <PageHeader title="Phone System" description="Manage the Twilio phone numbers this sub-account calls and texts from." />
          <SubAccountPhoneSystem />
        </>
      )}
      {tab === "whatsapp" && <Placeholder title="WhatsApp" desc="Connect WhatsApp Business" icon={MessageCircle} />}
      {tab === "custom-fields" && <CustomFieldsManager />}
      {tab === "custom-values" && (
        <CustomValuesManager />
      )}
      {tab === "import-data" && (
        canManageAdvancedSettings ? (
          <ImportDataSection accountId={accountId} />
        ) : (
          <AccessDeniedSection message="Data import is restricted to authorized staff." />
        )
      )}
      {tab === "objects" && (
        canManageAdvancedSettings ? (
          <Placeholder title="Objects" desc="Manage custom objects and their relationships" icon={Boxes} />
        ) : (
          <AccessDeniedSection message="Custom objects management is restricted to administrative staff." />
        )
      )}
      {tab === "manage-scoring" && (
        canManageAdvancedSettings ? (
          <Placeholder title="Manage Scoring" desc="Configure lead and contact scoring rules" icon={Target} />
        ) : (
          <AccessDeniedSection message="Lead scoring management is restricted to administrative staff." />
        )
      )}
      {tab === "domains" && <Placeholder title="Domains & URL Redirects" desc="Manage custom domains and redirect rules" icon={Globe} />}
      {tab === "conversation-providers" && <Placeholder title="Conversation Providers" desc="Connect SMS, email, and messaging providers" icon={Headphones} />}
      {tab === "integrations" && (
        canManageAdvancedSettings ? (
          <IntegrationsView />
        ) : (
          <AccessDeniedSection message="Integrations configuration is restricted to edit-enabled staff." />
        )
      )}
      {tab === "private-integrations" && (
        canManageAdvancedSettings ? (
          <Placeholder title="Private Integrations" desc="Manage private OAuth apps" icon={Lock} />
        ) : (
          <AccessDeniedSection message="Private integrations are restricted to administrative staff." />
        )
      )}
      {tab === "tags" && <TagsSection accountId={accountId} />}
      {tab === "external-tracking" && <Placeholder title="External Tracking" desc="Set up tracking scripts" icon={Activity} />}
      {tab === "labs" && (
        canManageAdvancedSettings ? (
          <LabsSection accountId={accountId} />
        ) : (
          <AccessDeniedSection message="Experimental features configuration is restricted." />
        )
      )}
      {tab === "audit-logs" && <AuditLogs accountId={accountId} />}
      {tab === "version-history" && <VersionHistory />}
      {tab === "brand-boards" && <Placeholder title="Brand Boards" desc="Manage brand colors and fonts" icon={Palette} />}
    </Page>
  );
}