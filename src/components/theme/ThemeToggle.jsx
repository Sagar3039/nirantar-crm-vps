import { Moon, Sun, SunMoon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { auth } from "@/lib/firebase";
import { writeOwnProfile } from "@/lib/tenancyWrites";
import { pickTheme, useTheme } from "@/lib/theme";
import { THEMES, THEME_PARTS, THEME_PROFILE_FIELD, isTheme } from "@/lib/themeModel";
import { useTranslation } from "@/i18n/react";

/** Saved on the person's profile too, so their other devices open in the same theme. This device already has it. */
function saveToProfile(next) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  writeOwnProfile(uid, { [THEME_PROFILE_FIELD]: next }, { merge: false }).catch(() => {});
}

/** Fixed colors: the preview shows each look whatever the menu itself is drawn in. */
const SWATCH = {
  dark: { nav: "#141516", bar: "#101112", content: "#0b0c0d", line: "#3e3e44", ink: "#8a8f98" },
  light: { nav: "#ffffff", bar: "#ffffff", content: "#eceef2", line: "#c3c8d1", ink: "#9aa1ad" },
};

/** A tiny picture of the layout: sidebar on the left, top bar, page content. */
export function ThemePreview({ theme }) {
  const { nav, content } = THEME_PARTS[theme];
  const n = SWATCH[nav];
  const c = SWATCH[content];
  return (
    <span
      aria-hidden="true"
      data-preview={theme}
      className="relative block h-6 w-9 flex-shrink-0 overflow-hidden rounded-[4px] ring-1 ring-line-2"
      style={{ backgroundColor: c.content }}
    >
      <span className="absolute inset-y-0 left-0 w-2.5" style={{ backgroundColor: n.nav, borderRight: `1px solid ${n.line}` }} />
      <span className="absolute left-2.5 right-0 top-0 h-[6px]" style={{ backgroundColor: n.bar, borderBottom: `1px solid ${n.line}` }} />
      <span className="absolute left-[3px] top-[4px] h-[2px] w-[4px] rounded-full" style={{ backgroundColor: n.ink }} />
      <span className="absolute left-[3px] top-[8px] h-[2px] w-[4px] rounded-full" style={{ backgroundColor: n.ink }} />
      <span className="absolute left-[14px] top-[10px] h-[2px] w-[12px] rounded-full" style={{ backgroundColor: c.ink }} />
      <span className="absolute left-[14px] top-[14px] h-[2px] w-[16px] rounded-full" style={{ backgroundColor: c.line }} />
    </span>
  );
}

const ICON = { dark: Moon, light: Sun, "dark-nav": SunMoon, "light-nav": SunMoon };

/**
 * The theme menu in the top bar, beside "?": dark, light, dark navigation with light content, light navigation with dark
 * content. A Radix radio menu: arrow keys move, Enter or Space picks, Escape closes; the picked one is aria-checked.
 */
export default function ThemeToggle() {
  const theme = useTheme();
  const { t: tx } = useTranslation("shell"); // `t` is the theme in the list below
  const nameOf = (id) => tx(`topbar.theme.names.${isTheme(id) ? id : "dark"}`);
  const label = tx("topbar.theme.button", { name: nameOf(theme) });
  const Icon = ICON[theme] || Moon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={tx("topbar.theme.title")}
          data-theme-menu=""
          className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
        >
          <Icon aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-1">
        <DropdownMenuLabel className="eyebrow px-2 py-1.5">{tx("topbar.theme.title")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(next) => {
            if (!isTheme(next) || next === theme) return;
            pickTheme(next);
            saveToProfile(next);
          }}
        >
          {THEMES.map((t) => (
            <DropdownMenuRadioItem key={t} value={t} className="cursor-pointer gap-3 py-2 text-[13px]">
              <ThemePreview theme={t} />
              <span className="text-ink">{nameOf(t)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
