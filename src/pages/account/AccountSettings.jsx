import { useParams, useSearchParams, useOutletContext } from "react-router-dom";
import SubAccountBilling from "@/components/billing/SubAccountBilling";
import UpgradeWall from "@/components/billing/UpgradeWall";
import AccessWall from "@/components/access/AccessWall";
import { settingsRoleLock } from "@/components/access/SubAccountLocks";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { SUB_SETTINGS_MODULE } from "@/lib/planAccess";
import { getScopedUser } from "@/lib/permissions";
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
import ExportDataSection from "@/components/settings/ExportDataSection";
import WorkspaceDeletionSection from "@/components/settings/WorkspaceDeletionSection";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import BrandBoardsView from "@/components/marketing/BrandBoardsView";
import SubAccountAuditLog from "@/components/settings/subaccount/SubAccountAuditLog";
import WhatsAppChannelSettings from "@/components/settings/subaccount/WhatsAppChannelSettings";
import PipelinesSettings from "@/components/settings/subaccount/PipelinesSettings";
import ConversationProviders from "@/components/settings/subaccount/ConversationProviders";
import UrlRedirects from "@/components/settings/subaccount/UrlRedirects";
import ExternalTracking from "@/components/settings/subaccount/ExternalTracking";
import ChatWidgetSettings from "@/components/settings/subaccount/ChatWidgetSettings";
import ScoringRules from "@/components/settings/subaccount/ScoringRules";
import ComplianceSettings from "@/components/settings/subaccount/ComplianceSettings";
import SmsProviderSettings from "@/components/settings/subaccount/SmsProviderSettings";
import MediaStorageUsage from "@/components/settings/subaccount/MediaStorageUsage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";
import { collection, query, where, getDocs, doc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { Eye, EyeOff, ShieldCheck, AlertCircle, History } from "lucide-react";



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

function BusinessProfile({ accountId, canEdit }) {
  return <BasicDetailsTab accountId={accountId} canEdit={canEdit} />;
}

function MyStaff({ accountId }) {
  return <SubAccountStaffManager accountId={accountId} />;
}

function TagsSection({ accountId }) {
  return <TagsManager accountId={accountId} />;
}

/** created_date as epoch ms (ISO string, Firestore Timestamp or number), or null when missing / unreadable. */
const activityTime = (v) => {
  if (!v) return null;
  const ms = typeof v.toMillis === "function" ? v.toMillis()
    : typeof v.seconds === "number" ? v.seconds * 1000
    : new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
};

function AuditLogs({ accountId }) {
  const [logs, setLogs] = useState([]);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLogs([]);
    setLoadError(false);
    _getDocs("Activity", { sub_account_id: accountId })
      .then(res => {
        if (cancelled) return;
        const rows = (res || []).map(r => ({ ...r, _at: activityTime(r.created_date) }));
        setLogs(rows.sort((a, b) => (b._at ?? 0) - (a._at ?? 0)).slice(0, 50));
      })
      .catch(err => {
        if (cancelled) return;
        setLogs([]);
        // Not allowed to read activity here: show the plain empty state rather than an error.
        if (err?.code !== "permission-denied") {
          console.warn("[audit-logs] recent activity failed:", err?.code || err?.message);
          setLoadError(true);
        }
      });
    return () => { cancelled = true; };
  }, [accountId]);

  return (
    <>
      <PageHeader title="Audit Logs" description="Security events recorded by the server, and the latest activity in this sub-account." />
      <SubAccountAuditLog accountId={accountId} />
      <Section flush title="Recent Activity" description="The last 50 contact, deal and message events.">
        {logs.length === 0 ? (
          loadError
            ? <EmptyState icon={History} title="Couldn't load recent activity" body="Something went wrong while loading. Refresh the page to try again." />
            : <EmptyState icon={History} title="No activity yet" body="Changes to contacts, deals and settings will be listed here as they happen." />
        ) : (
          <ul className="max-h-[640px] overflow-y-auto divide-y divide-line">
            {logs.map(log => {
              const meta = [log.type, log.contact_name || log.owner_email].filter(Boolean).join(" · ");
              return (
                <li key={log.id} className="flex items-start justify-between gap-4 px-5 py-3">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium text-ink truncate">{log.title || "Activity"}</p>
                    {meta && <p className="mt-0.5 text-[12px] text-ink-3 truncate">{meta}</p>}
                    {log.description && <p className="mt-1 text-[12.5px] text-ink-2">{log.description}</p>}
                  </div>
                  {log._at ? (
                    <time dateTime={new Date(log._at).toISOString()} className="shrink-0 text-[12px] text-ink-3 tabular-nums">
                      {new Date(log._at).toLocaleString()}
                    </time>
                  ) : (
                    <span className="shrink-0 text-[12px] text-ink-4"><span aria-hidden="true">—</span><span className="sr-only">No date</span></span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}

function ProfilePasswordSection({ user, isAdmin, isViewer }) {
  const { clearMustChangePassword, refreshUserProfile } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);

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

  // The role in THIS sub-account, as the layout (and the server) decide it: scoped role first, owner by owner_uid only.
  const roleLabel =
    user?.isPlatformAdmin || user?.role === "platform_admin" ? "Platform Admin" :
    isAdmin ? "Account Admin" :
    isViewer ? "Viewer" : "Staff Member";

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

// Open tabs whose content changes with isAdmin (admin-only controls / notes, role label). Admin-only tabs are covered
// by their LOCK_PENDING lock instead.
const ADMIN_DEPENDENT_TABS = new Set(["my-profile", "calendars", "email-services", "phone", "whatsapp", "chat-widget", "version-history"]);

export default function AccountSettings() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const tab = searchParams.get("tab") || "business-profile";
  const ent = useEntitlements();
  // SubAccountLayout hands down the same locks its Settings menu shows (see access/SubAccountLocks.js), so a locked
  // menu item and its page always agree. All hooks stay above the early return below.
  const access = useOutletContext()?.subAccountAccess;
  const [account, setAccount] = useState(null);

  useEffect(() => {
    if (accountId) {
      _getDoc("SubAccount", accountId).then(setAccount).catch(() => {});
    }
  }, [accountId]);

  // Only rendered inside SubAccountLayout; the fallback just keeps the page safe if it is ever mounted elsewhere.
  const fallbackScoped = access ? null : getScopedUser(user, accountId);
  const isAdmin = access ? access.isAdmin : Boolean(user?.isPlatformAdmin || fallbackScoped?.isSubAccountAdmin);
  const isViewer = access ? access.isViewer : Boolean(fallbackScoped?.isViewer);
  const canManageBilling = access ? access.canManageBilling : Boolean(user?.isPlatformAdmin || user?.isAgencyOwner);
  // Account-member edits (business profile, pipelines, redirects, chat widget): anyone but a Viewer of THIS account.
  // Admins here (owner_uid owner, own agency's owner, platform admin) can always edit, matching the rules.
  const canEditHere = isAdmin || !isViewer;
  // The layout is still loading the account doc that makes owners and agency owners admins here: render those tabs
  // once it is known instead of flashing "Only account admins…" at them.
  const waitingForAdmin = Boolean(access?.pending) && !isAdmin && ADMIN_DEPENDENT_TABS.has(tab);

  // Plan first (the tab's module is not in the plan -> upgrade), then role (ask an admin).
  const planModule = SUB_SETTINGS_MODULE[tab];
  const lock = planModule && ent.ready && !ent.hasModule(planModule)
    ? { type: "plan", module: planModule }
    : access
      ? access.settingsLockFor(tab)
      : settingsRoleLock(tab, { isAdmin, canManageBilling, scopedUser: fallbackScoped, pending: false });

  if (lock?.type === "plan") return <UpgradeWall kind="module" featureKey={lock.module} saasClient={ent.source === "saas"} />;

  return (
    <Page width={WIDE_TABS.has(tab) && !lock ? "wide" : "narrow"}>
      {lock?.type === "role" ? (
        <AccessWall
          embedded
          label={lock.label}
          requestKey={lock.requestKey}
          kind={lock.kind}
          accountId={accountId}
          reason={lock.reason}
          help={lock.help}
          backTo={`/account/${accountId}/settings-account?tab=business-profile`}
        />
      ) : lock || waitingForAdmin ? null /* pending: still finding out whether this person is an admin here */ : (
        <>
          {tab === "business-profile" && <BusinessProfile accountId={accountId} canEdit={canEditHere} />}
          {tab === "my-profile" && <ProfilePasswordSection user={user} isAdmin={isAdmin} isViewer={isViewer} />}
          {tab === "billing" && <SubAccountBilling accountId={accountId} canManage={canManageBilling} />}
          {tab === "my-staff" && <MyStaff accountId={accountId} />}
          {tab === "opportunities-pipelines" && (
            <>
              <PageHeader title="Opportunities & Pipelines" description="Pipelines, their stages, and the reasons your team can give when a deal is lost." />
              <PipelinesSettings accountId={accountId} canEdit={canEditHere} />
            </>
          )}
          {tab === "calendars" && <CalendarSettingsTab accountId={accountId} isAdmin={isAdmin} />}
          {tab === "email-services" && <EmailServicesSettings subAccountId={accountId} canEdit={isAdmin} />}
          {tab === "email-sync" && (
            <>
              <PageHeader title="Email Synchronization" description="Connect a mailbox so emails you send from Nirantar come from your own address." />
              <EmailSynchronizationSection currentUserEmail={user?.email} />
            </>
          )}
          {tab === "phone" && (
            <>
              <PageHeader title="Phone System" description="Manage the Twilio phone numbers this sub-account calls and texts from." />
              <SubAccountPhoneSystem canEdit={isAdmin} />
            </>
          )}
          {tab === "whatsapp" && (
            <>
              <PageHeader title="WhatsApp" description="Send and receive WhatsApp messages through Twilio or the WhatsApp Business Platform (Meta Cloud API)." />
              <WhatsAppChannelSettings accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "sms-provider" && (
            <>
              <PageHeader title="SMS Provider" description="Choose who sends this sub-account's text messages: Twilio, or MSG91 for India with DLT templates." />
              <SmsProviderSettings accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "compliance" && (
            <>
              <PageHeader title="Compliance" description="Carrier registration for this sub-account's business SMS: India DLT templates and US A2P 10DLC details." />
              <ComplianceSettings accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "media-usage" && (
            <>
              <PageHeader title="Media Storage Usage" description="How much file storage this sub-account uses." />
              <MediaStorageUsage accountId={accountId} />
            </>
          )}
          {tab === "custom-fields" && <CustomFieldsManager />}
          {tab === "custom-values" && <CustomValuesManager />}
          {tab === "import-data" && <ImportDataSection accountId={accountId} />}
          {tab === "data" && (
            <>
              <PageHeader title="Export & Delete Data" description="Take a full copy of this workspace, or have it permanently deleted." />
              <ExportDataSection accountId={accountId} />
              <WorkspaceDeletionSection accountId={accountId} />
            </>
          )}
          {tab === "manage-scoring" && (
            <>
              <PageHeader title="Manage Scoring" description="Score contacts automatically so your team can focus on the warmest leads." />
              <ScoringRules accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "domains" && (
            <>
              <PageHeader title="Domains & URL Redirects" description="Redirect old or short links on your site domains." />
              <UrlRedirects accountId={accountId} agencyId={account?.agency_id} canEdit={canEditHere} />
            </>
          )}
          {tab === "conversation-providers" && (
            <>
              <PageHeader title="Conversation Providers" description="Connected messaging services and how this sub-account's messages are sent." />
              <ConversationProviders accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "integrations" && <IntegrationsView />}
          {tab === "tags" && <TagsSection accountId={accountId} />}
          {tab === "chat-widget" && (
            <>
              <PageHeader title="Chat Widget" description="Add a chat bubble to your website. Visitors' messages arrive in Conversations and you reply from there." />
              <ChatWidgetSettings accountId={accountId} agencyId={account?.agency_id} canEdit={canEditHere} canDelete={isAdmin} />
            </>
          )}
          {tab === "external-tracking" && (
            <>
              <PageHeader title="External Tracking" description="Analytics and ad pixels for this sub-account's public pages." />
              <ExternalTracking accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "audit-logs" && <AuditLogs accountId={accountId} />}
          {tab === "version-history" && <VersionHistory />}
          {tab === "brand-boards" && (
            <>
              <PageHeader title="Brand Boards" description="Brand colours, fonts and logo used across this sub-account's templates and pages." />
              <BrandBoardsView accountId={accountId} />
            </>
          )}
        </>
      )}
    </Page>
  );
}
