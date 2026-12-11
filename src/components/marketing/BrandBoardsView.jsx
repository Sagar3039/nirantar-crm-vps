import { useState, useEffect } from "react";
import {
  Palette,
  Check,
  Save,
  Plus,
  Trash2,
} from "lucide-react";
import { tenancyRequest } from "@/lib/tenancyApi";

/** The sub-account's brand board: /v1/accounts/:a/brand-settings on the VPS. */
const brandPath = (accountId) => `/v1/accounts/${encodeURIComponent(accountId)}/brand-settings`;
async function readBrand(accountId) {
  return (await tenancyRequest("GET", brandPath(accountId))).settings || null;
}
async function writeBrand(accountId, data) {
  return tenancyRequest("PUT", brandPath(accountId), data);
}
import { useAuth } from "@/lib/AuthContext";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";

const DEFAULT_BRAND_COLORS = [
  { id: "primary", name: "Primary Brand", hex: "#2563EB", usage: "Main CTAs, buttons, primary accents" },
  { id: "secondary", name: "Secondary Blue", hex: "#3b82f6", usage: "Secondary buttons and headers" },
  { id: "accent", name: "Vibrant Accent", hex: "#10B981", usage: "Success badges, conversion callouts" },
  { id: "neutral_dark", name: "Surface Dark", hex: "#0F172A", usage: "Dark cards, typography headlines" },
  { id: "neutral_light", name: "Surface Light", hex: "#F8FAFC", usage: "Light background, secondary panels" },
];

/** Viewers are read-only (the BrandSettings rules refuse their writes): the sub-account's own role wins over the global one. */
function isViewerOf(user, accountId) {
  const scoped = accountId ? user?.subaccount_access?.[accountId]?.role : null;
  return scoped ? scoped === "viewer" : user?.role === "viewer";
}

