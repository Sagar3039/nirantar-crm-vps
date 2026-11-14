import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import { SETTINGS_TAB_FEATURE } from "@/lib/planAccess";
import { useState, useEffect } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { ArrowLeft } from "lucide-react";
import { Mail, Bell, Workflow, Zap, Link2, HandCoins,
  Menu, Key, Scale, HardDrive, Camera, User as UserIcon,
  Globe, Trash2, Copy, Check, Plus, ScrollText
} from "lucide-react";
import { bill, agencyTarget } from "@/lib/billingApi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";
import AgencyPhoneIntegration from "@/components/settings/AgencyPhoneIntegration";
import EmailServicesSettings from "@/components/settings/EmailServicesSettings";
import AgencyCompanySettings from "@/components/settings/AgencyCompanySettings";
import EmailSynchronizationSection from "@/components/settings/EmailSynchronizationSection";
import { auth, db } from "@/lib/firebase";
import { doc, setDoc, getDoc } from "firebase/firestore";
import { updateProfile, updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { toast } from "sonner";
import Team from "@/pages/Team";
import AgencyBilling from "@/components/billing/AgencyBilling";
import StripeConnectPanel from "@/components/billing/StripeConnectPanel";
import { confirmAction } from "@/components/app/confirm";

const navItems = [
  { id: "my-profile", label: "My Profile" },
  { id: "company", label: "Company" },
  { id: "team", label: "Team" },
  { id: "billing", label: "Billing" },
  { id: "phone", label: "Phone Integration" },
  { id: "email-services", label: "Email Services" },
  { id: "system-emails", label: "System Emails" },
  { id: "announcements", label: "Announcements", badge: "New" },
  { id: "workflow-premium", label: "Workflow Premium Features" },
  { id: "workflow-ai", label: "External AI Models" },
  { id: "domain-purchase", label: "Domain Purchase" },
  { id: "private-integrations", label: "Private Integrations" },
  { id: "affiliates", label: "Affiliates" },
  { id: "custom-menu", label: "Custom Menu Links" },
  { id: "stripe", label: "Stripe" },
  { id: "api-keys", label: "API Keys" },
  { id: "compliance", label: "Compliance" },
  { id: "labs", label: "Labs" },
  { id: "audit-logs", label: "Audit Logs" },
  { id: "media-storage", label: "Media Storage Usage" },
];

/** Quiet grouped navigation, like Linear's settings. Every id in navItems appears in exactly one group. */
const NAV_GROUPS = [
  { label: "Account", ids: ["my-profile"] },
  { label: "Agency", ids: ["company", "team", "billing", "stripe", "affiliates"] },
  { label: "Communication", ids: ["phone", "email-services", "system-emails", "announcements"] },
  { label: "Automation", ids: ["workflow-premium", "workflow-ai"] },
  { label: "Developers", ids: ["api-keys", "private-integrations", "custom-menu", "domain-purchase"] },
  { label: "Security & Data", ids: ["compliance", "audit-logs", "media-storage", "labs"] },
];

export default function Settings() {
  const ent = useEntitlements();
  const { user, logout, refreshUserProfile, activeAgencyId, clearMustChangePassword } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const tabParam = searchParams.get("tab");
  const visibleNav = navItems.filter((n) => {
    const rule = SETTINGS_TAB_FEATURE[n.id];
    return !rule || (ent.ready && ent.hasFeature(rule.feature));
  });
  const initialTab = (tabParam && navItems.some((n) => n.id === tabParam)) ? tabParam : "my-profile";
  const [active, setActive] = useState(initialTab);
  const gatedRule = SETTINGS_TAB_FEATURE[active];
  const tabGated = Boolean(gatedRule && ent.ready && !ent.hasFeature(gatedRule.feature));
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
    .map((g) => ({ ...g, items: g.ids.map((id) => visibleNav.find((n) => n.id === id)).filter(Boolean) }))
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
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleTabSelect(item.id)}
                        aria-current={isActive ? "page" : undefined}
                        className={cn(
                          "flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2 text-[13px] transition-colors",
                          isActive
                            ? "bg-surface-3 font-medium text-ink"
                            : "text-ink-3 hover:bg-surface-2 hover:text-ink-2"
                        )}
                      >
                        <span className="truncate">{item.label}</span>
                        {item.badge && <StatusPill tone="blue" dot={false} className="px-1.5 py-0 text-[10.5px]">{item.badge}</StatusPill>}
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
                {g.items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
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
          {tabKey === "system-emails" && <Placeholder title="System Emails" desc="Customise the automated emails Nirantar sends for your agency." icon={Mail} />}
          {tabKey === "announcements" && <Placeholder title="Announcements" desc="Send announcements to your team and clients." icon={Bell} />}
          {tabKey === "workflow-premium" && <Placeholder title="Workflow Premium Features" desc="Turn on advanced workflow actions and triggers." icon={Workflow} />}
          {tabKey === "workflow-ai" && <Placeholder title="External AI Models" desc="Connect OpenAI, Anthropic and other AI providers to your workflows." icon={Zap} />}
          {tabKey === "domain-purchase" && <Placeholder title="Domain Purchase" desc="Search for and register custom domains." icon={Globe} />}
          {tabKey === "private-integrations" && <Placeholder title="Private Integrations" desc="Manage private OAuth apps and webhooks." icon={Link2} />}
          {tabKey === "affiliates" && <Placeholder title="Affiliates" desc="Set up your affiliate program." icon={HandCoins} />}
          {tabKey === "custom-menu" && <Placeholder title="Custom Menu Links" desc="Add your own links to the sidebar." icon={Menu} />}
          {tabKey === "stripe" && <StripeConnectPanel />}
          {tabKey === "api-keys" && <APIKeys />}
          {tabKey === "compliance" && <Placeholder title="Compliance" desc="HIPAA, GDPR and other compliance settings." icon={Scale} />}
          {tabKey === "labs" && <Labs />}
          {tabKey === "audit-logs" && <AuditLogs />}
          {tabKey === "media-storage" && <Placeholder title="Media Storage Usage" desc="See and manage how much media storage you use." icon={HardDrive} />}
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

function Placeholder({ title, desc, icon: Icon }) {
  return (
    <Page width="narrow">
      <PageHeader title={title} description={desc} />
      <Section>
        <EmptyState
          icon={Icon}
          title="Nothing to set up yet"
          body={`${title} settings are not available yet. They will appear here when they are ready.`}
        />
      </Section>
    </Page>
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
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    if (user) {
      const parts = (user.full_name || user.displayName || "").trim().split(" ");
      const fName = parts[0] || "";
      const lName = parts.slice(1).join(" ") || "";
      setFormData(prev => ({
        ...prev,
        first_name: fName || prev.first_name || "Sagar",
        last_name: lName || prev.last_name || "K",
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

  const handleImageChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2.5 * 1024 * 1024) {
      toast.error("Choose an image smaller than 2.5 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setFormData(prev => ({ ...prev, photoURL: reader.result }));
    };
    reader.readAsDataURL(file);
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
        await setDoc(doc(db, "Users", auth.currentUser.uid), {
          first_name: formData.first_name,
          last_name: formData.last_name,
          display_name: displayName,
          // email / phone are sign-in identities: they come from a verified sign-in, not this form.
          extension: formData.extension,
          language: formData.language,
          photoURL: formData.photoURL,
          updated_at: new Date().toISOString()
        }, { merge: true });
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

  const handleSignOutEverywhere = async () => {
    try {
      toast.info("Signing out of all sessions…");
      if (logout) {
        await logout();
      }
    } catch {
      toast.error("Could not sign out. Try again.");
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
            <FieldRow label="Photo" description="Square image, 512×512 px recommended, up to 2.5 MB.">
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
                  Upload Photo
                  <input id="avatar-upload" type="file" accept="image/*" onChange={handleImageChange} className="sr-only" />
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

            <FieldRow label="Email" htmlFor="profile-email" description="Your sign-in email. Ask an administrator to change it.">
              <Input
                id="profile-email"
                value={formData.email}
                readOnly
                type="email"
                name="email"
                autoComplete="email"
                spellCheck={false}
                className="bg-surface-2 text-ink-3"
              />
            </FieldRow>

            <FieldRow label="Phone" htmlFor="profile-phone" description="Set when you verify a number by SMS.">
              <Input
                id="profile-phone"
                type="tel"
                value={formData.phone || ""}
                readOnly
                placeholder="Not verified"
                className="bg-surface-2 text-ink-3"
              />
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

            <FieldRow label="Language" htmlFor="profile-language" description="The language Nirantar uses for you.">
              <select
                id="profile-language"
                value={formData.language}
                onChange={e => setFormData(p => ({ ...p, language: e.target.value }))}
                className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink transition-colors hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 sm:max-w-[260px]"
              >
                <option value="en">English</option>
                <option value="en-US">English (United States)</option>
                <option value="en-GB">English (UK)</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="de">German</option>
                <option value="it">Italian</option>
                <option value="hi">Hindi</option>
              </select>
            </FieldRow>
          </div>
          <SectionFooter hint="Email and phone change only through a verified sign-in.">
            <Button type="submit" size="sm" disabled={savingProfile}>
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
          <SectionFooter>
            <Button type="submit" size="sm" disabled={savingPassword}>
              {savingPassword ? "Changing…" : "Change Password"}
            </Button>
          </SectionFooter>
        </form>
      </Section>

      {/* Security */}
      <Section flush title="Security">
        <div className="divide-y divide-line border-t border-line">
          <FieldRow label="Two-factor authentication" description="Authenticator-app codes are not available yet. You can still sign in with a phone code.">
            <div className="flex items-center justify-between gap-3 sm:justify-end">
              <StatusPill>Coming soon</StatusPill>
              <Button type="button" variant="outline" size="sm" disabled>Set Up 2FA</Button>
            </div>
          </FieldRow>
          <FieldRow label="Sign out everywhere" description="Ends every session on every device, including this one.">
            <div className="flex sm:justify-end">
              <Button type="button" variant="outline" size="sm" onClick={handleSignOutEverywhere}>
                Sign Out Everywhere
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

  const loadKeys = async () => {
    try {
      setLoading(true);
      const res = await bill(target, "api_keys_list");
      setKeys(res.keys || []);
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
      const res = await bill(target, "api_keys_create", { name: name.trim() });
      setNewKey(res.key);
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
      await bill(target, "api_keys_revoke", { keyId });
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
        description="Keys let other apps act on your agency. Keep them secret and revoke any you no longer use."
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
    </Page>
  );
}

/* ---- Labs ---- */
function Labs() {
  const features = [
    { name: "New Conversation UI", desc: "Try the new conversation interface.", enabled: false },
    { name: "AI Writing Assistant", desc: "Get AI suggestions while you write.", enabled: true },
    { name: "Advanced Analytics", desc: "Preview the beta analytics dashboard.", enabled: false },
    { name: "Smart Scheduling", desc: "Let AI suggest appointment times.", enabled: true },
  ];
  return (
    <Page width="narrow">
      <PageHeader title="Labs" description="Try experimental features before they are released. They may change or go away." />
      <Section flush title="Experiments">
        <ul className="divide-y divide-line border-t border-line">
          {features.map((f) => {
            const id = `lab-${f.name.toLowerCase().replace(/\s+/g, "-")}`;
            return (
              <li key={f.name} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="min-w-0">
                  <label htmlFor={id} className="text-[13px] font-medium text-ink">{f.name}</label>
                  <p className="mt-0.5 text-[12.5px] text-ink-3">{f.desc}</p>
                </div>
                <Switch id={id} defaultChecked={f.enabled} />
              </li>
            );
          })}
        </ul>
      </Section>
    </Page>
  );
}

/* ---- Audit Logs ---- */
function AuditLogs() {
  const logs = [
    { action: "User login", user: "admin@agency.com", time: "2 min ago", type: "auth" },
    { action: "Sub-account created", user: "admin@agency.com", time: "1 hour ago", type: "create" },
    { action: "API key generated", user: "admin@agency.com", time: "3 hours ago", type: "security" },
    { action: "Team member invited", user: "admin@agency.com", time: "1 day ago", type: "team" },
    { action: "Billing plan updated", user: "admin@agency.com", time: "2 days ago", type: "billing" },
  ];
  const typeTone = { auth: "neutral", create: "green", security: "amber", team: "neutral", billing: "blue" };
  return (
    <Page width="narrow">
      <PageHeader title="Audit Logs" description="Who changed what in your agency, newest first." />
      <Section flush>
        {logs.length === 0 ? (
          <EmptyState icon={ScrollText} title="No activity yet" body="Changes made by you and your team will be listed here." />
        ) : (
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">Event</th>
                <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Type</th>
                <th scope="col" className="hidden px-3 py-2.5 text-[12px] font-medium text-ink-3 sm:table-cell">User</th>
                <th scope="col" className="px-5 py-2.5 text-right text-[12px] font-medium text-ink-3">When</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log, i) => (
                <tr key={i} className="h-11 border-b border-line last:border-0 hover:bg-surface-2">
                  <td className="px-5 text-[13px] text-ink">{log.action}</td>
                  <td className="px-3"><StatusPill tone={typeTone[log.type]} dot={false} className="capitalize">{log.type}</StatusPill></td>
                  <td className="hidden px-3 text-[12.5px] text-ink-3 sm:table-cell">{log.user}</td>
                  <td className="px-5 text-right text-[12.5px] tabular-nums text-ink-3">{log.time}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </Page>
  );
}
