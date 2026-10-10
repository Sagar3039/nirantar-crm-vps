import { useState, useEffect } from "react";
import {
  Palette,
  Check,
  Save,
  Plus,
  Trash2,
} from "lucide-react";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

const DEFAULT_BRAND_COLORS = [
  { id: "primary", name: "Primary Brand", hex: "#2563EB", usage: "Main CTAs, buttons, primary accents" },
  { id: "secondary", name: "Secondary Indigo", hex: "#4F46E5", usage: "Secondary buttons, headers, gradients" },
  { id: "accent", name: "Vibrant Accent", hex: "#10B981", usage: "Success badges, conversion callouts" },
  { id: "neutral_dark", name: "Surface Dark", hex: "#0F172A", usage: "Dark cards, typography headlines" },
  { id: "neutral_light", name: "Surface Light", hex: "#F8FAFC", usage: "Light background, secondary panels" },
];

export default function BrandBoardsView({ accountId }) {
  const [colors, setColors] = useState(DEFAULT_BRAND_COLORS);
  const [copiedHex, setCopiedHex] = useState(null);
  const [brandVoice, setBrandVoice] = useState("");
  const [headlineFont, setHeadlineFont] = useState("Plus Jakarta Sans");
  const [bodyFont, setBodyFont] = useState("Inter");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!accountId) return;
    loadBrandSettings();
  }, [accountId]);

  const loadBrandSettings = async () => {
    setLoading(true);
    try {
      const snap = await getDoc(doc(db, "BrandSettings", accountId));
      if (snap.exists()) {
        const data = snap.data();
        if (data.colors && Array.isArray(data.colors) && data.colors.length > 0) {
          setColors(data.colors);
        }
        if (data.brandVoice) setBrandVoice(data.brandVoice);
        if (data.headlineFont) setHeadlineFont(data.headlineFont);
        if (data.bodyFont) setBodyFont(data.bodyFont);
      }
    } catch (err) {
      console.error("Error loading brand settings:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleCopyHex = (hex) => {
    navigator.clipboard.writeText(hex);
    setCopiedHex(hex);
    toast.success(`Copied ${hex} to clipboard`);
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
      hex: "#6366F1",
      usage: "Custom accent color",
    };
    setColors((prev) => [...prev, newColor]);
  };

  const handleRemoveColor = (id) => {
    setColors((prev) => prev.filter((c) => c.id !== id));
  };

  const handleSave = async () => {
    if (!accountId) return;
    setSaving(true);
    try {
      await setDoc(
        doc(db, "BrandSettings", accountId),
        {
          sub_account_id: accountId,
          colors,
          brandVoice,
          headlineFont,
          bodyFont,
          updated_at: new Date().toISOString(),
        },
        { merge: true }
      );
      toast.success("Brand board style guidelines saved");
    } catch (err) {
      console.error("Error saving brand settings:", err);
      toast.error("Could not save brand guidelines");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
            <Palette className="w-4 h-4 text-primary" /> Brand Boards & Guidelines
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Centralized brand assets, typography, color palettes, and voice rules for marketing templates
          </p>
        </div>
        <Button
          onClick={handleSave}
          disabled={saving}
          size="sm"
          className="rounded-xl text-xs gap-1.5 self-start sm:self-auto"
        >
          <Save className="w-3.5 h-3.5" /> {saving ? "Saving..." : "Save Brand Board"}
        </Button>
      </div>

      {loading ? (
        <p className="text-center py-10 text-xs text-muted-foreground">Loading brand settings...</p>
      ) : (
        <>
          {/* Color Palette Section */}
          <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Palette className="w-4 h-4 text-primary" /> Brand Color Palette
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">Click the color box to pick custom hex codes</p>
              </div>
              <Button variant="outline" size="sm" onClick={handleAddColor} className="rounded-xl text-xs gap-1">
                <Plus className="w-3.5 h-3.5" /> Add Swatch
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              {colors.map((c) => (
                <div
                  key={c.id}
                  className="border border-border/80 rounded-2xl p-3 bg-muted/20 hover:bg-muted/40 transition-colors flex flex-col justify-between"
                >
                  <div>
                    <div
                      className="w-full h-20 rounded-xl mb-3 shadow-inner border border-black/5 relative overflow-hidden group cursor-pointer"
                      style={{ backgroundColor: c.hex }}
                    >
                      <input
                        type="color"
                        value={c.hex}
                        onChange={(e) => handleColorChange(c.id, e.target.value)}
                        className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                        title="Pick custom color"
                      />
                      <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 bg-black/20 text-white text-[11px] font-semibold transition-opacity pointer-events-none">
                        Change
                      </div>
                    </div>

                    <div className="space-y-1">
                      <input
                        type="text"
                        value={c.name}
                        onChange={(e) => handleColorNameChange(c.id, e.target.value)}
                        className="font-semibold text-xs text-foreground bg-transparent border-b border-transparent hover:border-border focus:border-primary focus:outline-hidden w-full"
                      />
                      <button
                        type="button"
                        onClick={() => handleCopyHex(c.hex)}
                        className="font-mono text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
                      >
                        {c.hex}
                        {copiedHex === c.hex ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : null}
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 pt-2 border-t border-border/60 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="truncate">{c.usage}</span>
                    {colors.length > 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveColor(c.id)}
                        className="p-1 hover:text-destructive transition-colors shrink-0"
                        title="Remove Swatch"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Typography & Brand Voice */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-foreground">Typography Standards</h3>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Headline Font Family</label>
                  <select
                    value={headlineFont}
                    onChange={(e) => setHeadlineFont(e.target.value)}
                    className="w-full text-xs bg-background border border-border rounded-xl px-3 py-2 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  >
                    <option value="Plus Jakarta Sans">Plus Jakarta Sans (Modern Geometric)</option>
                    <option value="Inter">Inter (Clean System Sans)</option>
                    <option value="Outfit">Outfit (Bold Display)</option>
                    <option value="Playfair Display">Playfair Display (Editorial Serif)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Body Font Family</label>
                  <select
                    value={bodyFont}
                    onChange={(e) => setBodyFont(e.target.value)}
                    className="w-full text-xs bg-background border border-border rounded-xl px-3 py-2 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
                  >
                    <option value="Inter">Inter (Optimal Screen Readability)</option>
                    <option value="Roboto">Roboto (Standard Clean)</option>
                    <option value="Open Sans">Open Sans (Friendly Sans)</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-foreground">Brand Voice & Copywriting Tone</h3>
              <textarea
                value={brandVoice}
                onChange={(e) => setBrandVoice(e.target.value)}
                rows={4}
                placeholder="Enter tone guidelines for your brand (e.g. professional, direct, customer-centric)..."
                className="w-full text-xs bg-background border border-border rounded-xl p-3 text-foreground focus:outline-hidden focus:ring-2 focus:ring-primary/50"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
