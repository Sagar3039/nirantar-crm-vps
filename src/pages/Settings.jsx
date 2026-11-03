import { useEntitlements } from "@/lib/EntitlementsContext";
import UpgradeWall from "@/components/billing/UpgradeWall";
import { SETTINGS_TAB_FEATURE } from "@/lib/planAccess";
import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { LogOut, Shield, Mail, Bell, Workflow, Zap, Link2, HandCoins,
  Menu, Key, Scale, HardDrive, ChevronRight, ChevronDown, Building2, Camera, Info, User as UserIcon,
  Settings as SettingsIcon, Globe, Trash2, Copy, Check, Plus
} from "lucide-react";
import { bill, agencyTarget } from "@/lib/billingApi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import SubAccountSwitcher from "@/components/SubAccountSwitcher";
import AgencyPhoneIntegration from "@/components/settings/AgencyPhoneIntegration";
import EmailServicesSettings from "@/components/settings/EmailServicesSettings";
import AgencyCompanySettings from "@/components/settings/AgencyCompanySettings";
import EmailSynchronizationSection from "@/components/settings/EmailSynchronizationSection";
import PhoneInput from "@/components/ui/phone-input";
import { auth, db } from "@/lib/firebase";
import { doc, setDoc, getDoc } from "firebase/firestore";
import { updateProfile, updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { toast } from "sonner";
import Team from "@/pages/Team";
import AgencyBilling from "@/components/billing/AgencyBilling";
import StripeConnectPanel from "@/components/billing/StripeConnectPanel";

const navItems = [
  { id: "my-profile", label: "My Profile" },
  { id: "company", label: "Company" },
  { id: "team", label: "Team" },
  { id: "billing", label: "Billing" },
  { id: "phone", label: "Phone Integration" },
  { id: "email-services", label: "Email Services" },
  { id: "system-emails", label: "System Emails" },
  { id: "announcements", label: "Announcements", badge: "New" },
  { id: "workflow-premium", label: "Workflow - Premium Features" },
  { id: "workflow-ai", label: "Workflow - External AI Models" },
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

export default function Settings() {
  const ent = useEntitlements();
  const { user, logout, refreshUserProfile, activeAgencyId, clearMustChangePassword } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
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

  return (
    <div className="flex h-screen bg-background overflow-hidden">
      {/* Left Sidebar */}
      <aside className="w-64 flex-shrink-0 bg-[#222831] text-slate-200 border-r border-[#2d343f] flex flex-col z-30 transition-all duration-300">
        {/* Header with Title and Exit button */}
        <div className="flex items-center justify-between h-14 px-4 border-b border-[#2d343f] flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 bg-blue-600 rounded-lg flex items-center justify-center flex-shrink-0 shadow-sm">
              <SettingsIcon className="w-4 h-4 text-white" />
            </div>
            <div className="flex flex-col">
              <span className="text-sm font-bold tracking-tight text-white leading-none">Settings</span>
              <span className="text-[10px] text-slate-400 font-medium leading-none mt-1">Agency Tier</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate("/dashboard")}
            className="p-1.5 rounded-md hover:bg-[#2c323d] text-slate-400 hover:text-slate-200 transition-colors flex items-center gap-1 text-xs cursor-pointer"
            title="Back to Dashboard"
          >
            <ChevronRight className="w-4 h-4 rotate-180" />
            <span className="text-[11px] font-medium">Exit</span>
          </button>
        </div>

        {/* Sub-Account Switcher */}
        <div className="py-2.5 border-b border-[#2d343f] flex-shrink-0">
          <SubAccountSwitcher collapsed={false} />
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-0.5 custom-scrollbar">
          {visibleNav.map((item) => (
            <button
              key={item.id}
              onClick={() => handleTabSelect(item.id)}
              className={cn(
                "w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-medium transition-all group cursor-pointer",
                active === item.id
                  ? "bg-[#2c323d] text-white font-medium shadow-xs border-l-2 border-blue-500"
                  : "text-slate-400 hover:text-slate-100 hover:bg-[#2c323d]/60"
              )}
            >
              <span className="truncate">{item.label}</span>
              {item.badge && (
                <span className="text-[10px] bg-blue-500/15 text-blue-400 border border-blue-500/30 px-1.5 py-0.5 rounded-full font-semibold leading-none">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Default CRM Topbar Header */}
        <header className="h-14 bg-card border-b border-border flex items-center justify-between px-4 sm:px-6 flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground font-medium">
              <button
                type="button"
                onClick={() => navigate("/dashboard")}
                className="hover:text-foreground transition-colors cursor-pointer"
              >
                Agency
              </button>
              <span>/</span>
              <span className="text-foreground font-semibold">
                Settings &bull; {navItems.find(n => n.id === active)?.label || "My Profile"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              className="relative p-2 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-blue-600 rounded-full ring-2 ring-card" />
            </button>

            {user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex items-center gap-2 pl-1.5 py-1 px-2 rounded-lg hover:bg-muted/80 cursor-pointer group outline-none transition-colors"
                  >
                    <div className="w-7 h-7 bg-blue-600 rounded-full flex items-center justify-center text-xs font-bold text-white shadow-xs uppercase">
                      {user.full_name?.[0] || user.email?.[0] || "A"}
                    </div>
                    <div className="hidden lg:block text-left">
                      <p className="text-xs font-semibold text-foreground leading-none">{user.full_name || "Agency Admin"}</p>
                      <p className="text-[10px] text-muted-foreground capitalize mt-0.5">{user.role || "Admin"}</p>
                    </div>
                    <ChevronDown className="w-3 h-3 text-muted-foreground group-hover:text-foreground transition-colors" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-xl">
                  <DropdownMenuLabel className="font-normal px-2 py-1.5">
                    <div className="flex flex-col space-y-0.5">
                      <p className="text-xs font-bold text-foreground truncate">{user.full_name || "Agency Admin"}</p>
                      <p className="text-[11px] text-muted-foreground truncate">{user.email}</p>
                      <div className="pt-1">
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded capitalize">
                          <Shield className="w-2.5 h-2.5" />
                          {user.role || "Admin"}
                        </span>
                      </div>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => navigate("/dashboard")}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-lg"
                  >
                    <Building2 className="w-3.5 h-3.5 text-muted-foreground" />
                    <span>Agency Dashboard</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => logout()}
                    onClick={() => logout()}
                    className="cursor-pointer text-xs flex items-center gap-2 py-2 rounded-lg text-red-600 focus:text-red-600 focus:bg-red-50 dark:focus:bg-red-950/50 font-semibold"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Log Out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>
        {/* Page Content */}
        <div className="flex-1 overflow-y-auto p-6 lg:p-8 bg-[#f8fafc]">
          {tabGated && <UpgradeWall featureKey={gatedRule.feature} title={gatedRule.label} />}
          {tabKey === "my-profile" && <MyProfile user={user} refreshUserProfile={refreshUserProfile} logout={logout} />}
          {tabKey === "company" && <AgencyCompanySettings user={user} activeAgencyId={activeAgencyId} />}
          {tabKey === "team" && <TeamSettings />}
          {tabKey === "billing" && <AgencyBilling />}
          {tabKey === "phone" && <AgencyPhoneIntegration />}
          {tabKey === "email-services" && <EmailServicesSettings />}
          {tabKey === "system-emails" && <Placeholder title="System Emails" desc="Customize automated system email templates" icon={Mail} />}
          {tabKey === "announcements" && <Placeholder title="Announcements" desc="Send announcements to your team and clients" icon={Bell} />}
          {tabKey === "workflow-premium" && <Placeholder title="Workflow - Premium Features" desc="Unlock advanced workflow capabilities" icon={Workflow} />}
          {tabKey === "workflow-ai" && <Placeholder title="Workflow - External AI Models" desc="Connect OpenAI, Anthropic, and other AI providers" icon={Zap} />}
          {tabKey === "domain-purchase" && <Placeholder title="Domain Purchase" desc="Search and register custom domains" icon={Globe} />}
          {tabKey === "private-integrations" && <Placeholder title="Private Integrations" desc="Manage private OAuth apps and webhooks" icon={Link2} />}
          {tabKey === "affiliates" && <Placeholder title="Affiliates" desc="Configure your affiliate program settings" icon={HandCoins} />}
          {tabKey === "custom-menu" && <Placeholder title="Custom Menu Links" desc="Add custom links to the sidebar navigation" icon={Menu} />}
          {tabKey === "stripe" && <StripeConnectPanel />}
          {tabKey === "api-keys" && <APIKeys />}
          {tabKey === "compliance" && <Placeholder title="Compliance" desc="HIPAA, GDPR, and other compliance settings" icon={Scale} />}
          {tabKey === "labs" && <Labs />}
          {tabKey === "audit-logs" && <AuditLogs />}
          {tabKey === "media-storage" && <Placeholder title="Media Storage Usage" desc="View and manage your media storage" icon={HardDrive} />}
        </div>
      </div>
    </div>
  );
}

/* ---- Shared Section Header ---- */
function SectionHeader({ title, desc }) {
  return (
    <div className="mb-6">
      <h1 className="text-xl font-bold text-slate-900 tracking-tight">{title}</h1>
      {desc && <p className="text-xs text-slate-500 mt-0.5">{desc}</p>}
    </div>
  );
}

function Card({ children, className }) {
  return <div className={cn("bg-white border border-slate-200 rounded-xl p-6 shadow-xs", className)}>{children}</div>;
}

function Placeholder({ title, desc, icon: Icon }) {
  return (
    <div>
      <SectionHeader title={title} desc={desc} />
      <Card>
        <div className="text-center py-16 text-slate-400">
          <Icon className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-semibold text-slate-800">{title}</p>
          <p className="text-xs mt-1">Configuration options will appear here.</p>
        </div>
      </Card>
    </div>
  );
}

/* ---- My Profile (Matches Screenshot) ---- */
function MyProfile({ user, refreshUserProfile, logout }) {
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
            phone: d.phone || prev.phone,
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
      toast.error("Image file must be less than 2.5 MB");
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
          email: formData.email,
          phone: formData.phone,
          extension: formData.extension,
          language: formData.language,
          photoURL: formData.photoURL,
          updated_at: new Date().toISOString()
        }, { merge: true });
      }
      if (refreshUserProfile) {
        await refreshUserProfile();
      }
      toast.success("Profile updated successfully");
    } catch (err) {
      console.error("Profile update error:", err);
      toast.error(err.message || "Failed to update profile");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUpdatePassword = async (e) => {
    e?.preventDefault();
    if (!passwords.current) {
      toast.error("Please enter your current password");
      return;
    }
    if (!passwords.password) {
      toast.error("Please enter a new password");
      return;
    }
    if (passwords.password.length < 6) {
      toast.error("New password must be at least 6 characters");
      return;
    }
    if (passwords.password !== passwords.confirm) {
      toast.error("New password and confirm password do not match");
      return;
    }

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
        toast.success("Password updated successfully");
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
      setSavingPassword(false);
    }
  };

  const handleSignOutEverywhere = async () => {
    try {
      toast.info("Signing out of all sessions...");
      if (logout) {
        await logout();
      }
    } catch {
      toast.error("Failed to sign out");
    }
  };

  return (
    <div className="space-y-6">
      {/* Email Synchronization (Gmail / Outlook OAuth 2.0) */}
      <EmailSynchronizationSection currentUserEmail={formData.email || user?.email} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left Column: Personal Data */}
        <Card className="p-6">
          <h2 className="text-base font-bold text-slate-900 mb-6">Personal Data</h2>

          {/* Profile Image Row */}
          <div className="flex items-center gap-5 mb-6">
            <div className="relative">
              <div className="w-24 h-24 rounded-full border-2 border-slate-900 flex items-center justify-center bg-white text-slate-700 overflow-hidden shadow-xs">
                {formData.photoURL ? (
                  <img src={formData.photoURL} alt="Profile" className="w-full h-full object-cover" />
                ) : (
                  <UserIcon className="w-12 h-12 text-slate-700 stroke-[1.5]" />
                )}
              </div>
              <label
                htmlFor="avatar-upload"
                className="absolute -bottom-1 -right-1 w-7 h-7 bg-white border border-slate-300 rounded-full flex items-center justify-center cursor-pointer shadow-xs hover:bg-slate-50 transition-colors"
                title="Upload profile picture"
              >
                <Camera className="w-3.5 h-3.5 text-slate-700" />
                <input
                  id="avatar-upload"
                  type="file"
                  accept="image/*"
                  onChange={handleImageChange}
                  className="hidden"
                />
              </label>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Profile Image</h3>
              <p className="text-xs text-slate-500 mt-0.5">The proposed size is 512*512 px no bigger than 2.5 MB</p>
            </div>
          </div>

          <form onSubmit={handleUpdateProfile} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  First Name <span className="text-red-500">*</span>
                </Label>
                <Input
                  value={formData.first_name}
                  onChange={e => setFormData(p => ({ ...p, first_name: e.target.value }))}
                  required
                  placeholder="First Name"
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  Last Name <span className="text-red-500">*</span>
                </Label>
                <Input
                  value={formData.last_name}
                  onChange={e => setFormData(p => ({ ...p, last_name: e.target.value }))}
                  required
                  placeholder="Last Name"
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-1 space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  Email <span className="text-red-500">*</span>
                </Label>
                <Input
                  value={formData.email}
                  onChange={e => setFormData(p => ({ ...p, email: e.target.value }))}
                  required
                  type="email"
                  placeholder="name@example.com"
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
              <div className="sm:col-span-1 space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Phone</Label>
                <PhoneInput
                  value={formData.phone}
                  onChange={e => setFormData(p => ({ ...p, phone: e.target.value }))}
                  placeholder="Phone"
                />
              </div>
              <div className="sm:col-span-1 space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">Extension</Label>
                <Input
                  value={formData.extension}
                  onChange={e => setFormData(p => ({ ...p, extension: e.target.value }))}
                  placeholder="Extension"
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
            </div>

            <div className="pt-2">
              <Label className="text-xs font-semibold text-slate-700 mb-1.5 block">
                Platform Language
              </Label>
              <select
                value={formData.language}
                onChange={e => setFormData(p => ({ ...p, language: e.target.value }))}
                className="w-full sm:w-64 h-10 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="en">en</option>
                <option value="en-US">English (United States)</option>
                <option value="en-GB">English (UK)</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="de">German</option>
                <option value="it">Italian</option>
                <option value="hi">Hindi</option>
              </select>
            </div>

            <div className="flex justify-end pt-4">
              <Button
                type="submit"
                disabled={savingProfile}
                className="bg-[#4f80ff] hover:bg-[#3b6fe8] text-white text-xs font-semibold px-5 py-2 rounded-lg shadow-xs transition-colors"
              >
                {savingProfile ? "Updating..." : "Update Profile"}
              </Button>
            </div>
          </form>
        </Card>

        {/* Right Column: Change Password, Sign Out Everywhere, 2FA */}
        <div className="space-y-6">
          {/* 1. Change Password */}
          <Card className="p-6">
            <h2 className="text-base font-bold text-slate-900 mb-4">Change Password</h2>
            <form onSubmit={handleUpdatePassword} className="space-y-3.5">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  Current Password <span className="text-red-500">*</span>
                </Label>
                <Input
                  type="password"
                  placeholder="Current Password"
                  value={passwords.current}
                  onChange={e => setPasswords(p => ({ ...p, current: e.target.value }))}
                  required
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  Password <span className="text-red-500">*</span>
                </Label>
                <Input
                  type="password"
                  placeholder="Password"
                  value={passwords.password}
                  onChange={e => setPasswords(p => ({ ...p, password: e.target.value }))}
                  required
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  Confirm Password <span className="text-red-500">*</span>
                </Label>
                <Input
                  type="password"
                  placeholder="Confirm Password"
                  value={passwords.confirm}
                  onChange={e => setPasswords(p => ({ ...p, confirm: e.target.value }))}
                  required
                  className="h-10 text-xs rounded-lg border-slate-200"
                />
              </div>
              <div className="flex justify-end pt-2">
                <Button
                  type="submit"
                  disabled={savingPassword}
                  className="bg-[#4f80ff] hover:bg-[#3b6fe8] text-white text-xs font-semibold px-5 py-2 rounded-lg shadow-xs transition-colors"
                >
                  {savingPassword ? "Updating..." : "Update Password"}
                </Button>
              </div>
            </form>
          </Card>

          {/* 2. Sign Out Everywhere */}
          <Card className="p-6">
            <h2 className="text-base font-bold text-slate-900 mb-1">Sign Out Everywhere</h2>
            <p className="text-xs text-slate-500 mb-4">
              This will sign you out of all devices and sessions, including this one.
            </p>
            <div className="flex justify-end">
              <Button
                type="button"
                onClick={handleSignOutEverywhere}
                className="bg-[#1e66f5] hover:bg-[#1554cd] text-white text-xs font-semibold px-5 py-2 rounded-lg shadow-xs transition-colors"
              >
                Sign Out Everywhere
              </Button>
            </div>
          </Card>

          {/* 3. Two-factor Authentication (2FA) */}
          <Card className="p-6">
            <div className="flex items-center gap-1.5 mb-2">
              <h2 className="text-base font-bold text-slate-900">Two-factor Authentication (2FA) App</h2>
              <Info className="w-4 h-4 text-slate-400" />
            </div>
            <p className="text-xs text-slate-500 leading-relaxed mb-4">
              Authenticator-app setup is temporarily unavailable. Phone OTP remains available for sign-in while server-side TOTP enrollment and verification are completed.
            </p>
            <Button type="button" variant="outline" disabled className="text-xs font-semibold rounded-lg h-9">
              Coming soon
            </Button>
          </Card>
        </div>
      </div>
    </div>
  );
}



