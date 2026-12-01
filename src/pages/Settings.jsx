import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import { SETTINGS_TAB_FEATURE } from "@/lib/planAccess";
import { useState, useEffect } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { ArrowLeft, Lock } from "lucide-react";
import { Key, Camera, User as UserIcon, Trash2, Copy, Check, Plus, ScrollText } from "lucide-react";
import { bill, agencyTarget } from "@/lib/billingApi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";
import AgencyPhoneIntegration from "@/components/settings/AgencyPhoneIntegration";
import EmailServicesSettings from "@/components/settings/EmailServicesSettings";
import AgencyCompanySettings from "@/components/settings/AgencyCompanySettings";
import EmailSynchronizationSection from "@/components/settings/EmailSynchronizationSection";
import { auth, db } from "@/lib/firebase";
import { doc, getDoc } from "firebase/firestore";
import { writeOwnProfile } from "@/lib/tenancyWrites";
import { updateProfile, updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { noticeSecurityChange } from "@/lib/accountEmails";
import ChangeEmailDialog from "@/components/auth/ChangeEmailDialog";
import ResetPasswordDialog from "@/components/auth/ResetPasswordDialog";
import { useMyContactStatus, VerifiedPill, EmailVerifyControl, PhoneVerifyControl } from "@/components/auth/ContactVerification";
import { toast } from "sonner";
import Team from "@/pages/Team";
import AgencyBilling from "@/components/billing/AgencyBilling";
import StripeConnectPanel from "@/components/billing/StripeConnectPanel";
import { confirmAction } from "@/components/app/confirm";
import { revokeMySessions, apiKeysOnVps, listApiKeysVps, createApiKeyVps, revokeApiKeyVps } from "@/lib/agencyApi";
import SystemEmailsSettings from "@/components/settings/agency/SystemEmailsSettings";
import AnnouncementsSettings from "@/components/settings/agency/AnnouncementsSettings";
import CustomMenuLinksSettings from "@/components/settings/agency/CustomMenuLinksSettings";
import LabsSettings from "@/components/settings/agency/LabsSettings";
import MediaStorageUsage from "@/components/settings/agency/MediaStorageUsage";
import AuditLogsView from "@/components/audit/AuditLogsView";
import AgencyDataDeletion from "@/components/settings/agency/AgencyDataDeletion";
import ApiDocsPanel from "@/components/settings/agency/ApiDocsPanel";
import TwoFactorSettings from "@/components/settings/agency/TwoFactorSettings";
import { uploadFile, resizeImageToBlob } from "@/lib/storageUpload";

const navItems = [
  { id: "my-profile", label: "My Profile" },
  { id: "company", label: "Company" },
  { id: "team", label: "Team" },
  { id: "billing", label: "Billing" },
  { id: "phone", label: "Phone Integration" },
  { id: "email-services", label: "Email Services" },
  { id: "system-emails", label: "System Emails" },
  { id: "announcements", label: "Announcements" },
  { id: "custom-menu", label: "Custom Menu Links" },
  { id: "stripe", label: "Stripe" },
  { id: "api-keys", label: "API Keys" },
  { id: "labs", label: "Labs" },
  { id: "audit-logs", label: "Audit Logs" },
  { id: "media-storage", label: "Media Storage Usage" },
  { id: "data-deletion", label: "Data & Deletion" },
];

/** Quiet grouped navigation, like Linear's settings. Every id in navItems appears in exactly one group. */
const NAV_GROUPS = [
  { label: "Account", ids: ["my-profile"] },
  { label: "Agency", ids: ["company", "team", "billing", "stripe"] },
  { label: "Communication", ids: ["phone", "email-services", "system-emails", "announcements"] },
  { label: "Developers", ids: ["api-keys", "custom-menu"] },
  { label: "Security & Data", ids: ["audit-logs", "media-storage", "data-deletion", "labs"] },
];

export default function Settings() {
  const ent = useEntitlements();
  const { user, logout, refreshUserProfile, activeAgencyId } = useAuth();
  const agencyId = user?.agency_id || activeAgencyId || null;
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const tabParam = searchParams.get("tab");
  // Tabs the plan does not include stay in the menu, muted with a lock; opening one shows the upgrade wall.
  // (Only agency owners and platform admins reach this page - AgencyGuard - so no tab is hidden by role.)
  const tabLocked = (id) => {
    const rule = SETTINGS_TAB_FEATURE[id];
    return Boolean(rule && ent.ready && !ent.hasFeature(rule.feature));
  };
  const initialTab = (tabParam && navItems.some((n) => n.id === tabParam)) ? tabParam : "my-profile";
  const [active, setActive] = useState(initialTab);
  const gatedRule = SETTINGS_TAB_FEATURE[active];
  const tabGated = tabLocked(active);
  const tabKey = tabGated ? "__gated__" : active;

  useEffect(() => {
    const currentTab = searchParams.get("tab");
    if (currentTab && navItems.some((n) => n.id === currentTab) && currentTab !== active) {
      setActive(currentTab);
    }
  }, [searchParams]);

  const handleTabSelect = (tabId) => {
    setActive(tabId);
    setSearchParams({ tab: tabId }, { replace: true });
  };

  const groups = NAV_GROUPS
    .map((g) => ({ ...g, items: g.ids.map((id) => navItems.find((n) => n.id === id)).filter(Boolean) }))
    .filter((g) => g.items.length > 0);

  return (
    // Rendered inside the agency layout, which hides its main sidebar on this page: this menu (with Back) is the navigation.
    <div className="flex h-full min-h-0 bg-canvas overflow-hidden">
      {/* Settings menu (secondary navigation) */}
      <aside className="hidden md:flex w-[232px] flex-shrink-0 flex-col border-r border-line bg-canvas" aria-label="Settings menu">
        <div className="px-3 pt-4 pb-2">
          <button
            type="button"
            onClick={() => navigate("/dashboard")}
            className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to Dashboard
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 pb-6 custom-scrollbar">
          {groups.map((g) => (
            <div key={g.label} className="mt-4 first:mt-2">
              <p className="eyebrow px-2 pb-1">{g.label}</p>
              <ul className="space-y-px">
                {g.items.map((item) => {
                  const isActive = active === item.id;
                  const locked = tabLocked(item.id);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleTabSelect(item.id)}
                        aria-current={isActive ? "page" : undefined}
                        aria-label={locked ? `${item.label} (locked: not in your plan)` : undefined}
                        title={locked ? `${item.label} is locked: your plan doesn't include it. Open it to see how to unlock it.` : undefined}
                        className={cn(
                          "flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2 text-[13px] transition-colors",
                          isActive
                            ? "bg-surface-3 font-medium text-ink"
                            : locked
                              ? "text-ink-4 hover:bg-surface-2 hover:text-ink-3"
                              : "text-ink-3 hover:bg-surface-2 hover:text-ink-2"
                        )}
                      >
                        <span className="truncate">{item.label}</span>
                        {locked
                          ? <Lock aria-hidden="true" className="h-3 w-3 flex-shrink-0 text-ink-4" />
                          : item.badge && <StatusPill tone="blue" dot={false} className="px-1.5 py-0 text-[10.5px]">{item.badge}</StatusPill>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      {/* Main content */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Phones / small screens: back link plus a labelled section picker */}
        <div className="md:hidden flex items-center gap-2 border-b border-line bg-canvas px-4 py-2.5 flex-shrink-0">
          <Button type="button" variant="ghost" size="icon" aria-label="Back to Dashboard" onClick={() => navigate("/dashboard")}>
            <ArrowLeft aria-hidden="true" />
          </Button>
          <label htmlFor="settings-section" className="sr-only">Settings section</label>
          <select
            id="settings-section"
            value={active}
            onChange={(e) => handleTabSelect(e.target.value)}
            className="h-9 flex-1 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {groups.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.items.map((item) => <option key={item.id} value={item.id}>{item.label}{tabLocked(item.id) ? " (locked)" : ""}</option>)}
              </optgroup>
            ))}
          </select>
        </div>

        {/* Page content: each section renders its own <Page> so widths match the rest of the app */}
        <div className="flex-1 overflow-y-auto bg-canvas">
          {tabGated && <UpgradeWall featureKey={gatedRule.feature} title={gatedRule.label} />}
          {tabKey === "my-profile" && <MyProfile user={user} refreshUserProfile={refreshUserProfile} logout={logout} />}
          {tabKey === "company" && <Page width="narrow"><AgencyCompanySettings user={user} activeAgencyId={activeAgencyId} /></Page>}
          {tabKey === "team" && <TeamSettings />}
          {tabKey === "billing" && <AgencyBilling />}
          {tabKey === "phone" && <Page><AgencyPhoneIntegration /></Page>}
          {tabKey === "email-services" && <Page width="narrow"><EmailServicesSettings /></Page>}
          {tabKey === "system-emails" && <SystemEmailsSettings agencyId={agencyId} />}
          {tabKey === "announcements" && <AnnouncementsSettings agencyId={agencyId} />}
          {tabKey === "custom-menu" && <CustomMenuLinksSettings agencyId={agencyId} />}
          {tabKey === "stripe" && <StripeConnectPanel />}
          {tabKey === "api-keys" && <APIKeys />}
          {tabKey === "labs" && <LabsSettings agencyId={agencyId} />}
          {tabKey === "audit-logs" && <AuditLogs agencyId={agencyId} timeZone={user?.timezone} />}
          {tabKey === "media-storage" && <MediaStorageUsage agencyId={agencyId} />}
          {tabKey === "data-deletion" && <Page width="narrow"><AgencyDataDeletion agencyId={agencyId} /></Page>}
        </div>
      </div>
    </div>
  );
}

/* ---- Local form helpers (kit has no form-row primitive yet) ---- */

/** Two-column settings row: label + description on the left, control on the right. */
function FieldRow({ label, htmlFor, description, children, className }) {
  return (
    <div className={cn("grid gap-2 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] sm:gap-6", className)}>
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink">{label}</label>
        ) : (
          <p className="text-[13px] font-medium text-ink">{label}</p>
        )}
        {description && <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{description}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** One save footer per Section. */
function SectionFooter({ hint, children }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
      <p className="text-[12px] text-ink-3">{hint}</p>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

/* ---- My Profile ---- */
function MyProfile({ user, refreshUserProfile, logout }) {
  const { clearMustChangePassword } = useAuth();
  const [formData, setFormData] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
    extension: "",
    language: "en",
    photoURL: ""
  });
  const [passwords, setPasswords] = useState({ current: "", password: "", confirm: "" });
  const [passwordError, setPasswordError] = useState({ field: null, message: "" });
  const [savingProfile, setSavingProfile] = useState(false);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  // Forgot the current password: confirm with a one-time code by email or text instead.
  const [codeChangeOpen, setCodeChangeOpen] = useState(false);
  // Is my email / phone verified (so a reset code can reach it)? Live from my login and profile.
  const { status: contact, refresh: refreshContact } = useMyContactStatus();

  useEffect(() => {
    if (user) {
      const parts = (user.full_name || user.display_name || user.displayName || "").trim().split(/\s+/);
      const fName = parts[0] || "";
      const lName = parts.slice(1).join(" ") || "";
      setFormData(prev => ({
        ...prev,
        first_name: fName || prev.first_name || user.first_name || "",
        last_name: lName || prev.last_name || user.last_name || "",
        email: user.email || prev.email || "",
        phone: prev.phone || "",
        extension: prev.extension || "",
        photoURL: user.photoURL || prev.photoURL || ""
      }));
    }
  }, [user]);

  // Load from Firestore User Doc
  useEffect(() => {
    if (auth.currentUser) {
      getDoc(doc(db, "Users", auth.currentUser.uid)).then(snap => {
        if (snap.exists()) {
          const d = snap.data();
          setFormData(prev => ({
            ...prev,
            first_name: d.first_name || prev.first_name,
            last_name: d.last_name || prev.last_name,
            email: d.email || prev.email || auth.currentUser.email,
            phone: d.phone_number || d.phone || prev.phone,
            extension: d.extension || prev.extension,
            language: d.language || prev.language || "en",
            photoURL: d.photoURL || prev.photoURL
          }));
        }
      }).catch(err => console.warn("Could not load user doc:", err));
    }
  }, []);

  // The photo is cropped to a 512 px square JPEG and uploaded to Storage; only its URL is saved on the profile.
  const handleImageChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      toast.error("Pick a JPG, PNG or WebP image.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Choose an image smaller than 10 MB.");
      return;
    }
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    setPhotoUploading(true);
    try {
      const blob = await resizeImageToBlob(file, { size: 512 });
      const { url } = await uploadFile(`users/${uid}/avatar_${Date.now()}.jpg`, blob, { contentType: "image/jpeg" });
      setFormData(prev => ({ ...prev, photoURL: url }));
      toast.success("Photo uploaded. Click Save Profile to keep it.");
    } catch (err) {
      console.error("Photo upload failed:", err);
      toast.error("Could not upload that photo. Try again.");
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleUpdateProfile = async (e) => {
    e?.preventDefault();
    setSavingProfile(true);
    try {
      const displayName = `${formData.first_name} ${formData.last_name}`.trim() || formData.email;
      if (auth.currentUser) {
        await updateProfile(auth.currentUser, {
          displayName,
          photoURL: formData.photoURL || null
        });
        // names / photo: the VPS reads them too (staff merge fields, assignee names), so it is written first there
        await writeOwnProfile(auth.currentUser.uid, {
          first_name: formData.first_name,
          last_name: formData.last_name,
          display_name: displayName,
          // email / phone are sign-in identities: they come from a verified sign-in, not this form.
          extension: formData.extension,
          language: formData.language,
          photoURL: formData.photoURL,
          updated_at: new Date().toISOString()
        }, { label: "Profile" });
      }
      if (refreshUserProfile) {
        await refreshUserProfile();
      }
      toast.success("Profile saved");
    } catch (err) {
      console.error("Profile update error:", err);
      toast.error(err.message || "Could not save your profile. Try again.");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUpdatePassword = async (e) => {
    e?.preventDefault();
    // Validation errors show inline under the field they belong to.
    if (!passwords.current) {
      setPasswordError({ field: "current", message: "Enter your current password." });
      return;
    }
    if (!passwords.password) {
      setPasswordError({ field: "password", message: "Enter a new password." });
      return;
    }
    if (passwords.password.length < 6) {
      setPasswordError({ field: "password", message: "Use at least 6 characters." });
      return;
    }
    if (passwords.password !== passwords.confirm) {
      setPasswordError({ field: "confirm", message: "Passwords do not match. Type the new password again." });
      return;
    }
    setPasswordError({ field: null, message: "" });

    setSavingPassword(true);
    try {
      if (auth.currentUser && auth.currentUser.email) {
        const credential = EmailAuthProvider.credential(auth.currentUser.email, passwords.current);
        await reauthenticateWithCredential(auth.currentUser, credential);
        await updatePassword(auth.currentUser, passwords.password);
        noticeSecurityChange("password_changed");
        if (typeof clearMustChangePassword === "function") {
          await clearMustChangePassword();
        }
        setPasswords({ current: "", password: "", confirm: "" });
        toast.success("Password changed");
      } else {
        throw new Error("No active user session found");
      }
    } catch (err) {
      console.error("Password update error:", err);
      if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
        setPasswordError({ field: "current", message: "That is not your current password. Check it and try again." });
      } else {
        toast.error(err.message || "Could not change your password. Try again.");
      }
    } finally {
      setSavingPassword(false);
    }
  };

  const [signingOutAll, setSigningOutAll] = useState(false);
  const handleSignOutEverywhere = async () => {
    const ok = await confirmAction({
      title: "Sign out of every device?",
      description: "Every session on every device ends, including this one. You will need to sign in again.",
      confirmText: "Sign Out Everywhere",
    });
    if (!ok) return;
    setSigningOutAll(true);
    try {
      // Revokes refresh tokens server-side (admin.auth().revokeRefreshTokens), so other devices lose access.
      await revokeMySessions();
      toast.success("Signed out of every device");
      if (logout) await logout();
    } catch (err) {
      toast.error(err.message || "Could not sign out everywhere. Try again.");
    } finally {
      setSigningOutAll(false);
    }
  };

  const pwField = (key) => (passwordError.field === key ? passwordError.message : "");
  const setPw = (key) => (e) => {
    setPasswords((p) => ({ ...p, [key]: e.target.value }));
    if (passwordError.field) setPasswordError({ field: null, message: "" });
  };

  return (
    <Page width="narrow">
      <PageHeader title="My Profile" description="Your name, photo, sign-in details and connected mailbox." />

      {/* Profile */}
      <Section flush title="Profile" description="How you appear to your team and in emails you send.">
        <form onSubmit={handleUpdateProfile}>
          <div className="divide-y divide-line border-t border-line">
            <FieldRow label="Photo" description="JPG, PNG or WebP, up to 10 MB. It is cropped to a square.">
              <div className="flex items-center gap-4">
                <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full border border-line-2 bg-surface-2">
                  {formData.photoURL ? (
                    <img src={formData.photoURL} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <UserIcon aria-hidden="true" className="h-6 w-6 text-ink-4" />
                  )}
                </div>
                <label
                  htmlFor="avatar-upload"
                  className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-3 focus-within:ring-2 focus-within:ring-primary/40"
                >
                  <Camera aria-hidden="true" className="h-4 w-4 text-ink-3" />
                  {photoUploading ? "Uploading..." : "Upload Photo"}
                  <input id="avatar-upload" type="file" accept="image/png,image/jpeg,image/webp" onChange={handleImageChange} disabled={photoUploading} className="sr-only" />
                </label>
              </div>
            </FieldRow>

            <FieldRow label="Name" description="Shown on records, notes and assignments.">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="profile-first-name" className="text-[12px] font-medium text-ink-3">First name</label>
                  <Input
                    id="profile-first-name"
                    name="given-name"
                    autoComplete="given-name"
                    value={formData.first_name}
                    onChange={e => setFormData(p => ({ ...p, first_name: e.target.value }))}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="profile-last-name" className="text-[12px] font-medium text-ink-3">Last name</label>
                  <Input
                    id="profile-last-name"
                    name="family-name"
                    autoComplete="family-name"
                    value={formData.last_name}
                    onChange={e => setFormData(p => ({ ...p, last_name: e.target.value }))}
                    required
                  />
                </div>
              </div>
            </FieldRow>

            <FieldRow label="Email" htmlFor="profile-email" description="The address you sign in with. Verify it to reset your password with an emailed code.">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="profile-email"
                  value={formData.email}
                  readOnly
                  type="email"
                  name="email"
                  autoComplete="email"
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-surface-2 text-ink-3"
                />
                <ChangeEmailDialog />
              </div>
              {contact?.email && (
                <div className="mt-2 flex items-center gap-2" data-testid="email-verification">
                  <VerifiedPill verified={contact.emailVerified} what="Email" />
                  <EmailVerifyControl status={contact} refresh={refreshContact} />
                </div>
              )}
            </FieldRow>

            <FieldRow label="Phone" htmlFor="profile-phone" description="Verified by a texted code. Lets you sign in or reset your password with a code.">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="profile-phone"
                  type="tel"
                  value={contact?.phone || formData.phone || ""}
                  readOnly
                  placeholder="No phone number yet"
                  className="min-w-0 flex-1 bg-surface-2 text-ink-3"
                />
                <PhoneVerifyControl status={contact} refresh={refreshContact} />
              </div>
              {contact?.phone && (
                <div className="mt-2" data-testid="phone-verification"><VerifiedPill verified={contact.phoneVerified} what="Phone" /></div>
              )}
            </FieldRow>

            <FieldRow label="Extension" htmlFor="profile-extension" description="Your internal phone extension, if you have one.">
              <Input
                id="profile-extension"
                inputMode="numeric"
                autoComplete="off"
                value={formData.extension}
                onChange={e => setFormData(p => ({ ...p, extension: e.target.value }))}
                placeholder="e.g. 204"
                className="sm:max-w-[160px]"
              />
            </FieldRow>

          </div>
          <SectionFooter hint="Email and phone change only through a verified sign-in.">
            <Button type="submit" size="sm" disabled={savingProfile || photoUploading}>
              {savingProfile ? "Saving…" : "Save Profile"}
            </Button>
          </SectionFooter>
        </form>
      </Section>

      {/* Mailbox (Gmail / Outlook OAuth 2.0) */}
      <EmailSynchronizationSection currentUserEmail={formData.email || user?.email} />

      {/* Password */}
      <Section flush title="Password" description="Use at least 6 characters. You stay signed in on this device.">
        <form onSubmit={handleUpdatePassword} noValidate>
          <div className="divide-y divide-line border-t border-line">
            <PasswordRow id="pw-current" label="Current password" name="current-password" autoComplete="current-password" value={passwords.current} onChange={setPw("current")} error={pwField("current")} />
            <PasswordRow id="pw-new" label="New password" name="new-password" autoComplete="new-password" value={passwords.password} onChange={setPw("password")} error={pwField("password")} />
            <PasswordRow id="pw-confirm" label="Confirm new password" name="confirm-password" autoComplete="new-password" value={passwords.confirm} onChange={setPw("confirm")} error={pwField("confirm")} />
          </div>
          <SectionFooter
            hint={(
              <button type="button" onClick={() => setCodeChangeOpen(true)} className="text-left text-[12px] font-medium text-blue-500 hover:underline">
                Forgot your current password? Change it with a code instead
              </button>
            )}
          >
            <Button type="submit" size="sm" disabled={savingPassword}>
              {savingPassword ? "Changing…" : "Change Password"}
            </Button>
          </SectionFooter>
        </form>
        <ResetPasswordDialog
          mode="self"
          open={codeChangeOpen}
          onOpenChange={setCodeChangeOpen}
          onDone={() => { setPasswords({ current: "", password: "", confirm: "" }); setPasswordError({ field: null, message: "" }); clearMustChangePassword?.(); }}
        />
      </Section>

      {/* Security */}
      <Section flush title="Security">
        <div className="divide-y divide-line border-t border-line">
          <TwoFactorSettings rowClassName="grid gap-2 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] sm:gap-6" />
          <FieldRow label="Sign out everywhere" description="Ends every session on every device, including this one.">
            <div className="flex sm:justify-end">
              <Button type="button" variant="outline" size="sm" onClick={handleSignOutEverywhere} disabled={signingOutAll}>
                {signingOutAll ? "Signing Out…" : "Sign Out Everywhere"}
              </Button>
            </div>
          </FieldRow>
        </div>
      </Section>
    </Page>
  );
}

function PasswordRow({ id, label, error, ...inputProps }) {
  return (
    <FieldRow label={label} htmlFor={id}>
      <Input
        id={id}
        type="password"
        required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={error ? "border-red-500/60" : undefined}
        {...inputProps}
      />
      {error && <p id={`${id}-error`} className="mt-1.5 text-[12px] text-red-300">{error}</p>}
    </FieldRow>
  );
}

/* ---- Team ---- */
function TeamSettings() {
  return <Team inSettings={true} />;
}

/* ---- API Keys ---- */
function APIKeys() {
  const { user } = useAuth();
  const [keys, setKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [newKey, setNewKey] = useState(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const target = agencyTarget(user);
  const vpsAgency = target.agencyId || user?.activeAgencyId || null; // the agency whose keys the VPS lists

  const loadKeys = async () => {
    try {
      setLoading(true);
      // the VPS keys when sub-accounts run there (src/lib/agencyApi.js), else the Firebase billing callable
      if (apiKeysOnVps()) setKeys(await listApiKeysVps(vpsAgency));
      else setKeys((await bill(target, "api_keys_list")).keys || []);
    } catch (err) {
      toast.error(err.message || "Failed to load API keys.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadKeys();
  }, []);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!name.trim()) return toast.error("Give the key a name.");
    try {
      setCreating(true);
      if (apiKeysOnVps()) setNewKey(await createApiKeyVps(vpsAgency, name.trim()));
      else setNewKey((await bill(target, "api_keys_create", { name: name.trim() })).key);
      setName("");
      toast.success("API key created. Copy it now: it will not be shown again.");
      loadKeys();
    } catch (err) {
      toast.error(err.message || "Failed to create API key.");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (keyId) => {
    if (!(await confirmAction({ title: "Revoke this API key?", description: "Apps using it will stop working. This cannot be undone.", confirmText: "Revoke Key" }))) return;
    try {
      if (apiKeysOnVps()) await revokeApiKeyVps(vpsAgency, keyId);
      else await bill(target, "api_keys_revoke", { keyId });
      toast.success("API key revoked");
      loadKeys();
    } catch (err) {
      toast.error(err.message || "Failed to revoke API key.");
    }
  };

  return (
    <Page width="narrow">
      <PageHeader
        title="API Keys"
        description="Keys let your own scripts and other apps read and write contacts, opportunities and appointments in your sub-accounts. Keep them secret and revoke any you no longer use."
        actions={
          <Button size="sm" onClick={() => setShowModal(true)}>
            <Plus aria-hidden="true" /> Create Key
          </Button>
        }
      />

      {newKey && (
        <Section title="New key" description="Copy this key now. You will not be able to see it again.">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink">
              {newKey}
            </code>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                navigator.clipboard.writeText(newKey);
                setCopiedKey(true);
                toast.success("Copied to clipboard");
                setTimeout(() => setCopiedKey(false), 2000);
              }}
            >
              {copiedKey ? <Check aria-hidden="true" className="text-emerald-400" /> : <Copy aria-hidden="true" />}
              {copiedKey ? "Copied" : "Copy Key"}
            </Button>
          </div>
        </Section>
      )}

      <Section flush title="Active keys" description={loading ? undefined : `${keys.length} ${keys.length === 1 ? "key" : "keys"}`}>
        {showModal && (
          <form onSubmit={handleCreate} className="border-t border-line px-5 py-4">
            <label htmlFor="api-key-name" className="text-[12.5px] font-medium text-ink-2">Key name</label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <Input
                id="api-key-name"
                placeholder="e.g. Zapier, Mobile App"
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="min-w-[200px] flex-1"
                autoFocus
              />
              <Button type="submit" size="sm" disabled={creating}>
                {creating ? "Creating…" : "Create Key"}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowModal(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}

        {loading ? (
          <div className="border-t border-line">
            {[0, 1].map((i) => (
              <div key={i} className="flex h-14 items-center gap-3 border-b border-line px-5 last:border-0">
                <div className="h-3 w-40 animate-pulse rounded bg-surface-3" />
                <div className="ml-auto h-3 w-16 animate-pulse rounded bg-surface-3" />
              </div>
            ))}
            <span className="sr-only">Loading API keys…</span>
          </div>
        ) : keys.length === 0 ? (
          <div className="border-t border-line">
            <EmptyState
              compact
              icon={Key}
              title="No API keys yet"
              body="Create a key to connect Zapier, your own scripts or another app."
              action={!showModal && <Button size="sm" variant="outline" onClick={() => setShowModal(true)}><Plus aria-hidden="true" /> Create Key</Button>}
            />
          </div>
        ) : (
          <table className="w-full border-t border-line text-left">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="px-5 py-2 text-[12px] font-medium text-ink-3">Name</th>
                <th scope="col" className="hidden px-3 py-2 text-[12px] font-medium text-ink-3 sm:table-cell">Key</th>
                <th scope="col" className="hidden px-3 py-2 text-[12px] font-medium text-ink-3 sm:table-cell">Created</th>
                <th scope="col" className="px-5 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} className="h-11 border-b border-line last:border-0 hover:bg-surface-2">
                  <td className="px-5 text-[13px] font-medium text-ink">
                    <span className="block max-w-[220px] truncate">{k.name}</span>
                  </td>
                  <td className="hidden px-3 font-mono text-[12px] text-ink-3 sm:table-cell">
                    {k.prefix || "nnt_live_••••"}••••{k.last4 || ""}
                  </td>
                  <td className="hidden px-3 text-[12.5px] tabular-nums text-ink-3 sm:table-cell">
                    {k.created_at ? new Date(k.created_at).toLocaleDateString() : "—"}
                  </td>
                  <td className="px-5 text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-red-300 hover:bg-red-500/10 hover:text-red-200"
                      onClick={() => handleRevoke(k.id)}
                      aria-label={`Revoke ${k.name}`}
                    >
                      <Trash2 aria-hidden="true" />
                      Revoke
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <ApiDocsPanel />
    </Page>
  );
}

/* ---- Audit Logs ---- */
/** Every sub-account's audit log plus the agency's own events, with a sub-account filter (owner / platform admins). */
function AuditLogs({ agencyId, timeZone }) {
  return (
    <Page width="wide">
      {agencyId ? (
        <AuditLogsView scope="agency" agencyId={agencyId} timeZone={timeZone} description="Who did what across your agency and all of its sub-accounts: records, settings, team, billing and sign-ins." />
      ) : (
        <>
          <PageHeader title="Audit Logs" description="Who did what across your agency and all of its sub-accounts." />
          <Section><EmptyState icon={ScrollText} title="No agency selected" body="Pick an agency from the agency switcher to see its audit log." /></Section>
        </>
      )}
    </Page>
  );
}
