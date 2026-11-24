import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section, StatusPill } from "@/components/app/kit";
import { _getDoc, _updateDoc } from "@/lib/firestoreCrud";
import { toast } from "sonner";
import { Loader2, Check, Search } from "lucide-react";

const DEFAULT_MODULES = [
  { id: "automation", name: "Automation & Workflows", category: "Automation", desc: "Triggers, workflows, and multi-step automations." },
  { id: "calendars", name: "Calendars & Appointments", category: "Calendar", desc: "Online booking, calendars, and availability." },
  { id: "contacts", name: "Contacts & CRM", category: "CRM", desc: "Smart lists, tags, bulk actions, and company records." },
  { id: "conversations", name: "Conversations & Inbox", category: "Conversations", desc: "SMS, Email, WhatsApp, and internal team chat." },
  { id: "marketing", name: "Marketing & Campaigns", category: "Marketing", desc: "Social planner, email marketing, and affiliate manager." },
  { id: "opportunities", name: "Opportunities & Pipelines", category: "CRM", desc: "Deals board, sales stages, and forecasting." },
  { id: "payments", name: "Payments & Invoicing", category: "Payments", desc: "Invoices, transactions, subscriptions, and Razorpay/Stripe." },
  { id: "reporting", name: "Reporting & Dashboards", category: "Reporting", desc: "Attribution, calls, appointments, and sales analytics." },
  { id: "sites", name: "Sites, Funnels & Forms", category: "Sites", desc: "Landing pages, websites, surveys, and forms." },
  { id: "media", name: "Media Storage", category: "Media", desc: "Asset library, images, documents, and videos." },
  { id: "memberships", name: "Memberships & Courses", category: "Memberships", desc: "Client portal, courses, and digital products." },
  { id: "reputation", name: "Reputation Management", category: "Reputation", desc: "Review requests, feedback monitoring, and widgets." },
  { id: "ai_agents", name: "AI Agents & Assistants", category: "AI Agents", desc: "Conversation AI, content generation, and assistants." },
];

export default function FeaturesLimitsTab({ accountId, canEdit = true }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [userLimit, setUserLimit] = useState("");
  const [contactLimit, setContactLimit] = useState("");
  const [enabledFeatures, setEnabledFeatures] = useState(DEFAULT_MODULES.map((m) => m.id));

  useEffect(() => {
    if (!accountId) return;
    setLoading(true);
    _getDoc("SubAccount", accountId)
      .then((sub) => {
        if (sub) {
          if (sub.limits) {
            setUserLimit(sub.limits.user_limit ? String(sub.limits.user_limit) : "");
            setContactLimit(sub.limits.contact_limit ? String(sub.limits.contact_limit) : "");
          }
          if (Array.isArray(sub.enabled_features)) {
            setEnabledFeatures(sub.enabled_features);
          }
        }
      })
      .catch((e) => {
        console.warn("Failed to load sub-account features/limits:", e);
      })
      .finally(() => setLoading(false));
  }, [accountId]);

  const toggleFeature = (id) => {
    if (!canEdit) return;
    setEnabledFeatures((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const enableAll = () => {
    if (!canEdit) return;
    setEnabledFeatures(DEFAULT_MODULES.map((m) => m.id));
  };

  const disableAll = () => {
    if (!canEdit) return;
    setEnabledFeatures([]);
  };

  const handleSave = async () => {
    if (!canEdit) return;
    setSaving(true);
    try {
      const uLimit = userLimit.trim() === "" ? null : Math.max(1, parseInt(userLimit, 10) || 0);
      const cLimit = contactLimit.trim() === "" ? null : Math.max(1, parseInt(contactLimit, 10) || 0);

      await _updateDoc("SubAccount", accountId, {
        limits: {
          user_limit: uLimit,
          contact_limit: cLimit,
        },
        enabled_features: enabledFeatures,
        updated_at: new Date().toISOString(),
      });
      toast.success("Features and usage limits saved");
    } catch (e) {
      toast.error(e.message || "Failed to save features and limits");
    } finally {
      setSaving(false);
    }
  };

  const filteredModules = DEFAULT_MODULES.filter((m) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return m.name.toLowerCase().includes(q) || m.category.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q);
  });

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="w-5 h-5 animate-spin text-ink-4" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Section
        title="Usage Limits"
        description="Set the maximum users and contacts allowed in this sub-account. Leave blank for unlimited."
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label htmlFor="user-limit" className="block text-[13px] font-medium text-ink">
              User Limit
            </label>
            <p className="text-[12px] text-ink-3 mt-0.5">Maximum team members and staff allowed.</p>
            <Input
              id="user-limit"
              type="number"
              min="1"
              placeholder="Unlimited"
              value={userLimit}
              onChange={(e) => setUserLimit(e.target.value)}
              disabled={!canEdit}
              className="mt-1.5 h-9"
            />
          </div>
          <div>
            <label htmlFor="contact-limit" className="block text-[13px] font-medium text-ink">
              Contact Limit
            </label>
            <p className="text-[12px] text-ink-3 mt-0.5">Maximum contacts stored in this sub-account.</p>
            <Input
              id="contact-limit"
              type="number"
              min="1"
              placeholder="Unlimited"
              value={contactLimit}
              onChange={(e) => setContactLimit(e.target.value)}
              disabled={!canEdit}
              className="mt-1.5 h-9"
            />
          </div>
        </div>
      </Section>

      <Section
        title={`Features & Modules (${enabledFeatures.length}/${DEFAULT_MODULES.length} enabled)`}
        description="Control which modules and tools this sub-account has access to."
      >
        <div className="space-y-4 pt-2">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-ink-4" aria-hidden="true" />
              <Input
                placeholder="Search features…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 pl-8 text-[13px]"
              />
            </div>
            {canEdit && (
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={enableAll}>
                  Enable All
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={disableAll}>
                  Disable All
                </Button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            {filteredModules.map((mod) => {
              const isEnabled = enabledFeatures.includes(mod.id);
              return (
                <div
                  key={mod.id}
                  onClick={() => toggleFeature(mod.id)}
                  className={`flex items-start justify-between gap-3 p-3.5 rounded-lg border transition-colors ${
                    isEnabled
                      ? "border-primary/40 bg-primary/[0.04]"
                      : "border-line bg-surface-1 opacity-70"
                  } ${canEdit ? "cursor-pointer hover:border-line-2" : ""}`}
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-medium text-ink">{mod.name}</span>
                      <StatusPill tone={isEnabled ? "green" : "neutral"} dot={false}>
                        {mod.category}
                      </StatusPill>
                    </div>
                    <p className="text-[12px] text-ink-3 leading-snug">{mod.desc}</p>
                  </div>
                  <div
                    className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                      isEnabled
                        ? "bg-primary border-primary text-white"
                        : "border-line-2 bg-surface-2"
                    }`}
                  >
                    {isEnabled && <Check className="w-3.5 h-3.5 stroke-[2.5]" aria-hidden="true" />}
                  </div>
                </div>
              );
            })}
          </div>

          {canEdit && (
            <div className="flex justify-end pt-3 border-t border-line">
              <Button onClick={handleSave} disabled={saving} size="sm">
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" aria-hidden="true" />}
                Save Features & Limits
              </Button>
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}
