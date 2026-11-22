import {
  Contact, Target, CalendarCheck, MessageSquare, Workflow, Megaphone, ClipboardList, CreditCard, FileText, Users, Settings,
  Hash, Braces, GitBranch, Calendar, Tag, Image, Plug, Wallet, Layers, ShieldCheck, Mic, Camera, Building2, Box,
  SquarePen, CirclePlus, Trash2, Zap,
} from "lucide-react";

/** Module icon (Module column, filters, drawer). */
export const MODULE_ICON = {
  contacts: Contact, opportunities: Target, appointments: CalendarCheck, conversations: MessageSquare, workflows: Workflow,
  campaigns: Megaphone, forms: ClipboardList, payments: CreditCard, documents: FileText, users: Users, settings: Settings,
  custom_fields: Hash, custom_values: Braces, pipelines: GitBranch, calendars: Calendar, tags: Tag, media: Image,
  integrations: Plug, billing: Wallet, bulk_actions: Layers, security: ShieldCheck, recordings: Mic, snapshots: Camera,
  subaccounts: Building2,
};
export const moduleIcon = (id) => MODULE_ICON[id] || Box;

/** Action icon + text colour by kind (catalog.json `kind`). */
export const ACTION_LOOK = {
  create: { icon: CirclePlus, className: "text-emerald-300" },
  update: { icon: SquarePen, className: "text-blue-400" },
  delete: { icon: Trash2, className: "text-red-300" },
  event: { icon: Zap, className: "text-blue-400" },
};
export const actionLook = (kind) => ACTION_LOOK[kind] || ACTION_LOOK.update;

/** Avatar colours by actor kind (actorView().kind). */
export const AVATAR_TONE = {
  user: "bg-blue-500/15 text-blue-300",
  admin: "bg-amber-500/15 text-amber-300",
  workflow: "bg-fuchsia-500/15 text-fuchsia-300",
  system: "bg-surface-3 text-ink-3",
  api_key: "bg-emerald-500/15 text-emerald-300",
  public: "bg-cyan-500/15 text-cyan-300",
  ai_agent: "bg-violet-500/15 text-violet-300",
  integration: "bg-teal-500/15 text-teal-300",
};
