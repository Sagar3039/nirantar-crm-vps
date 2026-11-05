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
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { updatePassword, reauthenticateWithCredential, EmailAuthProvider } from "firebase/auth";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { GitBranch, Calendar,
  MessageCircle, Lock, Activity, Palette,
  Boxes, Target, Globe, Headphones,
  KeyRound, Eye, EyeOff, ShieldCheck, AlertCircle, CheckCircle2, Shield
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

function SectionHeader({ title, desc }) {
  return (
    <div className="mb-6">
      <h1 className="text-xl font-bold">{title}</h1>
      {desc && <p className="text-sm text-muted-foreground mt-1">{desc}</p>}
    </div>
  );
}

function Card({ children, className }) {
  return <div className={cn("bg-card border border-border rounded-2xl p-6", className)}>{children}</div>;
}

function Placeholder({ title, desc, icon: Icon }) {
  return (
    <div>
      <SectionHeader title={title} desc={desc} />
      <Card>
        <div className="text-center py-16 text-muted-foreground">
          <Icon className="w-10 h-10 mx-auto mb-3 opacity-20" />
          <p className="font-medium text-foreground">{title}</p>
          <p className="text-sm mt-1">Configuration options will appear here.</p>
        </div>
      </Card>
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
    <div>
      <SectionHeader title="Audit Logs" desc="Recent activity in this sub-account (Last 50)" />
      <Card>
        <div className="space-y-4 max-h-[600px] overflow-y-auto">
          {logs.length === 0 ? <p className="text-sm text-muted-foreground">No activity found.</p> : null}
          {logs.map(log => (
            <div key={log.id} className="flex justify-between items-start pb-4 border-b last:border-0 last:pb-0">
              <div>
                <p className="text-sm font-medium">{log.title || "Activity"}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{log.type} • {log.contact_name || log.owner_email}</p>
                {log.description && <p className="text-xs mt-1 text-gray-600">{log.description}</p>}
              </div>
              <span className="text-xs text-muted-foreground">{new Date(log.created_date).toLocaleString()}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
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

  if (loading) return <p className="text-sm text-muted-foreground p-6">Loading...</p>;

  return (
    <div>
      <SectionHeader title="Labs" desc="Enable experimental features for this account" />
      <Card>
        <div className="space-y-4">
          {features.map(f => (
            <div key={f.id} className="flex items-center justify-between py-3 border-b border-border last:border-0">
              <div>
                <p className="text-sm font-medium">{f.name}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{f.desc}</p>
              </div>
              <Switch checked={!!labsFeatures[f.id]} onCheckedChange={() => toggle(f.id)} />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function AccessDeniedSection({ message }) {
  return (
    <Card className="max-w-md mx-auto my-12 text-center p-8 border-destructive/30 bg-destructive/5">
      <Shield className="w-10 h-10 mx-auto mb-3 text-destructive" />
      <h2 className="text-base font-semibold text-foreground">Access Restricted</h2>
      <p className="text-xs text-muted-foreground mt-1.5">{message}</p>
    </Card>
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
    <div className="max-w-4xl space-y-6">
      <SectionHeader
        title="Profile & Password"
        desc="Manage your personal profile details and secure password credentials"
      />

      {user?.must_change_password && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-amber-900">
          <AlertCircle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
          <div className="text-xs">
            <p className="font-semibold text-amber-900">Password Change Recommended</p>
            <p className="text-amber-700 mt-0.5">
              Your account was created with a temporary password. Please set your personal password below.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Personal Details */}
        <Card className="p-6">
          <div className="flex items-center gap-3 mb-5 pb-3 border-b border-border">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
              {user?.name?.[0] || user?.email?.[0]?.toUpperCase() || "U"}
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">{user?.name || "User Profile"}</h2>
              <p className="text-xs text-muted-foreground">{user?.email}</p>
            </div>
          </div>

          <div className="space-y-3.5 text-xs">
            <div>
              <span className="text-muted-foreground block text-[11px] uppercase font-semibold">Account Role</span>
              <span className="inline-flex items-center gap-1.5 mt-1 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                {roleLabel}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px] uppercase font-semibold">Email</span>
              <span className="font-mono text-foreground mt-0.5 block">{user?.email || "—"}</span>
            </div>
            {user?.phone_number && (
              <div>
                <span className="text-muted-foreground block text-[11px] uppercase font-semibold">Phone</span>
                <span className="font-mono text-foreground mt-0.5 block">{user?.phone_number}</span>
              </div>
            )}
            <div>
              <span className="text-muted-foreground block text-[11px] uppercase font-semibold">Status</span>
              <span className="inline-flex items-center gap-1 text-emerald-600 font-medium mt-0.5">
                <CheckCircle2 className="w-3.5 h-3.5" /> Active
              </span>
            </div>
          </div>
        </Card>

        {/* Change Password Card */}
        <Card className="p-6">
          <div className="flex items-center gap-2 mb-4 pb-3 border-b border-border">
            <KeyRound className="w-4 h-4 text-primary" />
            <h2 className="text-sm font-bold text-foreground">Change Password</h2>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">
                Current Password <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <Input
                  type={showCurrent ? "text" : "password"}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Enter current password"
                  className="pr-9 text-xs"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent(!showCurrent)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">
                New Password <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <Input
                  type={showNew ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="pr-9 text-xs"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowNew(!showNew)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">
                Confirm New Password <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <Input
                  type={showConfirm ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="pr-9 text-xs"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm(!showConfirm)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="w-full text-xs font-semibold"
            >
              {loading ? "Updating Password..." : "Update Password"}
            </Button>
          </form>
        </Card>
      </div>

      {/* Email Sync Section */}
      <div className="mt-6">
        <EmailSynchronizationSection currentUserEmail={user?.email} />
      </div>
    </div>
  );
}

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
    <div className="p-8">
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
      {tab === "email-services" && (
        <div>
          <EmailServicesSettings subAccountId={accountId} />
        </div>
      )}
      {tab === "email-sync" && (
        <div className="max-w-4xl space-y-6">
          <EmailSynchronizationSection currentUserEmail={user?.email} />
        </div>
      )}
      {tab === "phone" && (
        <div>
          <div className="mb-6">
            <h1 className="text-xl font-bold">Phone System</h1>
            <p className="text-sm text-muted-foreground mt-1">Manage Twilio phone numbers for this account</p>
          </div>
          <SubAccountPhoneSystem />
        </div>
      )}
      {tab === "whatsapp" && <Placeholder title="WhatsApp" desc="Connect WhatsApp Business" icon={MessageCircle} />}
      {tab === "custom-fields" && <CustomFieldsManager />}
      {tab === "custom-values" && (
        <div className="flex flex-col h-full">
          <CustomValuesManager />
        </div>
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
    </div>
  );
}