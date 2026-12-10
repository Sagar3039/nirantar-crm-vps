/** Finds a contact for the invoice editor: the server's contact search as the person types (never the whole list). */
import { useEffect, useState } from "react";
import { SearchInput } from "@/components/app/kit";
import { contactName } from "@/components/payments/shared";
import { searchContacts } from "@/lib/contactsData";
import { useTranslation } from "@/i18n/react";

const MIN = 2;
const WAIT_MS = 300;

export default function ContactSearch({ accountId, linked, onPick }) {
  const { t } = useTranslation("payments");
  const [q, setQ] = useState("");
  const [found, setFound] = useState({ term: "", contacts: [], failed: false });
  const term = q.trim();
  const typed = term.length >= MIN;

  useEffect(() => {
    if (!typed) return undefined;
    let off = false;
    const timer = setTimeout(() => {
      searchContacts(accountId, term, { max: 8 })
        .then((contacts) => { if (!off) setFound({ term, contacts, failed: false }); })
        .catch((err) => { console.warn("Contact search failed:", err?.message); if (!off) setFound({ term, contacts: [], failed: true }); });
    }, WAIT_MS);
    return () => { off = true; clearTimeout(timer); };
  }, [accountId, term, typed]);

  const ready = typed && found.term === term;
  return (
    <div className="relative">
      <SearchInput value={q} onChange={setQ} size="sm" placeholder={linked ? t("shared.picker.change") : t("shared.picker.search")} aria-label={t("shared.picker.search_label")}
        onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); } }} />
      {typed && !(ready && found.contacts.length) && <p role="status" className="px-1 pt-1 text-[12px] text-ink-3">{!ready ? t("shared.picker.searching") : found.failed ? t("editor.contact_failed") : t("shared.picker.none")}</p>}
      {ready && found.contacts.length > 0 && (
        <ul className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-lg border border-line-2 bg-surface-2 shadow-lg">
          {found.contacts.map((c) => (
            <li key={c.id}>
              <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] transition-colors hover:bg-surface-3 focus-visible:bg-surface-3" onClick={() => { onPick(c); setQ(""); }}>
                <span className="truncate text-ink">{contactName(c)}</span><span className="truncate text-[12px] text-ink-3">{c.email || c.phone}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
