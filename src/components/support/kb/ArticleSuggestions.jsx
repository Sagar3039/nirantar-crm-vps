import { useEffect, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import { kb } from "@/lib/supportApi";
import { worthSuggesting } from "@/lib/helpCenterModel";
import { useTranslation } from "@/i18n/react";

/**
 * Deflection in the support form: while the subject is typed, the help articles that match it (before any case
 * exists). session: this visit of the form; the server records what was shown, opened and solved. onOpen(article).
 */
export default function ArticleSuggestions({ subject, session, accountId = "", onOpen }) {
  const { t } = useTranslation("support");
  const [items, setItems] = useState([]);
  const asked = useRef("");
  useEffect(() => {
    const q = String(subject || "").trim();
    if (!worthSuggesting(q)) { setItems([]); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      asked.current = q;
      kb.suggest(q, session, accountId || undefined).then((r) => { if (live && asked.current === q) setItems(r.results || []); }, () => { if (live) setItems([]); });
    }, 450);
    return () => { live = false; clearTimeout(timer); };
  }, [subject, session, accountId]);
  if (!items.length) return null;
  return (
    <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2.5" role="region" aria-label={t("kb.suggestions.label")} data-testid="article-suggestions">
      <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink"><BookOpen aria-hidden="true" className="h-3.5 w-3.5" /> {t("kb.suggestions.title")}</p>
      <ul className="mt-1.5 space-y-1">
        {items.map((a) => (
          <li key={a.id}>
            <button type="button" className="text-left text-[13px] text-primary underline-offset-2 hover:underline" onClick={() => onOpen(a)}>{a.title}</button>
            {a.summary && <span className="block text-[12px] text-ink-3">{a.summary}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
