import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { Smartphone, ArrowUpRight } from "lucide-react";
import { db } from "@/lib/firebase";
import { Page, PageHeader, Section, EmptyState } from "@/components/app/kit";

/**
 * Store buttons appear only when the agency has published real store links
 * (Agency.mobile_app_urls = { ios, android }, https only). Without them the page says so plainly.
 */
const httpsUrl = (v) => {
  try {
    const u = new URL(String(v || ""));
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
};

export default function AccountMobileApp() {
  const { accountId } = useParams();
  const [urls, setUrls] = useState(null); // null = loading

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const sub = await getDoc(doc(db, "SubAccount", accountId));
        const agencyId = sub.exists() ? sub.data().agency_id : null;
        const agency = agencyId ? await getDoc(doc(db, "Agency", agencyId)) : null;
        const cfg = agency?.exists() ? agency.data().mobile_app_urls || {} : {};
        if (alive) setUrls({ ios: httpsUrl(cfg.ios), android: httpsUrl(cfg.android) });
      } catch (err) {
        console.warn("Mobile app links could not be loaded:", err?.message);
        if (alive) setUrls({ ios: null, android: null });
      }
    })();
    return () => { alive = false; };
  }, [accountId]);

  const stores = urls
    ? [
        urls.ios && { href: urls.ios, eyebrow: "Download on the", name: "App Store" },
        urls.android && { href: urls.android, eyebrow: "Get it on", name: "Google Play" },
      ].filter(Boolean)
    : [];

  return (
    <Page width="narrow">
      <PageHeader title="Mobile App" description="Work with leads and conversations from your phone." />

      <Section>
        {urls === null ? (
          <div className="h-24 animate-pulse rounded-lg bg-surface-2" aria-label="Loading…" />
        ) : stores.length === 0 ? (
          <EmptyState
            compact
            icon={Smartphone}
            title="Mobile app not available yet"
            body="Your agency has not published a mobile app. Use this site in your phone's browser in the meantime; ask your agency if you need app access."
          />
        ) : (
          <>
            <div className="flex items-start gap-4">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-line bg-surface-2">
                <Smartphone aria-hidden="true" className="h-5 w-5 text-ink-3" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[14px] font-semibold text-ink">Get the mobile app</h2>
                <p className="mt-1 max-w-[60ch] text-[13.5px] leading-6 text-ink-2">
                  Install the app your agency published and sign in with the same account you use here.
                </p>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-1 gap-3 border-t border-line pt-5 sm:grid-cols-2">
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
          </>
        )}
      </Section>
    </Page>
  );
}
