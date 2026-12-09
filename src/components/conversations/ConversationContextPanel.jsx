/**
 * The right panel of Conversations (GHL): the view the right rail opened, for the open conversation's contact.
 *   - "contact": the contact's details, edited in place (contactPanel/ContactPanel.jsx)
 *   - every other view: the rail panel of that name (contactPanel/railRegistry.jsx), shown under a title bar
 * The parts live in src/components/conversations/contactPanel/; this file only picks the view and gathers the team.
 *
 * view / onViewChange: the rail's view (Conversations keeps it in ?view=). showRail: draw the rail as a row at the top
 * (the phone and narrow-screen drawer, where the column beside the page is not shown).
 */
import { Suspense, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { auth } from "@/lib/firebase";
import { listAssignees } from "@/lib/crmApi";
import { useTranslation } from "@/i18n/react";
import ContactPanel from "./contactPanel/ContactPanel";
import RightRail from "./contactPanel/RightRail";
import { FALLBACKS, railComponent } from "./contactPanel/railRegistry";

/** The sub-account's team for the owner / follower pickers: the page's list, else asked once; always includes me. */
function useTeam(accountId, teamMembers, currentUser) {
  const { t } = useTranslation("conversations");
  const [loaded, setLoaded] = useState([]);
  useEffect(() => {
    if (teamMembers?.length || !accountId) return undefined;
    let alive = true;
    listAssignees(accountId).then((list) => { if (alive && list?.length) setLoaded(list); }).catch(() => {});
    return () => { alive = false; };
  }, [teamMembers?.length, accountId]);

  return useMemo(() => {
    const list = [...(teamMembers || []), ...loaded];
    const u = currentUser || auth.currentUser;
    if (u && !list.some((x) => x.id === u.uid || x.email === u.email)) {
      const me = u.displayName || u.email?.split("@")[0] || t("context.myself");
      list.push({ id: u.uid || "me", email: u.email || "", name: me, full_name: me, role: "Admin" });
    }
    const seen = new Set();
    return list.flatMap((m) => {
      const key = m.email || m.id;
      if (!key || seen.has(key)) return [];
      seen.add(key);
      const name = m.full_name || m.name || m.display_name || (m.first_name ? `${m.first_name} ${m.last_name || ""}`.trim() : m.email);
      return [{ ...m, name, full_name: name }];
    });
  }, [teamMembers, loaded, currentUser, t]);
}

function Placeholder({ title }) {
  const { t } = useTranslation("conversations");
  return (
    <div className="grid place-items-center p-8 text-center" data-testid="rail-placeholder">
      <p className="text-[13px] font-medium text-ink-2">{title}</p>
      <p className="mt-1 max-w-[16rem] text-[12px] text-ink-4">{t("panel.rail.coming")}</p>
    </div>
  );
}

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
    const title = t(`panel.rail.${view}`);
    const Theirs = railComponent(view);
    const fallback = FALLBACKS[view];
    body = (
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
            <Suspense fallback={<p role="status" className="p-4 text-[12px] text-ink-4">{t("panel.loading")}</p>}>
              <Theirs accountId={accountId} contactId={contact.id} conversationId={conversationId} onClose={onClose} />
            </Suspense>
          ) : fallback ? fallback({
            accountId, contact, members, onContactUpdated, allContacts, contactsComplete, onContactsFound, onSelectContact,
          }) : <Placeholder title={title} />}
        </div>
      </div>
    );
  }

  return (
    <aside id="conversation-side-panel" tabIndex={-1} aria-label={t("panel.aria_label")} className="flex h-full w-full flex-col overflow-hidden border-l border-line bg-canvas focus-visible:outline-none">
      {rail}
      <div className="min-h-0 flex-1">{body}</div>
    </aside>
  );
}
