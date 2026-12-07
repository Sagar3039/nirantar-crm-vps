import { useLocation, useNavigate } from "react-router-dom";
import { BookOpen, CircleHelp, Headset, Lightbulb } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HELP_CENTER_URL } from "@/lib/helpCenter";
import { useTranslation } from "@/i18n/react";

/**
 * The "?" in the top bar, beside notes and notifications: Help Center (the public docs site, in a new tab), Customer
 * Support and Suggest an Improvement. Open to every
 * role and plan. `supportPath` / `suggestionsPath`: where they open in this part of the app (sub-account, agency,
 * platform). Suggest an Improvement opens the board with the form on top; `from` is the page the person was on, kept
 * (without ids) on what they post.
 */
export default function HelpMenu({ supportPath, suggestionsPath }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { t } = useTranslation("shell");

  const items = [
    {
      key: "docs", icon: BookOpen, label: t("topbar.help.docs"), hint: t("topbar.help.docs_hint"),
      open: () => window.open(HELP_CENTER_URL, "_blank", "noopener,noreferrer"),
    },
    {
      key: "support", icon: Headset, label: t("topbar.help.support"), hint: t("topbar.help.support_hint"),
      open: () => navigate(supportPath, { state: { from: pathname } }),
    },
    {
      key: "suggest", icon: Lightbulb, label: t("topbar.help.suggest"), hint: t("topbar.help.suggest_hint"),
      open: () => navigate(suggestionsPath, { state: { suggest: true, from: pathname } }),
    },
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("topbar.help.title")}
          title={t("topbar.help.title")}
          className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink data-[state=open]:bg-surface-3 data-[state=open]:text-ink"
        >
          <CircleHelp aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-1">
        <DropdownMenuLabel className="eyebrow px-2 py-1.5">{t("topbar.help.title")}</DropdownMenuLabel>
        {items.map(({ key, icon: Icon, label, hint, open }) => (
          <DropdownMenuItem key={key} onSelect={open} className="flex cursor-pointer items-start gap-2.5 px-2 py-2">
            <span className="mt-0.5 grid h-7 w-7 flex-shrink-0 place-items-center rounded-md bg-surface-3">
              <Icon aria-hidden="true" className="h-3.5 w-3.5 text-ink-2" />
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-ink">{label}</span>
              <span className="block text-[12px] text-ink-3">{hint}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
