import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { SkeletonCards, SkeletonForm, SkeletonInline } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Section, StatusPill } from "@/components/app/kit";
import { _getDoc, _updateDoc } from "@/lib/firestoreCrud";
import { toast } from "sonner";
import { Loader2, Check, Search } from "lucide-react";
import { useTranslation } from "@/i18n/react";

// Labels: settings:features.modules.<id>.{name,category,desc}.
const DEFAULT_MODULES = [
  { id: "automation" },
  { id: "calendars" },
  { id: "contacts" },
  { id: "conversations" },
  { id: "marketing" },
  { id: "opportunities" },
  { id: "payments" },
  { id: "reporting" },
  { id: "sites" },
  { id: "media" },
  { id: "memberships" },
  { id: "reputation" },
  { id: "ai_agents" },
];

export default function FeaturesLimitsTab({ accountId, canEdit = true }) {
  const { t } = useTranslation("settings");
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
      toast.success(t("features.saved"));
    } catch (e) {
      toast.error(e.message || t("features.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const modules = DEFAULT_MODULES.map((m) => ({
    id: m.id,
    name: t(`features.modules.${m.id}.name`),
    category: t(`features.modules.${m.id}.category`),
    desc: t(`features.modules.${m.id}.desc`),
  }));
  const filteredModules = modules.filter((m) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return m.name.toLowerCase().includes(q) || m.category.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q);
  });

  if (loading) {
    return (
      <div className="space-y-6">
        <Section title={t("features.limits_title")} description={t("features.limits_description")}>
          <SkeletonForm fields={2} cols={2} button={false} className="pt-2" />
        </Section>
        <Section title={<SkeletonInline className="w-40" />} description={t("features.modules_description")}>
          <SkeletonCards count={8} lines={1} grid="grid grid-cols-1 gap-3 pt-2 md:grid-cols-2" />
        </Section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Section
        title={t("features.limits_title")}
        description={t("features.limits_description")}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label htmlFor="user-limit" className="block text-[13px] font-medium text-ink">
              {t("features.user_limit")}
            </label>
            <p className="text-[12px] text-ink-3 mt-0.5">{t("features.user_limit_hint")}</p>
            <Input
              id="user-limit"
              type="number"
              min="1"
              placeholder={t("features.unlimited")}
              value={userLimit}
              onChange={(e) => setUserLimit(e.target.value)}
              disabled={!canEdit}
              className="mt-1.5 h-9"
            />
          </div>
          <div>
            <label htmlFor="contact-limit" className="block text-[13px] font-medium text-ink">
              {t("features.contact_limit")}
            </label>
            <p className="text-[12px] text-ink-3 mt-0.5">{t("features.contact_limit_hint")}</p>
            <Input
              id="contact-limit"
              type="number"
              min="1"
              placeholder={t("features.unlimited")}
              value={contactLimit}
              onChange={(e) => setContactLimit(e.target.value)}
              disabled={!canEdit}
              className="mt-1.5 h-9"
            />
          </div>
        </div>
      </Section>

      <Section
        title={t("features.modules_title", { enabled: enabledFeatures.length, total: DEFAULT_MODULES.length })}
        description={t("features.modules_description")}
      >
        <div className="space-y-4 pt-2">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-ink-4" aria-hidden="true" />
              <Input
                placeholder={t("features.search")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-8 pl-8 text-[13px]"
              />
            </div>
            {canEdit && (
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={enableAll}>
                  {t("features.enable_all")}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={disableAll}>
                  {t("features.disable_all")}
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
                {t("features.save")}
              </Button>
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}
