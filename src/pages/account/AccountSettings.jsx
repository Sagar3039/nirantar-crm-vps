import { useParams, useSearchParams } from "react-router-dom";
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
import BrandBoardsView from "@/components/marketing/BrandBoardsView";
import SubAccountAuditLog from "@/components/settings/subaccount/SubAccountAuditLog";
import WhatsAppSettings from "@/components/settings/subaccount/WhatsAppSettings";
import PipelinesSettings from "@/components/settings/subaccount/PipelinesSettings";
import ConversationProviders from "@/components/settings/subaccount/ConversationProviders";
import UrlRedirects from "@/components/settings/subaccount/UrlRedirects";
import ExternalTracking from "@/components/settings/subaccount/ExternalTracking";
import ChatWidgetSettings from "@/components/settings/subaccount/ChatWidgetSettings";
import ScoringRules from "@/components/settings/subaccount/ScoringRules";
import ComplianceSettings from "@/components/settings/subaccount/ComplianceSettings";
import MediaStorageUsage from "@/components/settings/subaccount/MediaStorageUsage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";
import { collection, query, where, getDocs, doc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { Eye, EyeOff, ShieldCheck, AlertCircle, Shield, History } from "lucide-react";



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
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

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
      <PageHeader title="Audit Logs" description="Security events recorded by the server, and the latest activity in this sub-account." />
      <SubAccountAuditLog accountId={accountId} />
      <Section flush title="Recent Activity" description="The last 50 contact, deal and message events.">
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

const WIDE_TABS = new Set(["business-profile", "billing", "my-staff", "calendars", "custom-fields", "custom-values", "tags", "integrations", "import-data", "version-history", "phone", "brand-boards", "domains", "chat-widget"]);

export default function AccountSettings() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const tab = searchParams.get("tab") || "business-profile";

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
      {tab === "opportunities-pipelines" && (
        <>
          <PageHeader title="Opportunities & Pipelines" description="Pipelines, their stages, and the reasons your team can give when a deal is lost." />
          <PipelinesSettings accountId={accountId} canEdit={!isViewer} />
        </>
      )}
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
      {tab === "whatsapp" && (
        <>
          <PageHeader title="WhatsApp" description="Send and receive WhatsApp messages through this sub-account's Twilio account." />
          <WhatsAppSettings accountId={accountId} canEdit={canManageAdvancedSettings} />
        </>
      )}
      {tab === "compliance" && (
        canManageAdvancedSettings ? (
          <>
            <PageHeader title="Compliance" description="Business and A2P 10DLC details needed to register this sub-account's SMS with US carriers." />
            <ComplianceSettings accountId={accountId} canEdit={canManageAdvancedSettings} />
          </>
        ) : (
          <AccessDeniedSection message="Compliance details are restricted to sub-account administrators." />
        )
      )}
      {tab === "media-usage" && (
        <>
          <PageHeader title="Media Storage Usage" description="How much file storage this sub-account uses." />
          <MediaStorageUsage accountId={accountId} />
        </>
      )}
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
      {tab === "manage-scoring" && (
        canManageAdvancedSettings ? (
          <>
            <PageHeader title="Manage Scoring" description="Score contacts automatically so your team can focus on the warmest leads." />
            <ScoringRules accountId={accountId} canEdit={canManageAdvancedSettings} />
          </>
        ) : (
          <AccessDeniedSection message="Lead scoring management is restricted to administrative staff." />
        )
      )}
      {tab === "domains" && (
        <>
          <PageHeader title="Domains & URL Redirects" description="Redirect old or short links on your site domains." />
          <UrlRedirects accountId={accountId} agencyId={account?.agency_id} canEdit={!isViewer} />
        </>
      )}
      {tab === "conversation-providers" && (
        canManageAdvancedSettings ? (
          <>
            <PageHeader title="Conversation Providers" description="Connected messaging services and how this sub-account's messages are sent." />
            <ConversationProviders accountId={accountId} canEdit={canManageAdvancedSettings} />
          </>
        ) : (
          <AccessDeniedSection message="Conversation providers are restricted to sub-account administrators." />
        )
      )}
      {tab === "integrations" && (
        canManageAdvancedSettings ? (
          <IntegrationsView />
        ) : (
          <AccessDeniedSection message="Integrations configuration is restricted to edit-enabled staff." />
        )
      )}
      {tab === "tags" && <TagsSection accountId={accountId} />}
      {tab === "chat-widget" && (
        <>
          <PageHeader title="Chat Widget" description="Add a chat bubble to your website. Visitors' messages arrive in Conversations and you reply from there." />
          <ChatWidgetSettings accountId={accountId} agencyId={account?.agency_id} canEdit={!isViewer} canDelete={canManageAdvancedSettings} />
        </>
      )}
      {tab === "external-tracking" && (
        canManageAdvancedSettings ? (
          <>
            <PageHeader title="External Tracking" description="Analytics and ad pixels for this sub-account's public pages." />
            <ExternalTracking accountId={accountId} canEdit={canManageAdvancedSettings} />
          </>
        ) : (
          <AccessDeniedSection message="Tracking code is restricted to sub-account administrators." />
        )
      )}
      {tab === "audit-logs" && <AuditLogs accountId={accountId} />}
      {tab === "version-history" && <VersionHistory />}
      {tab === "brand-boards" && (
        <>
          <PageHeader title="Brand Boards" description="Brand colours, fonts and logo used across this sub-account's templates and pages." />
          <BrandBoardsView accountId={accountId} />
        </>
      )}
    </Page>
  );
}