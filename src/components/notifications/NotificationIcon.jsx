import {
  Bell, Building2, CalendarCheck, CalendarX, CircleDollarSign, ClipboardList, CreditCard, FileText, GitBranch, KeyRound, LifeBuoy, Lightbulb,
  Layers, MailWarning, MessageSquare, PhoneMissed, Share2, ShieldCheck, SquareCheck, Star, Trash2, Unplug, UserCheck, UserPlus, Workflow,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { categoryOf } from "./notificationUtils";

/** One icon per notification type (functions write these; "workflow" is the automation "Internal notification"). */
const TYPE_ICON = {
  new_lead: UserPlus,
  contact_assigned: UserCheck,
  new_deal: GitBranch,
  deal_assigned: UserCheck,
  appointment_booked: CalendarCheck,
  appointment_cancelled: CalendarX,
  task_assigned: SquareCheck,
  client_reply: MessageSquare,
  document: FileText,
  form_submitted: ClipboardList,
  payment_received: CircleDollarSign,
  payment_failed: CreditCard,
  estimate_answered: FileText,
  social_post_failed: Share2,
  connection_lost: Unplug,
  review_received: Star,
  missed_call: PhoneMissed,
  subaccount_created: Building2,
  access_request: KeyRound,
  access_request_resolved: ShieldCheck,
  account_deletion: Trash2,
  suggestion_update: Lightbulb,
  suggestion_answer: Lightbulb,
  suggestion_new: Lightbulb,
  support_reply: LifeBuoy,
  support_status: LifeBuoy,
  support_new: LifeBuoy,
  email_paused: MailWarning,
  bulk_action: Layers,
  workflow: Workflow,
  internal: Workflow,
};

/** Unknown types that still fit a category get that category's icon. */
const CATEGORY_ICON = {
  leads: UserPlus,
  messages: MessageSquare,
  appointments: CalendarCheck,
  tasks: SquareCheck,
  opportunities: GitBranch,
  documents: FileText,
  payments: CircleDollarSign,
  access: KeyRound,
  suggestions: Lightbulb,
  support: LifeBuoy,
};

/** Types that mean something went wrong get a warm tint; everything else stays neutral. */
const TONE = {
  payment_failed: "text-red-400",
  missed_call: "text-amber-400",
  appointment_cancelled: "text-amber-400",
  social_post_failed: "text-amber-400",
  connection_lost: "text-amber-400",
  account_deletion: "text-red-400",
  email_paused: "text-amber-400",
};

export function iconForType(type) {
  return TYPE_ICON[type] || CATEGORY_ICON[categoryOf(type)] || Bell;
}

/** The small square icon tile shown next to a notification. */
export default function NotificationIcon({ type, className, size = "md" }) {
  const Icon = iconForType(type);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid flex-shrink-0 place-items-center rounded-md border border-line bg-surface-2",
        size === "sm" ? "h-6 w-6" : "h-7 w-7",
        className
      )}
    >
      <Icon className={cn(size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5", TONE[type] || "text-ink-3")} />
    </span>
  );
}