export default function BrandBoardsView({ accountId }) {
  const { t } = useTranslation("marketing");
  const { user } = useAuth();
  const readOnly = isViewerOf(user, accountId);
  const [colors, setColors] = useState(DEFAULT_BRAND_COLORS);
  const [copiedHex, setCopiedHex] = useState(null);
  const [brandVoice, setBrandVoice] = useState("");
  const [headlineFont, setHeadlineFont] = useState("Plus Jakarta Sans");
  const [bodyFont, setBodyFont] = useState("Inter");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    setLoading(true);
    readBrand(accountId)
      .then((data) => {
        if (!alive || !data) return;
        if (data.colors && Array.isArray(data.colors) && data.colors.length > 0) {
          setColors(data.colors);
        }
        if (data.brandVoice) setBrandVoice(data.brandVoice);
        if (data.headlineFont) setHeadlineFont(data.headlineFont);
        if (data.bodyFont) setBodyFont(data.bodyFont);
      })
      .catch((err) => {
        // BrandSettings/{accountId} is created on the first save. Until then the read rule (canReadTenantDoc on the
        // missing doc's data) answers permission-denied, which here just means "no brand board yet": keep the defaults.
        if (err?.code === "permission-denied") return;
        console.warn("[brand board] could not load brand settings:", err?.code || err?.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [accountId]);

  const handleCopyHex = (hex) => {
    navigator.clipboard.writeText(hex);
    setCopiedHex(hex);
    toast.success(t("brand.toasts.copied", { hex }));
    setTimeout(() => setCopiedHex(null), 2000);
  };

  const handleColorChange = (id, newHex) => {
    setColors((prev) =>
      prev.map((c) => (c.id === id ? { ...c, hex: newHex } : c))
    );
  };

  const handleColorNameChange = (id, newName) => {
    setColors((prev) =>
      prev.map((c) => (c.id === id ? { ...c, name: newName } : c))
    );
  };

  const handleAddColor = () => {
    const newColor = {
      id: `color-${Date.now()}`,
      name: "Custom Accent",
      hex: "#3b82f6",
      usage: "Custom accent color",
    };
    setColors((prev) => [...prev, newColor]);
  };

  const handleRemoveColor = (id) => {
    setColors((prev) => prev.filter((c) => c.id !== id));
  };

  const handleSave = async () => {
    if (!accountId || readOnly) return;
    setSaving(true);
    try {
      await writeBrand(
        accountId,
        {
          sub_account_id: accountId,
          colors,
          brandVoice,
          headlineFont,
          bodyFont,
          updated_at: new Date().toISOString(),
        },
      );
      toast.success(t("brand.toasts.saved"));
    } catch (err) {
      console.error("Error saving brand settings:", err);
      toast.error(t("brand.toasts.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[72ch] text-[13px] text-ink-3">{t("brand.intro")}</p>
        <Button
          onClick={handleSave}
          disabled={saving || readOnly}
          size="sm"
        >
          <Save aria-hidden="true" className="w-3.5 h-3.5" /> {saving ? t("common:status.saving") : t("brand.save")}
        </Button>
      </div>
      {readOnly && (
        <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-3">
          {t("brand.readOnly")}
        </p>
      )}

      {loading ? (
        <SkeletonGroup label={t("brand.loading")} className="flex flex-col gap-6">
          <div className="panel p-5 space-y-4">
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-2.5 w-64 max-w-full opacity-60" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="border border-line rounded-xl p-3 bg-surface-2">
                  <Skeleton className="h-20 w-full rounded-xl" />
                  <Skeleton className="mt-3 h-3 w-2/3" />
                  <Skeleton className="mt-2 h-2.5 w-1/3 opacity-60" />
                </div>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[0, 1].map((i) => (
              <div key={i} className="panel p-5 space-y-4">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-9 w-full rounded-xl" />
                <Skeleton className="h-9 w-full rounded-xl" />
              </div>
            ))}
          </div>
        </SkeletonGroup>
      ) : (
        <>
          {/* Color Palette Section */}
          <div className="panel p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
                  <Palette aria-hidden="true" className="w-4 h-4 text-primary" /> {t("brand.palette.title")}
                </h3>
                <p className="text-xs text-ink-3 mt-0.5">{readOnly ? t("brand.palette.hintCopy") : t("brand.palette.hintPick")}</p>
              </div>
              {!readOnly && (
                <Button variant="outline" size="sm" onClick={handleAddColor} className="rounded-xl text-xs gap-1">
                  <Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t("brand.palette.add")}
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              {colors.map((c) => (
                <div
                  key={c.id}
                  className="border border-line rounded-xl p-3 bg-surface-2 hover:bg-surface-2 transition-colors flex flex-col justify-between"
                >
                  <div>
                    <div
                      className={`w-full h-20 rounded-xl mb-3 shadow-inner border border-black/5 relative overflow-hidden group ${readOnly ? "" : "cursor-pointer"}`}
                      style={{ backgroundColor: c.hex }}
                    >
                      {!readOnly && (
                        <>
                          <input
                            type="color"
                            value={c.hex}
                            onChange={(e) => handleColorChange(c.id, e.target.value)}
                            className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                            title={t("common:tags.custom_color")}
                          />
                          <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 bg-black/20 text-white text-[11px] font-semibold transition-opacity pointer-events-none">
                            {t("brand.palette.change")}
                          </div>
                        </>
                      )}
                    </div>

                    <div className="space-y-1">
                      <input
                        type="text"
                        value={c.name}
                        readOnly={readOnly}
                        aria-label={t("brand.palette.name")}
                        onChange={(e) => handleColorNameChange(c.id, e.target.value)}
                        className={`font-semibold text-xs text-ink bg-transparent border-b border-transparent focus:outline-hidden w-full ${readOnly ? "" : "hover:border-line focus:border-primary"}`}
                      />
                      <button
                        type="button"
                        onClick={() => handleCopyHex(c.hex)}
                        className="font-mono text-xs text-ink-3 hover:text-ink flex items-center gap-1 transition-colors"
                      >
                        {c.hex}
                        {copiedHex === c.hex ? (
                          <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" />
                        ) : null}
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 pt-2 border-t border-line flex items-center justify-between text-[11px] text-ink-3">
                    <span className="truncate">{c.usage}</span>
                    {!readOnly && colors.length > 2 && (
                      <button aria-label={t("brand.palette.remove")}
                        type="button"
                        onClick={() => handleRemoveColor(c.id)}
                        className="p-1 hover:text-destructive transition-colors shrink-0"
                        title={t("brand.palette.remove")}
                      >
                        <Trash2 aria-hidden="true" className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Typography & Brand Voice */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="panel p-5 space-y-4">
              <h3 className="text-sm font-semibold text-ink">{t("brand.type.title")}</h3>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">{t("brand.type.headline")}</label>
                  <select
                    value={headlineFont}
                    disabled={readOnly}
                    onChange={(e) => setHeadlineFont(e.target.value)}
                    className="w-full text-xs bg-canvas border border-line rounded-xl px-3 py-2 text-ink focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    <option value="Plus Jakarta Sans">{t("brand.type.font", { font: "Plus Jakarta Sans", style: t("brand.type.styles.geometric") })}</option>
                    <option value="Inter">{t("brand.type.font", { font: "Inter", style: t("brand.type.styles.systemSans") })}</option>
                    <option value="Outfit">{t("brand.type.font", { font: "Outfit", style: t("brand.type.styles.display") })}</option>
                    <option value="Playfair Display">{t("brand.type.font", { font: "Playfair Display", style: t("brand.type.styles.serif") })}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-ink mb-1">{t("brand.type.body")}</label>
                  <select
                    value={bodyFont}
                    disabled={readOnly}
                    onChange={(e) => setBodyFont(e.target.value)}
                    className="w-full text-xs bg-canvas border border-line rounded-xl px-3 py-2 text-ink focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    <option value="Inter">{t("brand.type.font", { font: "Inter", style: t("brand.type.styles.readable") })}</option>
                    <option value="Roboto">{t("brand.type.font", { font: "Roboto", style: t("brand.type.styles.clean") })}</option>
                    <option value="Open Sans">{t("brand.type.font", { font: "Open Sans", style: t("brand.type.styles.friendly") })}</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="panel p-5 space-y-4">
              <h3 className="text-sm font-semibold text-ink">{t("brand.voice.title")}</h3>
              <textarea
                value={brandVoice}
                readOnly={readOnly}
                aria-label={t("brand.voice.aria")}
                onChange={(e) => setBrandVoice(e.target.value)}
                rows={4}
                placeholder={t("brand.voice.placeholder")}
                className="w-full text-xs bg-canvas border border-line rounded-xl p-3 text-ink focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
