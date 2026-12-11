/**
 * One panel of the right rail under its title bar: the Performance agent's railPanels/<File>.jsx when it is there
 * (props: accountId, contactId, conversationId, onClose), else `fallback` (what this page already had for it), else a
 * placeholder. Used by Conversations and the contact page.
 */
import { Suspense } from "react";
import { X } from "lucide-react";
import { useTranslation } from "@/i18n/react";
import { SkeletonList } from "@/components/ui/skeleton";
import { railComponent } from "./railRegistry";

export function RailPlaceholder({ title }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="grid place-items-center p-8 text-center" data-testid="rail-placeholder">
      <p className="text-[13px] font-medium text-ink-2">{title}</p>
      <p className="mt-1 max-w-[16rem] text-[12px] text-ink-4">{t("panel.rail.coming")}</p>
    </div>
  );
}

export default function RailPanelHost({ view, accountId, contactId, conversationId = null, onClose, fallback = null }) {
  const { t } = useTranslation("conversations");
  const title = t(`panel.rail.${view}`);
  const Theirs = railComponent(view);
  return (
    <div className="flex h-full min-h-0 flex-col" data-rail-view={view}>
      <div className="flex h-12 flex-shrink-0 items-center justify-between border-b border-line px-4">
        <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
        {onClose && (
          <button type="button" onClick={onClose} aria-label={t("context.close_panel")} title={t("context.close_panel")}
            className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {Theirs ? (
          <Suspense fallback={<SkeletonList rows={5} avatar={false} dense label={t("panel.loading")} />}>
            <Theirs accountId={accountId} contactId={contactId} conversationId={conversationId} onClose={onClose} />
          </Suspense>
        ) : fallback || <RailPlaceholder title={title} />}
      </div>
    </div>
  );
}
