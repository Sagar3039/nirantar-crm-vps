import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { getPlatformStatusCached } from "@/lib/agencyApi";
import { legalLinks } from "@/lib/platformSettingsModel";

/**
 * The platform's terms, privacy and refund policy (Platform Settings > Legal Links), from the public getPlatformStatus
 * callable (cached for the page). Until it answers, or when it can't, the site's own /terms and /privacy pages.
 *   <LegalLinks lead="By starting the trial you agree to the" />
 */
export default function LegalLinks({ lead = "", className }) {
  const [legal, setLegal] = useState(null);
  useEffect(() => {
    let alive = true;
    getPlatformStatusCached().then((s) => { if (alive) setLegal(s?.legal || null); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const links = legalLinks(legal);
  return (
    <p className={cn("text-[12px] text-ink-3", className)}>
      {lead && <>{lead} </>}
      {links.map((l, i) => (
        <span key={l.key}>
          {i > 0 && (i === links.length - 1 ? " and " : ", ")}
          <a
            href={l.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ink-2 underline underline-offset-2 hover:text-ink"
          >
            {l.label === "Terms" ? "Terms of Service" : l.label === "Privacy" ? "Privacy Policy" : "Refund & Cancellation Policy"}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </span>
      ))}
      {lead && "."}
    </p>
  );
}
