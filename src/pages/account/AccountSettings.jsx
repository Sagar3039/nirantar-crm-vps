import { BRAND } from "@/lib/brand";
import { useParams, useSearchParams, useOutletContext } from "react-router-dom";
import SubAccountBilling from "@/components/billing/SubAccountBilling";
import UpgradeWall from "@/components/billing/UpgradeWall";
import AccessWall from "@/components/access/AccessWall";
import { settingsRoleLock } from "@/components/access/SubAccountLocks";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { SUB_SETTINGS_MODULE } from "@/lib/planAccess";
import { getScopedUser } from "@/lib/permissions";
import { useEffect, useState } from "react";
import { Skeleton, SkeletonForm, SkeletonGroup } from "@/components/ui/skeleton";
import SubAccountPhoneSystem from "@/components/settings/SubAccountPhoneSystem";
import CustomFieldsManager from "@/components/settings/CustomFieldsManager";
import CustomValuesManager from "@/components/settings/CustomValuesManager";
import VersionHistory from "@/components/settings/VersionHistory";
import IntegrationsView from "@/components/settings/IntegrationsView";
import BasicDetailsTab from "@/components/settings/BasicDetailsTab";
import ContactSettings from "@/components/settings/ContactSettings";
import SubAccountStaffManager from "@/components/settings/SubAccountStaffManager";
import EmailServicesSettings from "@/components/settings/EmailServicesSettings";
import EmailSynchronizationSection from "@/components/settings/EmailSynchronizationSection";
import TagsManager from "@/components/settings/TagsManager";
import ImportDataSection from "@/components/settings/ImportDataSection";
import ExportDataSection from "@/components/settings/ExportDataSection";
import WorkspaceDeletionSection from "@/components/settings/WorkspaceDeletionSection";
import RecycleBinView from "@/components/contacts/tabs/RecycleBinView";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import BrandBoardsView from "@/components/marketing/BrandBoardsView";
import AuditLogsView from "@/components/audit/AuditLogsView";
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
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";
import { auth } from "@/lib/firebase";
import { getSubAccountDoc } from "@/lib/tenancyApi";
import { updatePassword, updateProfile, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { writeOwnProfile } from "@/lib/tenancyWrites";
import { noticeSecurityChange } from "@/lib/accountEmails";
import ResetPasswordDialog from "@/components/auth/ResetPasswordDialog";
import { useMyContactStatus, VerifiedPill, EmailVerifyControl, PhoneVerifyControl } from "@/components/auth/ContactVerification";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { Eye, EyeOff, ShieldCheck, AlertCircle } from "lucide-react";
import { useTranslation } from "@/i18n/react";
import useIndiaSms from "@/hooks/useIndiaSms";



function BusinessProfile({ accountId, canEdit }) {
  return <BasicDetailsTab accountId={accountId} canEdit={canEdit} />;
}

function MyStaff({ accountId }) {
  return <SubAccountStaffManager accountId={accountId} />;
}

function TagsSection({ accountId }) {
  return <TagsManager accountId={accountId} />;
}

/** Settings > Audit Logs: who did what to which record in this sub-account (admins only; see AuditLogsView). */
function AuditLogs({ accountId, timeZone }) {
  return <AuditLogsView scope="sub_account" accountId={accountId} timeZone={timeZone} />;
}


function ProfilePasswordSection({ user, isAdmin, isViewer }) {
  const { t } = useTranslation("settings");
  const { clearMustChangePassword, refreshUserProfile } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  // Forgot the current password: confirm with a one-time code by email or text instead.
  const [codeChangeOpen, setCodeChangeOpen] = useState(false);
  // Is my email / phone verified (so a reset code can reach it)? Live from my login and profile.
  const { status: contact, refresh: refreshContact } = useMyContactStatus();

  // My own name: what the team sees on records, and what goes out on emails I send.
  const [name, setName] = useState({ first: "", last: "" });
  const [savingName, setSavingName] = useState(false);
  useEffect(() => {
    const [first = "", ...rest] = (user?.displayName && !user.displayName.includes("@") ? user.displayName : "").trim().split(/\s+/);
    setName({ first, last: rest.join(" ") });
  }, [user?.displayName]);
  const saveName = async (e) => {
    e.preventDefault();
    const first = name.first.trim();
    const last = name.last.trim();
    if (!first) { toast.error(t("accountPage.profile.name_needed")); return; }
    setSavingName(true);
    try {
      const displayName = `${first} ${last}`.trim();
      await writeOwnProfile(auth.currentUser.uid, { first_name: first, last_name: last, display_name: displayName, updated_at: new Date().toISOString() }, { label: t("accountPage.profile.title") });
      await updateProfile(auth.currentUser, { displayName }).catch((err) => console.warn("Sign-in name not updated:", err));
      await refreshUserProfile?.();
      toast.success(t("accountPage.profile.name_saved"));
    } catch (err) {
      toast.error(err.message || t("accountPage.profile.name_failed"));
    } finally {
      setSavingName(false);
    }
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!currentPassword) {
      toast.error(t("accountPage.password.toasts.enter_current"));
      return;
    }
    if (!newPassword) {
      toast.error(t("accountPage.password.toasts.enter_new"));
      return;
    }
    if (newPassword.length < 6) {
      toast.error(t("accountPage.password.toasts.too_short"));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(t("accountPage.password.toasts.mismatch"));
      return;
    }

    setLoading(true);
    try {
      if (auth.currentUser && auth.currentUser.email) {
        const credential = EmailAuthProvider.credential(auth.currentUser.email, currentPassword);
        await reauthenticateWithCredential(auth.currentUser, credential);
        await updatePassword(auth.currentUser, newPassword);
        noticeSecurityChange("password_changed");
        if (typeof clearMustChangePassword === "function") {
          await clearMustChangePassword();
        }
        if (typeof refreshUserProfile === "function") {
          await refreshUserProfile();
        }
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        toast.success(t("accountPage.password.toasts.updated"));
      } else {
        throw new Error("No active user session found");
      }
    } catch (err) {
      console.error("Password update error:", err);
      if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
        toast.error(t("accountPage.password.toasts.wrong_current"));
      } else {
        toast.error(err.message || t("accountPage.password.toasts.failed"));
      }
    } finally {
      setLoading(false);
    }
  };

  // The role in THIS sub-account, as the layout (and the server) decide it: scoped role first, owner by owner_uid only.
  const roleLabel =
    user?.isPlatformAdmin || user?.role === "platform_admin" ? t("accountPage.profile.roles.platform_admin") :
    isAdmin ? t("accountPage.profile.roles.account_admin") :
    isViewer ? t("accountPage.profile.roles.viewer") : t("accountPage.profile.roles.staff");

  return (
    <>
      <PageHeader title={t("accountPage.profile.page_title")} description={t("accountPage.profile.page_description")} />

      {user?.must_change_password && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3">
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <p className="text-[13px] font-medium text-amber-300">{t("accountPage.profile.must_change.title")}</p>
            <p className="mt-0.5 text-[12.5px] text-ink-2">{t("accountPage.profile.must_change.body")}</p>
          </div>
        </div>
      )}

      <Section title={t("accountPage.profile.title")} description={t("accountPage.profile.description")}>
        <div className="flex items-center gap-3 pb-4 border-b border-line">
          <div aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-full border border-line-2 bg-surface-3 text-[14px] font-semibold text-ink-2">
            {user?.displayName?.[0]?.toUpperCase() || user?.email?.[0]?.toUpperCase() || "U"}
          </div>
          <div className="min-w-0">
            <p className="text-[14px] font-semibold text-ink truncate">{user?.displayName || t("accountPage.profile.your_profile")}</p>
            <p className="text-[12.5px] text-ink-3 truncate">{user?.email}</p>
          </div>
        </div>
        <form onSubmit={saveName} className="grid grid-cols-1 items-end gap-3 border-b border-line py-4 sm:grid-cols-[1fr_1fr_auto]">
          <div>
            <label htmlFor="own-first-name" className="mb-1 block text-[12px] font-medium text-ink-3">{t("accountPage.profile.first_name")}</label>
            <Input id="own-first-name" autoComplete="given-name" maxLength={80} value={name.first} onChange={(e) => setName((n) => ({ ...n, first: e.target.value }))} />
          </div>
          <div>
            <label htmlFor="own-last-name" className="mb-1 block text-[12px] font-medium text-ink-3">{t("accountPage.profile.last_name")}</label>
            <Input id="own-last-name" autoComplete="family-name" maxLength={80} value={name.last} onChange={(e) => setName((n) => ({ ...n, last: e.target.value }))} />
          </div>
          <Button type="submit" variant="outline" disabled={savingName}>{savingName ? t("common:status.saving") : t("accountPage.profile.save_name")}</Button>
        </form>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 pt-4 sm:grid-cols-2">
          <div>
            <dt className="text-[12px] font-medium text-ink-3">{t("accountPage.profile.role")}</dt>
            <dd className="mt-1"><StatusPill tone="blue" dot={false}><ShieldCheck aria-hidden="true" className="w-3 h-3" />{roleLabel}</StatusPill></dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">{t("accountPage.profile.status")}</dt>
            <dd className="mt-1"><StatusPill tone="green">{t("common:status.active")}</StatusPill></dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">{t("accountPage.profile.email")}</dt>
            <dd className="mt-1 font-mono text-[12.5px] text-ink-2 break-all">{user?.email || "—"}</dd>
            {contact?.email && (
              <dd className="mt-1.5 flex flex-wrap items-center gap-2" data-testid="email-verification">
                <VerifiedPill verified={contact.emailVerified} what="Email" />
                <EmailVerifyControl status={contact} refresh={refreshContact} />
              </dd>
            )}
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">{t("accountPage.profile.phone")}</dt>
            <dd className="mt-1 font-mono text-[12.5px] text-ink-2">{contact?.phone || user?.phone_number || "—"}</dd>
            <dd className="mt-1.5 flex flex-wrap items-center gap-2" data-testid="phone-verification">
              {(contact?.phone || user?.phone_number) && <VerifiedPill verified={Boolean(contact?.phoneVerified)} what="Phone" />}
              <PhoneVerifyControl status={contact} refresh={refreshContact} />
            </dd>
          </div>
        </dl>
      </Section>

      <section className="panel">
        <div className="px-5 pt-4 pb-3">
          <h2 className="text-[14px] font-semibold text-ink">{t("accountPage.password.title")}</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3">{t("accountPage.password.description")}</p>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 gap-4 px-5 pb-5 sm:grid-cols-2">
            <div className="sm:col-span-2 sm:max-w-[calc(50%-8px)]">
              <div className="space-y-1.5">
                <label htmlFor="current-password" className="block text-[12.5px] font-medium text-ink-2">{t("accountPage.password.current")}</label>
                <div className="relative">
                  <Input id="current-password" name="current-password" autoComplete="current-password"
                    type={showCurrent ? "text" : "password"}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder={t("accountPage.password.current_placeholder")}
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent(!showCurrent)}
                    aria-label={showCurrent ? t("accountPage.password.hide") : t("accountPage.password.show")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
                  >
                    {showCurrent ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
              <div className="space-y-1.5">
                <label htmlFor="new-password" className="block text-[12.5px] font-medium text-ink-2">{t("accountPage.password.new")}</label>
                <div className="relative">
                  <Input id="new-password" name="new-password" autoComplete="new-password"
                    type={showNew ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={t("accountPage.password.new_placeholder")}
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew(!showNew)}
                    aria-label={showNew ? t("accountPage.password.hide") : t("accountPage.password.show")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
                  >
                    {showNew ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="confirm-password" className="block text-[12.5px] font-medium text-ink-2">{t("accountPage.password.confirm")}</label>
                <div className="relative">
                  <Input id="confirm-password" name="confirm-password" autoComplete="new-password"
                    type={showConfirm ? "text" : "password"}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={t("accountPage.password.confirm_placeholder")}
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm(!showConfirm)}
                    aria-label={showConfirm ? t("accountPage.password.hide") : t("accountPage.password.show")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2"
                  >
                    {showConfirm ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4" />}
                  </button>
                </div>
              </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
            <button type="button" onClick={() => setCodeChangeOpen(true)} className="text-left text-[12px] font-medium text-blue-500 hover:underline">
              {t("accountPage.password.forgot")}
            </button>
            <Button type="submit" size="sm" disabled={loading}>
              {loading ? t("accountPage.password.updating") : t("accountPage.password.submit")}
            </Button>
          </div>
        </form>
        <ResetPasswordDialog
          mode="self"
          open={codeChangeOpen}
          onOpenChange={setCodeChangeOpen}
          onDone={() => { setCurrentPassword(""); setNewPassword(""); setConfirmPassword(""); clearMustChangePassword?.(); refreshUserProfile?.(); }}
        />
      </section>

      <EmailSynchronizationSection currentUserEmail={user?.email} />
    </>
  );
}

const WIDE_TABS = new Set(["business-profile", "audit-logs", "billing", "my-staff", "calendars", "custom-fields", "custom-values", "tags", "integrations", "import-data", "version-history", "phone", "brand-boards", "domains", "chat-widget"]);

// Open tabs whose content changes with isAdmin (admin-only controls / notes, role label). Admin-only tabs are covered
// by their LOCK_PENDING lock instead.
const ADMIN_DEPENDENT_TABS = new Set(["my-profile", "calendars", "email-services", "phone", "whatsapp", "chat-widget", "version-history"]);

export default function AccountSettings() {
  const { t } = useTranslation("settings");
  const { accountId } = useParams();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const tab = searchParams.get("tab") || "business-profile";
  const ent = useEntitlements();
  // SubAccountLayout hands down the same locks its Settings menu shows (see access/SubAccountLocks.js), so a locked
  // menu item and its page always agree. All hooks stay above the early return below.
  const outlet = useOutletContext();
  const access = outlet?.subAccountAccess;
  const [account, setAccount] = useState(null);

  useEffect(() => {
    if (accountId) {
      getSubAccountDoc(accountId).then(setAccount).catch(() => {});
    }
  }, [accountId]);
  const indiaSms = useIndiaSms(tab === "compliance" ? accountId : null, account || outlet?.account || null);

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
      ) : lock || waitingForAdmin ? ( // pending: still finding out whether this person is an admin here
        <>
          <SkeletonGroup className="space-y-2.5"><Skeleton className="h-5 w-48" /><Skeleton className="h-3 w-80 max-w-full" /></SkeletonGroup>
          <SkeletonForm fields={4} className="panel p-5" />
        </>
      ) : (
        <>
          {tab === "business-profile" && <BusinessProfile accountId={accountId} canEdit={canEditHere} />}
          {tab === "my-profile" && <ProfilePasswordSection user={user} isAdmin={isAdmin} isViewer={isViewer} />}
          {tab === "billing" && <SubAccountBilling accountId={accountId} canManage={canManageBilling} />}
          {tab === "my-staff" && <MyStaff accountId={accountId} />}
          {tab === "opportunities-pipelines" && (
            <>
              <PageHeader title={t("accountPage.tabs.pipelines.title")} description={t("accountPage.tabs.pipelines.description")} />
              <PipelinesSettings accountId={accountId} canEdit={canEditHere} />
            </>
          )}
          {tab === "calendars" && <CalendarSettingsTab accountId={accountId} isAdmin={isAdmin} />}
          {tab === "email-services" && <EmailServicesSettings subAccountId={accountId} canEdit={isAdmin} />}
          {tab === "email-sync" && (
            <>
              <PageHeader title={t("accountPage.tabs.email_sync.title")} description={t("accountPage.tabs.email_sync.description", { brand: BRAND.name })} />
              <EmailSynchronizationSection currentUserEmail={user?.email} />
            </>
          )}
          {tab === "phone" && (
            <>
              <PageHeader title={t("accountPage.tabs.phone.title")} description={t("accountPage.tabs.phone.description")} />
              <SubAccountPhoneSystem canEdit={isAdmin} />
            </>
          )}
          {tab === "whatsapp" && (
            <>
              <PageHeader title="WhatsApp" description={t("accountPage.tabs.whatsapp.description")} />
              <WhatsAppChannelSettings accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "sms-provider" && (
            <>
              <PageHeader title={t("accountPage.tabs.sms.title")} description={t("accountPage.tabs.sms.description")} />
              <SmsProviderSettings accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "compliance" && (
            <>
              <PageHeader title={t("accountPage.tabs.compliance.title")} description={indiaSms ? t("accountPage.tabs.compliance.description") : t("accountPage.tabs.compliance.description_us")} />
              <ComplianceSettings accountId={accountId} canEdit={isAdmin} india={indiaSms} />
            </>
          )}
          {tab === "media-usage" && (
            <>
              <PageHeader title={t("accountPage.tabs.media.title")} description={t("accountPage.tabs.media.description")} />
              <MediaStorageUsage accountId={accountId} />
            </>
          )}
          {tab === "contacts" && (
            <>
              <PageHeader title={t("contactSettings.title")} description={t("contactSettings.description")} />
              <ContactSettings accountId={accountId} canEdit={canEditHere} />
            </>
          )}
          {tab === "custom-fields" && <CustomFieldsManager />}
          {tab === "custom-values" && <CustomValuesManager />}
          {tab === "import-data" && <ImportDataSection accountId={accountId} />}
          {tab === "data" && (
            <>
              <PageHeader title={t("accountPage.tabs.data.title")} description={t("accountPage.tabs.data.description")} />
              <ExportDataSection accountId={accountId} />
              <RecycleBinView accountId={accountId} canPurge={isAdmin} embedded />
              <WorkspaceDeletionSection accountId={accountId} />
            </>
          )}
          {tab === "manage-scoring" && (
            <>
              <PageHeader title={t("accountPage.tabs.scoring.title")} description={t("accountPage.tabs.scoring.description")} />
              <ScoringRules accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "domains" && (
            <>
              <PageHeader title={t("accountPage.tabs.domains.title")} description={t("accountPage.tabs.domains.description")} />
              <UrlRedirects accountId={accountId} canEdit={canEditHere} />
            </>
          )}
          {tab === "conversation-providers" && (
            <>
              <PageHeader title={t("accountPage.tabs.providers.title")} description={t("accountPage.tabs.providers.description")} />
              <ConversationProviders accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "integrations" && <IntegrationsView />}
          {tab === "tags" && <TagsSection accountId={accountId} />}
          {tab === "chat-widget" && (
            <>
              <PageHeader title={t("accountPage.tabs.chat_widget.title")} description={t("accountPage.tabs.chat_widget.description")} />
              <ChatWidgetSettings accountId={accountId} agencyId={account?.agency_id} canEdit={canEditHere} canDelete={isAdmin} />
            </>
          )}
          {tab === "external-tracking" && (
            <>
              <PageHeader title={t("accountPage.tabs.tracking.title")} description={t("accountPage.tabs.tracking.description")} />
              <ExternalTracking accountId={accountId} canEdit={isAdmin} />
            </>
          )}
          {tab === "audit-logs" && <AuditLogs accountId={accountId} timeZone={account?.timezone} />}
          {tab === "version-history" && <VersionHistory />}
          {tab === "brand-boards" && (
            <>
              <PageHeader title={t("accountPage.tabs.brand_boards.title")} description={t("accountPage.tabs.brand_boards.description")} />
              <BrandBoardsView accountId={accountId} />
            </>
          )}
        </>
      )}
    </Page>
  );
}
