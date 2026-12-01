import { BRAND } from "@/lib/brand";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { ArrowUpRight, Bell, Download, Monitor, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";
import { installMethod, storeLinksOf } from "@/lib/pwa/mobileApp";
import { currentDevice, promptInstall, useInstallPrompt } from "@/lib/pwa/installPrompt";
import { pwaHostAllowed } from "@/lib/pwa/serviceWorker";

/**
 * Mobile App: install this web app on a phone or computer (it opens from the home screen like any other app and can
 * get push notifications), with steps for the device in hand and for the others. When the agency also publishes a
 * native app (Company > White Label > Mobile app: Agency.mobile_app_urls), its store links are listed too.
 */

const STEPS = {
  android: {
    icon: Smartphone,
    title: "Android phone or tablet",
    steps: [
      "Open this site in Chrome (or Samsung Internet, Edge).",
      "Tap the menu button (⋮) at the top right.",
      "Tap “Install app” or “Add to Home screen”, then confirm.",
    ],
  },
  ios: {
    icon: Smartphone,
    title: "iPhone or iPad",
    steps: [
      "Open this site in Safari.",
      "Tap the Share button (the square with an arrow) in the toolbar.",
      "Scroll down, tap “Add to Home Screen”, then tap Add.",
      "Open the app from your Home Screen. Push notifications need iOS 16.4 or later and only work from there.",
    ],
  },
  desktop: {
    icon: Monitor,
    title: "Computer",
    steps: [
      "Chrome or Edge: click the install icon at the right end of the address bar, or open the browser menu and choose Install (Edge: Apps > Install this site as an app).",
      "Safari on a Mac (macOS Sonoma or later): File > Add to Dock.",
      "Firefox can't install web apps: use it in a tab, or install from Chrome or Edge.",
    ],
  },
};

const DEVICE_STEPS = { "ios-safari": "ios", "ios-other": "ios", android: "android", desktop: "desktop", "desktop-safari": "desktop", unsupported: "desktop" };

function StepList({ steps }) {
  return (
    <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[13px] leading-6 text-ink-2 marker:text-ink-4">
      {steps.map((s) => <li key={s}>{s}</li>)}
    </ol>
  );
}

function ThisDevice({ appName }) {
  const { canPrompt, installed } = useInstallPrompt();
  const [busy, setBusy] = useState(false);
  const device = currentDevice();
  const method = installMethod({ ...device, installed: device.installed || installed }, { canPrompt });

  if (!pwaHostAllowed()) {
    return (
      <p className="text-[13px] leading-6 text-ink-2">
        Installing isn't available on this web address. Open the app from its main address (the one you sign in at) to install it.
      </p>
    );
  }

  if (method === "installed") {
    return (
      <div className="space-y-2">
        <StatusPill tone="green">Installed</StatusPill>
        <p className="text-[13px] leading-6 text-ink-2">You're using the installed app on this device. Switch on push notifications below to get alerts when it's closed.</p>
      </div>
    );
  }

  if (method === "prompt") {
    const install = async () => {
      setBusy(true);
      const outcome = await promptInstall();
      setBusy(false);
      if (outcome === "accepted") toast.success(`${appName} is installed. Open it from your home screen or app list.`);
    };
    return (
      <div className="space-y-3">
        <p className="text-[13px] leading-6 text-ink-2">Add {appName} to this device. It opens in its own window, straight from your home screen or app list.</p>
        <Button type="button" onClick={install} disabled={busy}>
          <Download aria-hidden="true" />
          Install {appName}
        </Button>
      </div>
    );
  }

  const key = DEVICE_STEPS[method] || "desktop";
  const lead = {
    "ios-safari": "On this iPhone or iPad:",
    "ios-other": "On iPhone and iPad, Safari installs apps most reliably (other browsers can on iOS 16.4 or later, from their Share menu):",
    android: "Your browser didn't offer its install button just now (it may already be installed). To install from the menu:",
    desktop: "In Chrome or Edge on this computer:",
    "desktop-safari": "In Safari on this Mac: File > Add to Dock (macOS Sonoma or later).",
    unsupported: "This browser can't install web apps. Open this page in Chrome or Edge to install it, or keep using it in a tab.",
  }[method];
  return (
    <div>
      <p className="text-[13px] leading-6 text-ink-2">{lead}</p>
      {["ios-safari", "ios-other", "android"].includes(method) && <StepList steps={STEPS[key].steps} />}
      {method === "desktop" && <StepList steps={STEPS.desktop.steps.slice(0, 1)} />}
    </div>
  );
}

export default function AccountMobileApp() {
  const { accountId } = useParams();
  const [agency, setAgency] = useState(undefined); // undefined = loading, null = not readable

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const sub = await getDoc(doc(db, "SubAccount", accountId));
        const agencyId = sub.exists() ? sub.data().agency_id : null;
        const snap = agencyId ? await getDoc(doc(db, "Agency", agencyId)) : null;
        if (alive) setAgency(snap?.exists() ? snap.data() : null);
      } catch (err) {
        console.warn("Agency app settings could not be loaded:", err?.message);
        if (alive) setAgency(null);
      }
    })();
    return () => { alive = false; };
  }, [accountId]);

  const wl = agency?.company_settings?.white_label || {};
  const appName = String(wl.app_name || wl.portal_title || "").trim() || BRAND.name;
  const links = storeLinksOf(agency);
  const stores = [
    links.ios && { href: links.ios, eyebrow: "Download on the", name: "App Store" },
    links.android && { href: links.android, eyebrow: "Get it on", name: "Google Play" },
  ].filter(Boolean);

  return (
    <Page width="narrow">
      <PageHeader title="Mobile App" description={`Use ${appName} on your phone like any other app, with push notifications for new leads, messages and bookings.`} />

      <div className="flex flex-col gap-4">
        <Section title="Install on this device">
          <ThisDevice appName={appName} />
        </Section>

        <Section title="Get notified on your phone">
          <div className="flex items-start gap-4">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-line bg-surface-2">
              <Bell aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
            </div>
            <div className="min-w-0">
              <p className="max-w-[60ch] text-[13px] leading-6 text-ink-2">
                Open the app on your phone, go to Notifications and switch on “Push on this device”. You choose which alerts you get; each phone or computer is switched on separately.
              </p>
              <Button asChild variant="outline" size="sm" className="mt-3">
                <Link to={`/account/${accountId}/notifications#preferences`}>Open notification settings</Link>
              </Button>
            </div>
          </div>
        </Section>

        {stores.length > 0 && (
          <Section title="App store app" description={`Your agency also publishes ${appName} in the app stores. Sign in with the same account you use here.`}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {stores.map((s) => (
                <a key={s.name} href={s.href} target="_blank" rel="noopener noreferrer" className="panel panel-hover group flex items-center justify-between gap-3 px-4 py-3">
                  <span>
                    <span className="block text-[11.5px] text-ink-3">{s.eyebrow}</span>
                    <span className="block text-[14px] font-semibold text-ink">{s.name}</span>
                  </span>
                  <ArrowUpRight aria-hidden="true" className="h-4 w-4 text-ink-4 transition-colors group-hover:text-ink-2" />
                </a>
              ))}
            </div>
          </Section>
        )}

        <Section title="Other phones and computers" description="Open this page's address on the device, then follow the steps for it.">
          <div className="divide-y divide-line">
            {Object.entries(STEPS).map(([key, s]) => (
              <details key={key} className="group py-3 first:pt-0 last:pb-0">
                <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-ink-2 hover:text-ink">
                  <s.icon aria-hidden="true" className="h-4 w-4 text-ink-4" />
                  {s.title}
                </summary>
                <StepList steps={s.steps} />
              </details>
            ))}
          </div>
        </Section>
      </div>
    </Page>
  );
}
