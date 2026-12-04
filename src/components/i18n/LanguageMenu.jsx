import { Languages } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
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
import { notePick, setLanguage } from "@/i18n";
import { ENABLED_LANGUAGES, LANGUAGE_PROFILE_FIELD, languageInfo } from "@/i18n/languages";

/**
 * The language menu in the top bar, beside the theme menu: each language in its own name and script ("Español",
 * not "Spanish"). The switch shows at once; the choice is kept on this device and saved on the person's profile so
 * their other devices follow. If the profile can't be saved the switch still stands here, and they are told.
 * A Radix radio menu: arrow keys move, Enter or Space picks, Escape closes; the picked one is aria-checked.
 */
export default function LanguageMenu() {
  const { t, i18n } = useTranslation("common");
  const current = i18n.resolvedLanguage || i18n.language;
  const name = languageInfo(current)?.nativeName || current;
  if (ENABLED_LANGUAGES.length < 2) return null;

  const choose = async (code) => {
    if (code === current) return;
    notePick();
    const ok = await setLanguage(code);
    if (!ok) return;
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    try {
      await writeOwnProfile(uid, { [LANGUAGE_PROFILE_FIELD]: code }, { merge: false });
    } catch {
      toast.error(i18n.t("common:language.save_failed"));
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("language.button_label", { name })}
          title={t("language.menu_title")}
          data-language-menu=""
          className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
        >
          <Languages aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 p-1">
        <DropdownMenuLabel className="eyebrow px-2 py-1.5">{t("language.menu_title")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current} onValueChange={choose}>
          {ENABLED_LANGUAGES.map((l) => (
            <DropdownMenuRadioItem key={l.code} value={l.code} lang={l.code} dir={l.dir} className="cursor-pointer py-2 text-[13px]">
              <span className="text-ink">{l.nativeName}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
