import { useState } from "react";
import { Building2, Users } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SearchInput, EmptyState } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import useContactSearch from "@/components/conversations/useContactSearch";
import { useTranslation } from "@/i18n/react";

/** `contactsComplete` false: `contacts` are only the newest of many - the server finds the others as you type. */
export default function NewConversationModal({ accountId, contacts = [], contactsComplete = true, onPick, onNewGroup = null, onClose }) {
  const { t } = useTranslation("conversations");
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const { results, searching } = useContactSearch(accountId, q, { enabled: !contactsComplete, max: 50 });
  const matches = contacts.filter(c => {
    const corpus = `${c.first_name || ""} ${c.last_name || ""} ${c.phone || ""} ${c.email || ""} ${c.company || ""} ${c.business_name || ""}`.toLowerCase();
    return corpus.includes(term);
  });
  const list = [...new Map([...results, ...matches].map((c) => [c.id, c])).values()].slice(0, 50);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-md flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("inbox.new_conversation.title")}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{t("inbox.new_conversation.description")}</DialogDescription>
        </div>
        <div className="border-b border-line px-5 py-3">
          <SearchInput
            autoFocus
            size="md"
            value={q}
            onChange={setQ}
            placeholder={t("inbox.new_conversation.search_placeholder")}
            aria-label={t("inbox.new_conversation.search_label")}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {list.length === 0 && searching ? (
            <SkeletonList rows={4} dense divided={false} avatar={false} trailing={false} label={t("inbox.new_conversation.searching")} />
          ) : list.length === 0 ? (
            <EmptyState
              compact
              icon={Users}
              title={q.trim() ? t("inbox.new_conversation.no_match_title") : t("inbox.new_conversation.no_contacts_title")}
              body={q.trim() ? t("inbox.new_conversation.no_match_body") : t("inbox.new_conversation.no_contacts_body")}
            />
          ) : list.map(c => {
            const bName = c.company || c.business_name;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => { onPick(c); onClose(); }}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-3 focus-visible:bg-surface-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-[13px] font-medium text-ink">
                      {`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || t("inbox.unnamed_contact")}
                    </p>
                    {bName && (
                      <span className="inline-flex max-w-[130px] items-center gap-1 truncate text-[12px] text-ink-4">
                        <Building2 aria-hidden="true" className="h-3 w-3 shrink-0" />
                        <span className="truncate">{bName}</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[12px] text-ink-3 tabular-nums">
                    {c.phone || c.email || t("inbox.new_conversation.no_phone")}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p className="mr-auto text-[12px] text-ink-3 tabular-nums">
            {!contactsComplete && !term ? t("inbox.new_conversation.newest_hint")
              : list.length === 50 ? t("inbox.new_conversation.first_matches", { count: 50 }) : t("inbox.new_conversation.count", { count: list.length })}
          </p>
          {onNewGroup && <Button type="button" variant="outline" onClick={onNewGroup}><Users aria-hidden="true" />{t("groupSms.new")}</Button>}
          <Button type="button" variant="outline" onClick={onClose}>{t("common:actions.cancel")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
