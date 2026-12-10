/**
 * GHL's contact screen, three panes (the contact page; Conversations uses the same pieces around its inbox):
 *   left    the contact's details (ContactPanel: owner, followers, tags, All fields / DND / Actions, inline edit)
 *   centre  what the page shows in the middle (Conversation / Activity)
 *   right   the panel the right rail opened (railPanels/* or the page's fallback), then the rail's icon column
 * Column widths are remembered per user (autoSaveId). Narrow screens: the centre fills the screen, the rail becomes a
 * row on top, and the details and rail panels open as drawers.
 */
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useTranslation } from "@/i18n/react";
import RightRail from "./RightRail";
import RailPanelHost from "./RailPanelHost";
import { useNarrowLayout } from "./useRailView";

export default function ContactWorkspace({
  left,
  centre,
  views, // rail icons, e.g. RAIL_IDS without "contact"
  view, // the open rail panel, or null
  onViewChange, // (id | null)
  accountId,
  contactId,
  conversationId = null,
  fallbackFor = () => null, // (view) -> the page's own content for it, until railPanels/<File>.jsx lands
  autoSaveId,
}) {
  const { t } = useTranslation("conversations");
  const narrow = useNarrowLayout();
  const open = Boolean(view) && views.includes(view);
  const pick = (id) => onViewChange(open && id === view ? null : id);
  const close = () => onViewChange(null);
  const panel = open ? (
    <RailPanelHost view={view} accountId={accountId} contactId={contactId} conversationId={conversationId} onClose={close} fallback={fallbackFor(view)} />
  ) : null;

  if (narrow) {
    // "contact" opens the details drawer here (the left pane is not beside the centre on a narrow screen)
    const narrowViews = ["contact", ...views.filter((v) => v !== "contact")];
    const details = view === "contact";
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-workspace="narrow">
        <RightRail orientation="horizontal" views={narrowViews} view={view} open={Boolean(view)} onPick={(id) => onViewChange(view === id ? null : id)} />
        <div className="min-h-0 flex-1 overflow-hidden">{centre}</div>
        <Sheet open={details || open} onOpenChange={(o) => { if (!o) close(); }}>
          <SheetContent side="right" className="flex w-[min(440px,94vw)] flex-col gap-0 bg-canvas p-0 sm:max-w-none [&>button.absolute]:hidden">
            <SheetTitle className="sr-only">{details ? t("panel.tabs_label") : t(`panel.rail.${view || "contact"}`)}</SheetTitle>
            <SheetDescription className="sr-only">{t("panel.aria_label")}</SheetDescription>
            {details ? left : panel}
          </SheetContent>
        </Sheet>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden" data-workspace="wide">
      <ResizablePanelGroup direction="horizontal" autoSaveId={autoSaveId} className="min-h-0 flex-1 overflow-hidden">
        <ResizablePanel id="ws-details" order={1} defaultSize={28} minSize={20} maxSize={40} className="h-full min-h-0">
          <aside aria-label={t("panel.aria_label")} className="flex h-full min-h-0 flex-col overflow-hidden border-r border-line bg-canvas">{left}</aside>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="ws-centre" order={2} defaultSize={open ? 46 : 72} minSize={30} className="flex h-full min-h-0 flex-col overflow-hidden">
          {centre}
        </ResizablePanel>
        {open && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel id="ws-rail-panel" order={3} defaultSize={26} minSize={18} maxSize={45} className="h-full min-h-0">
              <section id="contact-rail-panel" tabIndex={-1} aria-label={t(`panel.rail.${view}`)} className="h-full border-l border-line bg-canvas focus-visible:outline-none">{panel}</section>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      {views.length > 0 && <RightRail views={views} view={view} open={open} onPick={pick} />}
    </div>
  );
}
