import { useParams } from "react-router-dom";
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
import { captureSnapshot } from "@/utils/versionHistory";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  CreditCard, GitBranch, Calendar,
  MessageCircle, Lock, Activity, Palette, Trash2,
  Boxes, Target, Globe, Headphones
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

import { useAuth } from "@/lib/AuthContext";
import { Shield } from "lucide-react";

function AccessDeniedSection({ message }) {
  return (
    <Card className="max-w-md mx-auto my-12 text-center p-8 border-destructive/30 bg-destructive/5">
      <Shield className="w-10 h-10 mx-auto mb-3 text-destructive" />
      <h2 className="text-base font-semibold text-foreground">Access Restricted</h2>
      <p className="text-xs text-muted-foreground mt-1.5">{message}</p>
    </Card>
  );
}

export default function AccountSettings() {
  const { accountId } = useParams();
  const { user } = useAuth();
  const searchParams = new URLSearchParams(window.location.search);
  const tab = searchParams.get('tab') || 'business-profile';

  const isPlatformAdmin = user?.isPlatformAdmin === true;
  const isAgencyOwner = user?.isAgencyOwner === true || user?.role === "agency_owner";
  const isSubAccountAdmin = user?.isSubAccountAdmin === true || user?.role === "sub_account_admin";
  const isViewer = user?.isViewer === true || user?.role === "viewer";

  const canManageStaff = isPlatformAdmin || isAgencyOwner || isSubAccountAdmin;
  const canManageBilling = isPlatformAdmin || isAgencyOwner;
  const canManageAdvancedSettings = !isViewer;

  return (
    <div className="p-8">
      {tab === "business-profile" && <BusinessProfile accountId={accountId} />}
      {tab === "billing" && (
        canManageBilling ? (
          <Placeholder title="Billing" desc="Manage billing for this sub-account" icon={CreditCard} />
        ) : (
          <AccessDeniedSection message="Billing settings are restricted to Agency Owners." />
        )
      )}
      {tab === "my-staff" && (
        canManageStaff ? (
          <MyStaff accountId={accountId} />
        ) : (
          <AccessDeniedSection message="Staff management is restricted to Administrators and Agency Owners." />
        )
      )}
      {tab === "opportunities-pipelines" && <Placeholder title="Opportunities & Pipelines" desc="Manage pipelines in the CRM page instead." icon={GitBranch} />}
      {tab === "calendars" && <Placeholder title="Calendars" desc="Manage calendars in the Calendars app." icon={Calendar} />}
      {tab === "email-services" && (
        <div>
          <EmailServicesSettings subAccountId={accountId} />
        </div>
      )}
      {(tab === "email-sync" || tab === "my-profile") && (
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