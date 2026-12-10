/**
 * The Contact view of the Conversations right panel, like GHL's Contact Details: header (avatar, name, open contact,
 * owner, followers, tags), three tabs "All fields" | "DND" | "Actions", and a footer "Created by · Created on" with the
 * audit logs. Every value edits in place and saves on its own: there is no Save button.
 *
 * Only this contact is read (useContactRecord). The open tab is remembered per user (panelModel.panelPrefs).
 */
import { useRef, useState } from "react";
import { History, Mail, MessageSquare, Phone } from "lucide-react";
import { cn } from "@/lib/utils";
import ContactAuditLogDialog from "@/components/contacts/ContactAuditLogDialog";
import ContactChannels from "@/components/conversations/ContactChannels";
import { hasContactChannels } from "@/lib/conversationChannels";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import PanelHeader, { contactName } from "./PanelHeader";
import AllFieldsTab, { PanelSection } from "./AllFieldsTab";
import DndTab from "./DndTab";
import ActionsTab from "./ActionsTab";
import useContactRecord from "./useContactRecord";
import { PANEL_TABS, createdSource, readPanelPrefs, writePanelPrefs } from "./panelModel";

const storage = typeof window !== "undefined" ? window.localStorage : null;

export default function ContactPanel({
  accountId, contact: given, onContactUpdated, members = [], uid, contactHref,
  onClose, onDelete, onCall, onEmail, onSms, chatChannels, onReplyOn,
  dndExtra = null, // node or (record) => node: the contact page adds the consent history under the DND switches
  sections = null, // the contact view's folders (AllFieldsTab)
  showQuickActions = true, // Call / Email / SMS in the footer (the contact page has them in its header)
}) {
  const { t } = useTranslation("conversations");
  const record = useContactRecord({ accountId, contact: given, onContactUpdated });
  const { contact } = record;
  const [tab, setTabState] = useState(() => readPanelPrefs(storage, uid).tab);
  const [audit, setAudit] = useState(false);
  const [channelsOpen, setChannelsOpen] = useState(true);
  const tabRefs = useRef({});

  const setTab = (next) => { setTabState(next); writePanelPrefs(storage, uid, { tab: next }); };

  // Arrow keys move between the tabs (WAI-ARIA tabs pattern); Home / End jump to the ends.
  const tabKeys = (e) => {
    const i = PANEL_TABS.indexOf(tab);
    let j = null;
    if (e.key === "ArrowRight") j = (i + 1) % PANEL_TABS.length;
    if (e.key === "ArrowLeft") j = (i - 1 + PANEL_TABS.length) % PANEL_TABS.length;
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = PANEL_TABS.length - 1;
    if (j === null) return;
    e.preventDefault();
    setTab(PANEL_TABS[j]);
    tabRefs.current[PANEL_TABS[j]]?.focus();
  };

  if (!contact) return null;

  const created = createdSource(contact);
  const createdBy = created.kind === "import"
    ? (created.file ? t("panel.footer.import_file", { file: created.file }) : t("panel.footer.import"))
    : created.kind === "user" ? created.name : t("panel.footer.ui");
  const createdAt = new Date(contact.created_date || contact.created_at || "");
  const createdOn = Number.isNaN(createdAt.getTime()) ? "" : formatDate(createdAt, { year: "numeric", month: "short", day: "numeric" });

  const channels = hasContactChannels(contact, chatChannels) ? (
    <PanelSection id="channels" title={t("context.sections.channels")} open={channelsOpen} onToggle={() => setChannelsOpen((o) => !o)}>
      <ContactChannels contact={contact} chatChannels={chatChannels} onReplyOn={onReplyOn} />
    </PanelSection>
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="contact-panel">
      <PanelHeader accountId={accountId} record={record} members={members} contactHref={contactHref} onClose={onClose} onDelete={onDelete} />

      <div role="tablist" aria-label={t("panel.tabs_label")} onKeyDown={tabKeys} className="flex flex-shrink-0 gap-1 border-b border-line px-2">
        {PANEL_TABS.map((key) => {
          const active = tab === key;
          return (
            <button
              key={key}
              ref={(el) => { tabRefs.current[key] = el; }}
              id={`panel-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`panel-tabpanel-${key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(key)}
              className={cn(
                "relative -mb-px inline-flex h-9 items-center px-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
                "after:absolute after:inset-x-1.5 after:bottom-0 after:h-[2px] after:rounded-full",
                active ? "text-ink after:bg-primary" : "text-ink-3 after:bg-transparent hover:text-ink-2",
              )}
            >
              {t(`panel.tabs.${key}`)}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`panel-tabpanel-${tab}`} aria-labelledby={`panel-tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "fields" && (
          <>
            <AllFieldsTab accountId={accountId} record={record} members={members} sections={sections} />
            {channels && <div className="mt-3">{channels}</div>}
          </>
        )}
        {tab === "dnd" && (
          <>
            <DndTab record={record} />
            {dndExtra && <div className="mt-3">{typeof dndExtra === "function" ? dndExtra(record) : dndExtra}</div>}
          </>
        )}
        {tab === "actions" && <ActionsTab accountId={accountId} record={record} members={members} />}
      </div>

      <div className="flex-shrink-0 space-y-2 border-t border-line px-3 py-2.5">
        {showQuickActions && (onCall || onEmail || onSms) && (
          <div className="flex items-center gap-1.5">
            {[
              { key: "call", label: t("context.call"), hint: t("context.call_contact"), icon: Phone, onClick: onCall },
              { key: "email", label: t("context.email"), hint: t("context.email_contact"), icon: Mail, onClick: onEmail },
              { key: "sms", label: "SMS", hint: t("context.sms_contact"), icon: MessageSquare, onClick: onSms },
            ].filter((b) => b.onClick).map(({ key, label, hint, icon: Icon, onClick }) => (
              <button key={key} type="button" onClick={onClick} aria-label={hint} title={hint}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line-2 px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
                <Icon aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> {label}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-[12px] text-ink-3" data-testid="panel-footer">
          <span className="min-w-0 break-words">
            {t("panel.footer.created_by")} <span className="text-ink-2">{createdBy}</span>
            {createdOn && <> · {t("panel.footer.created_on")} <span className="text-ink-2">{createdOn}</span></>}
          </span>
          <button type="button" onClick={() => setAudit(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
            <History aria-hidden="true" className="h-3 w-3" /> {t("panel.footer.audit_logs")}
          </button>
        </div>
      </div>

      {audit && <ContactAuditLogDialog accountId={accountId} contactId={contact.id} contactName={contactName(contact)} onClose={() => setAudit(false)} />}
    </div>
  );
}
