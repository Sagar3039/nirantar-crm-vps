/**
 * The right panel of Conversations (GHL): the view the right rail opened, for the open conversation's contact.
 *   - "contact": the contact's details, edited in place (contactWorkspace/ContactPanel.jsx)
 *   - every other view: the rail panel of that name (contactWorkspace/railRegistry.jsx), shown under a title bar
 * The parts live in src/components/contactWorkspace/; this file only picks the view and gathers the team.
 *
 * view / onViewChange: the rail's view (Conversations keeps it in ?view=). showRail: draw the rail as a row at the top
 * (the phone and narrow-screen drawer, where the column beside the page is not shown).
 */
import { auth } from "@/lib/firebase";
import ContactPanel from "@/components/contactWorkspace/ContactPanel";
import RightRail from "@/components/contactWorkspace/RightRail";
import RailPanelHost from "@/components/contactWorkspace/RailPanelHost";
import { FALLBACKS } from "@/components/contactWorkspace/railRegistry";
import useTeam from "@/components/contactWorkspace/useTeam";
import { useTranslation } from "@/i18n/react";

export default function ConversationContextPanel({
  contact,
  accountId,
  conversationId = null,
  onContactUpdated,
  onClose,
  visible = true,
  view = "contact",
  onViewChange,
  showRail = false,
  allContacts = [],
  contactsComplete = true,
  onContactsFound,
  teamMembers = [],
  currentUser = null,
  onDelete,
  contactHref,
  onSelectContact,
  onCall,
  onEmail,
  onSms,
  chatChannels = [],
  onReplyOn,
}) {
  const { t } = useTranslation("conversations");
  const members = useTeam(accountId, teamMembers, currentUser);
  const uid = (currentUser || auth.currentUser)?.uid || "";
  if (!visible || !contact) return null;

  const pickView = (id) => onViewChange?.(id);
  const rail = showRail ? <RightRail orientation="horizontal" view={view} open onPick={pickView} /> : null;

  let body;
  if (view === "contact") {
    body = (
      <ContactPanel
        key={contact.id}
        accountId={accountId}
        contact={contact}
        onContactUpdated={onContactUpdated}
        members={members}
        uid={uid}
        contactHref={contactHref}
        onClose={onClose}
        onDelete={onDelete}
        onCall={onCall}
        onEmail={onEmail}
        onSms={onSms}
        chatChannels={chatChannels}
        onReplyOn={onReplyOn}
      />
    );
  } else {
    const fallback = FALLBACKS[view];
    body = (
      <RailPanelHost view={view} accountId={accountId} contactId={contact.id} conversationId={conversationId} onClose={onClose}
        fallback={fallback ? fallback({ accountId, contact, members, onContactUpdated, allContacts, contactsComplete, onContactsFound, onSelectContact }) : null} />
    );
  }

  return (
    <aside id="conversation-side-panel" tabIndex={-1} aria-label={t("panel.aria_label")} className="flex h-full w-full flex-col overflow-hidden border-l border-line bg-canvas focus-visible:outline-none">
      {rail}
      <div className="min-h-0 flex-1">{body}</div>
    </aside>
  );
}
