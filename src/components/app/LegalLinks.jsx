import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { getPlatformStatusCached } from "@/lib/agencyApi";
import { legalLinks } from "@/lib/platformSettingsModel";
import { useTranslation } from "@/i18n/react";
import { formatList, isEnglish } from "@/i18n/format";

/** The separator before item i of n in the interface language ("A, B y C"), from Intl.ListFormat. */
function listSeparator(n, i) {
  const marks = Array.from({ length: n }, (_, k) => `[[${k}]]`);
  const text = formatList(marks);
  const start = text.indexOf(marks[i - 1]) + marks[i - 1].length;
  return text.slice(start, text.indexOf(marks[i]));
}

/**
 * The platform's terms, privacy and refund policy (Platform Settings > Legal Links), from the public getPlatformStatus
 * callable (cached for the page). Until it answers, or when it can't, the site's own /terms and /privacy pages.
 *   <LegalLinks lead="By starting the trial you agree to the" />
 */
export default function LegalLinks({ lead = "", className }) {
  const { t, i18n } = useTranslation("common");
  const english = isEnglish(i18n.resolvedLanguage || i18n.language);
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
          {i > 0 && (english ? (i === links.length - 1 ? " and " : ", ") : listSeparator(links.length, i))}
          <a
            href={l.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ink-2 underline underline-offset-2 hover:text-ink"
          >
            {l.label === "Terms" ? t("legal.terms") : l.label === "Privacy" ? t("legal.privacy") : t("legal.refund")}
            <span className="sr-only">{t("legal.new_tab")}</span>
          </a>
        </span>
      ))}
      {lead && "."}
    </p>
  );
}
