import { BRAND } from "@/lib/brand";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUpRight, Bell, Download, Monitor, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { readSubAccount, readAgency } from "@/lib/tenancyWrites";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, StatusPill } from "@/components/app/kit";
import { installMethod, storeLinksOf } from "@/lib/pwa/mobileApp";
import { currentDevice, promptInstall, useInstallPrompt } from "@/lib/pwa/installPrompt";
import { pwaHostAllowed } from "@/lib/pwa/serviceWorker";
import { useTranslation } from "@/i18n/react";

/**
 * Mobile App: install this web app on a phone or computer (it opens from the home screen like any other app and can
 * get push notifications), with steps for the device in hand and for the others. When the agency also publishes a
 * native app (Company > White Label > Mobile app: Agency.mobile_app_urls), its store links are listed too.
 */

// The words: pages:mobileApp.steps.<key>.title and .1, .2 ... (count steps).
const STEPS = {
  android: { icon: Smartphone, count: 3 },
  ios: { icon: Smartphone, count: 4 },
  desktop: { icon: Monitor, count: 3 },
};
const stepTexts = (t, key, count = STEPS[key].count) => Array.from({ length: count }, (_, i) => t(`mobileApp.steps.${key}.${i + 1}`));

const DEVICE_STEPS = { "ios-safari": "ios", "ios-other": "ios", android: "android", desktop: "desktop", "desktop-safari": "desktop", unsupported: "desktop" };

function StepList({ steps }) {
  return (
    <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[13px] leading-6 text-ink-2 marker:text-ink-4">
      {steps.map((s) => <li key={s}>{s}</li>)}
    </ol>
  );
}

function ThisDevice({ appName }) {
  const { t } = useTranslation("pages");
  const { canPrompt, installed } = useInstallPrompt();
  const [busy, setBusy] = useState(false);
  const device = currentDevice();
  const method = installMethod({ ...device, installed: device.installed || installed }, { canPrompt });

  if (!pwaHostAllowed()) {
    return (
      <p className="text-[13px] leading-6 text-ink-2">
        {t("mobileApp.wrong_address")}
      </p>
    );
  }

  if (method === "installed") {
    return (
      <div className="space-y-2">
        <StatusPill tone="green">{t("mobileApp.installed")}</StatusPill>
        <p className="text-[13px] leading-6 text-ink-2">{t("mobileApp.installed_body")}</p>
      </div>
    );
  }

  if (method === "prompt") {
    const install = async () => {
      setBusy(true);
      const outcome = await promptInstall();
      setBusy(false);
      if (outcome === "accepted") toast.success(t("mobileApp.installed_toast", { app: appName }));
    };
    return (
      <div className="space-y-3">
        <p className="text-[13px] leading-6 text-ink-2">{t("mobileApp.add_body", { app: appName })}</p>
        <Button type="button" onClick={install} disabled={busy}>
          <Download aria-hidden="true" />
          {t("mobileApp.install", { app: appName })}
        </Button>
      </div>
    );
  }

  const key = DEVICE_STEPS[method] || "desktop";
  return (
    <div>
      <p className="text-[13px] leading-6 text-ink-2">{t(`mobileApp.lead.${method}`)}</p>
      {["ios-safari", "ios-other", "android"].includes(method) && <StepList steps={stepTexts(t, key)} />}
      {method === "desktop" && <StepList steps={stepTexts(t, "desktop", 1)} />}
    </div>
  );
}

export default function AccountMobileApp() {
  const { t } = useTranslation("pages");
  const { accountId } = useParams();
  const [agency, setAgency] = useState(undefined); // undefined = loading, null = not readable

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const sub = await readSubAccount(accountId);
        const agencyId = sub?.agency_id || null;
        const a = agencyId ? await readAgency(agencyId) : null;
        if (alive) setAgency(a || null);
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
    links.ios && { href: links.ios, eyebrow: t("mobileApp.stores.ios"), name: "App Store" },
    links.android && { href: links.android, eyebrow: t("mobileApp.stores.android"), name: "Google Play" },
  ].filter(Boolean);

  return (
    <Page width="narrow">
      <PageHeader title={t("mobileApp.title")} description={t("mobileApp.description", { app: appName })} />

      <div className="flex flex-col gap-4">
        <Section title={t("mobileApp.this_device")}>
          <ThisDevice appName={appName} />
        </Section>

        <Section title={t("mobileApp.notify.title")}>
          <div className="flex items-start gap-4">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-line bg-surface-2">
              <Bell aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
            </div>
            <div className="min-w-0">
              <p className="max-w-[60ch] text-[13px] leading-6 text-ink-2">
                {t("mobileApp.notify.body")}
              </p>
              <Button asChild variant="outline" size="sm" className="mt-3">
                <Link to={`/account/${accountId}/notifications#preferences`}>{t("mobileApp.notify.open")}</Link>
              </Button>
            </div>
          </div>
        </Section>

        {stores.length > 0 && (
          <Section title={t("mobileApp.stores.title")} description={t("mobileApp.stores.description", { app: appName })}>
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

        <Section title={t("mobileApp.others.title")} description={t("mobileApp.others.description")}>
          <div className="divide-y divide-line">
            {Object.entries(STEPS).map(([key, s]) => (
              <details key={key} className="group py-3 first:pt-0 last:pb-0">
                <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-ink-2 hover:text-ink">
                  <s.icon aria-hidden="true" className="h-4 w-4 text-ink-4" />
                  {t(`mobileApp.steps.${key}.title`)}
                </summary>
                <StepList steps={stepTexts(t, key)} />
              </details>
            ))}
          </div>
        </Section>
      </div>
    </Page>
  );
}