/* ---- Team ---- */
function TeamSettings() {
  return <Team inSettings={true} />;
}

/* ---- Billing ---- */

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
    if (!name.trim()) return toast.error("Key name is required.");
    try {
      setCreating(true);
      const res = await bill(target, "api_keys_create", { name: name.trim() });
      setNewKey(res.key);
      setName("");
      toast.success("API Key generated successfully! Please copy it now.");
      loadKeys();
    } catch (err) {
      toast.error(err.message || "Failed to create API key.");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (keyId) => {
    if (!window.confirm("Are you sure you want to revoke this API key? This action cannot be undone.")) return;
    try {
      await bill(target, "api_keys_revoke", { keyId });
      toast.success("API Key revoked.");
      loadKeys();
    } catch (err) {
      toast.error(err.message || "Failed to revoke API key.");
    }
  };

  return (
    <div>
      <SectionHeader title="API Keys" desc="Manage API keys for third-party integrations" />
      <Card>
        <div className="flex items-center justify-between mb-4">
          <p className="text-sm text-muted-foreground">Your API keys carry many privileges. Keep them secret!</p>
          <Button onClick={() => setShowModal(true)} className="rounded-xl gap-2">
            <Plus className="w-4 h-4" /> Generate Key
          </Button>
        </div>

        {newKey && (
          <div className="mb-4 p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                Newly Generated Key (won't be shown again)
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs gap-1"
                onClick={() => {
                  navigator.clipboard.writeText(newKey);
                  setCopiedKey(true);
                  toast.success("Copied to clipboard");
                  setTimeout(() => setCopiedKey(false), 2000);
                }}
              >
                {copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey ? "Copied" : "Copy"}
              </Button>
            </div>
            <code className="block text-xs font-mono break-all bg-background/80 p-2 rounded border border-border">
              {newKey}
            </code>
          </div>
        )}

        {showModal && (
          <form onSubmit={handleCreate} className="mb-4 p-4 rounded-xl border border-border bg-muted/40 space-y-3">
            <Label className="text-xs font-semibold">API Key Name</Label>
            <div className="flex items-center gap-2">
              <Input
                placeholder="e.g. Zapier Integration, Mobile App"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-9 text-xs"
                autoFocus
              />
              <Button type="submit" disabled={creating} size="sm" className="h-9 text-xs">
                {creating ? "Creating..." : "Save"}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-9 text-xs" onClick={() => setShowModal(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}

        {loading ? (
          <p className="text-xs text-muted-foreground py-4 text-center">Loading API keys...</p>
        ) : keys.length === 0 ? (
          <div className="text-center py-6 text-muted-foreground">
            <Key className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <p className="text-xs">No active API keys found. Generate one to connect external tools.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {keys.map((k) => (
              <div key={k.id} className="p-3 bg-muted rounded-xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Key className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground truncate">{k.name}</p>
                    <code className="text-[11px] text-muted-foreground font-mono">
                      {k.prefix || "nnt_live_••••"}••••{k.last4 || ""}
                    </code>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-muted-foreground hidden sm:inline">
                    {k.created_at ? new Date(k.created_at).toLocaleDateString() : ""}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs text-red-500 hover:text-red-700 hover:bg-red-500/10 rounded-lg gap-1"
                    onClick={() => handleRevoke(k.id)}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

/* ---- Labs ---- */
function Labs() {
  const features = [
    { name: "New Conversation UI", desc: "Try the new conversation interface", enabled: false },
    { name: "AI Writing Assistant", desc: "AI-powered writing suggestions", enabled: true },
    { name: "Advanced Analytics", desc: "Beta analytics dashboard", enabled: false },
    { name: "Smart Scheduling", desc: "AI-powered appointment scheduling", enabled: true },
  ];
  return (
    <div>
      <SectionHeader title="Labs" desc="Enable experimental features before they go live" />
      <Card>
        <div className="space-y-4">
          {features.map(f => (
            <div key={f.name} className="flex items-center justify-between py-3 border-b border-border last:border-0">
              <div>
                <p className="text-sm font-medium">{f.name}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{f.desc}</p>
              </div>
              <Switch defaultChecked={f.enabled} />
            </div>
          ))}
        </div>
      </Card>
    </div>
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
  const typeColors = { auth: "bg-blue-100 text-blue-700", create: "bg-green-100 text-green-700", security: "bg-orange-100 text-orange-700", team: "bg-purple-100 text-purple-700", billing: "bg-yellow-100 text-yellow-700" };
  return (
    <div>
      <SectionHeader title="Audit Logs" desc="Track all activity and changes in your agency" />
      <Card>
        <div className="space-y-2">
          {logs.map((log, i) => (
            <div key={i} className="flex items-center gap-3 p-3 bg-muted rounded-xl">
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${typeColors[log.type]}`}>{log.type}</span>
              <p className="text-sm flex-1">{log.action}</p>
              <p className="text-xs text-muted-foreground">{log.user}</p>
              <p className="text-xs text-muted-foreground">{log.time}</p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}