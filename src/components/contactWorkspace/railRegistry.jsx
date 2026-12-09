/**
 * The panels of the right rail. Each view but "contact" is a file of the Performance agent under
 * src/components/conversations/railPanels/<File>.jsx with a default export
 *
 *     <Panel accountId contactId conversationId onClose />
 *
 * found here by file name (import.meta.glob), so neither side edits the other's files. Until a file lands the rail
 * shows what this app already had for it (the business of the contact, its notes, its opportunities) or a placeholder.
 */
import { lazy } from "react";
import { Bot, Building2, CalendarDays, CreditCard, FileText, ListChecks, StickyNote, Target, User } from "lucide-react";
import ContactOpportunities from "@/components/pipeline/modal/ContactOpportunities";
import { RAIL_VIEWS } from "./panelModel";
import BusinessPanel from "./BusinessPanel";
import NotesFallbackPanel from "./NotesFallbackPanel";

const files = import.meta.glob("../conversations/railPanels/*Panel.jsx");

export const RAIL_ICONS = {
  contact: User,
  associations: Building2,
  opportunities: Target,
  tasks: ListChecks,
  notes: StickyNote,
  appointments: CalendarDays,
  documents: FileText,
  payments: CreditCard,
  "agent-logs": Bot,
};

const lazies = new Map();
/** The Performance agent's component of a view, or null when its file is not there yet. */
export function railComponent(id) {
  const view = RAIL_VIEWS.find((v) => v.id === id);
  const loader = view?.file ? files[`../conversations/railPanels/${view.file}.jsx`] : null;
  if (!loader) return null;
  if (!lazies.has(id)) lazies.set(id, lazy(loader));
  return lazies.get(id);
}

/** What the rail shows for a view while its railPanels file is missing (null: a placeholder). */
export const FALLBACKS = {
  associations: (p) => <BusinessPanel {...p} />,
  notes: (p) => <NotesFallbackPanel accountId={p.accountId} contact={p.contact} />,
  opportunities: (p) => <div className="p-3"><ContactOpportunities accountId={p.accountId} contact={p.contact} assignees={p.members} /></div>,
};
