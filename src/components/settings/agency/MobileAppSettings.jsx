import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { writeAgency } from "@/lib/tenancyWrites";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section } from "@/components/app/kit";
import { MIN_APP_ICON_SIZE, checkAppIcon, checkStoreUrls } from "@/lib/pwa/mobileApp";

/**
 * Company > White Label > Mobile app. Writes Agency.mobile_app_urls { ios, android } (store links of the agency's
 * own native app, shown on every sub-account's Mobile App page) and Agency.mobile_app_icon { url, size } (the icon of
 * the installed web app and of push notifications for the agency's people). Saved on its own, never together with
 * the Branding form, so neither overwrites the other. firestore.rules check the same as checkStoreUrls / checkAppIcon.
 */

/** Loads an image to read its real size (any origin: only the dimensions are read). */
function measureImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve({ width: 0, height: 0 }), 15000);
    img.onload = () => { clearTimeout(timer); resolve({ width: img.naturalWidth, height: img.naturalHeight }); };
    img.onerror = () => { clearTimeout(timer); resolve({ width: 0, height: 0 }); };
    img.src = url;
  });
}

const EMPTY = { ios: "", android: "", icon: "" };

export default function MobileAppSettings({ agencyId }) {
  const [form, setForm] = useState(EMPTY);
  const [saved, setSaved] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("loading"); // loading | ready | error
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!agencyId) return undefined;
    setStatus("loading");
    getDoc(doc(db, "Agency", agencyId))
      .then((snap) => {
        if (!alive) return;
        const data = snap.exists() ? snap.data() : {};
        const next = { ios: data.mobile_app_urls?.ios || "", android: data.mobile_app_urls?.android || "", icon: data.mobile_app_icon?.url || "" };
        setForm(next);
        setSaved(next);
        setStatus("ready");
      })
      .catch((err) => {
        console.warn("Mobile app settings could not be loaded:", err?.message);
        if (alive) setStatus("error");
      });
    return () => { alive = false; };
  }, [agencyId]);

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };

  const save = async () => {
    const urls = checkStoreUrls({ ios: form.ios, android: form.android });
    const iconUrl = form.icon.trim();
    const icon = checkAppIcon(iconUrl ? { url: iconUrl, ...(await measureImage(iconUrl)) } : {});
    const nextErrors = { ...urls.errors, ...(icon.ok ? {} : { icon: icon.error }) };
    setErrors(nextErrors);
    if (!urls.ok || !icon.ok) return;
    setSaving(true);
    try {
      await writeAgency(agencyId, {
        mobile_app_urls: urls.value,
        mobile_app_icon: icon.value,
        updated_at: new Date().toISOString(),
      }, { merge: false, label: "Mobile app settings" });
      const next = { ios: urls.value.ios, android: urls.value.android, icon: icon.value?.url || "" };
      setForm(next);
      setSaved(next);
      toast.success("Mobile app settings saved");
    } catch (err) {
      console.error("Mobile app settings not saved:", err);
      toast.error(err?.code === "permission-denied"
        ? "You don't have permission to change this. Only the agency owner can."
        : "Couldn't save the mobile app settings. Try again.");
    } finally {
      setSaving(false);
    }
  };

  if (!agencyId) return null;

  return (
    <Section
      flush
      title="Mobile app"
      description="Your team and clients can install this app on their phones from Mobile App in each sub-account. Add an app icon to show your brand on their home screens and notifications; if you also publish a native app, add its store links."
    >
      {status === "error" ? (
        <p role="alert" className="border-t border-line px-5 py-4 text-[13px] text-red-300">Couldn't load the mobile app settings. Reload the page to try again.</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 border-t border-line px-5 py-5 sm:grid-cols-2">
            <Field
              label="App icon"
              hint={`Square PNG, at least ${MIN_APP_ICON_SIZE} × ${MIN_APP_ICON_SIZE} px. Leave empty to use the default icon.`}
              error={errors.icon}
              className="sm:col-span-2"
            >
              <Input id="mobile-app-icon" type="url" spellCheck={false} value={form.icon} onChange={set("icon")} placeholder="https://company.example/app-icon-512.png" disabled={status !== "ready"} />
            </Field>
            <Field label="App Store link (iPhone and iPad)" hint="Only if you publish your own app there." error={errors.ios}>
              <Input id="mobile-app-ios" type="url" spellCheck={false} value={form.ios} onChange={set("ios")} placeholder="https://apps.apple.com/app/…" disabled={status !== "ready"} />
            </Field>
            <Field label="Google Play link (Android)" hint="Only if you publish your own app there." error={errors.android}>
              <Input id="mobile-app-android" type="url" spellCheck={false} value={form.android} onChange={set("android")} placeholder="https://play.google.com/store/apps/details?id=…" disabled={status !== "ready"} />
            </Field>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button type="button" variant="ghost" size="sm" disabled={!dirty || saving} onClick={() => { setForm(saved); setErrors({}); }}>
              Discard
            </Button>
            <Button type="button" size="sm" onClick={save} disabled={!dirty || saving || status !== "ready"}>
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
              {saving ? "Saving…" : "Save mobile app"}
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}
