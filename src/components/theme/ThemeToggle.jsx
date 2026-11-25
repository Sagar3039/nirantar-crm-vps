import { doc, updateDoc } from "firebase/firestore";
import { Moon, Sun } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { pickTheme, useTheme } from "@/lib/theme";
import { THEME_PROFILE_FIELD, otherTheme } from "@/lib/themeModel";

/** Saved on the person's profile too, so their other devices open in the same theme. This device already has it. */
function saveToProfile(next) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  updateDoc(doc(db, "Users", uid), { [THEME_PROFILE_FIELD]: next }).catch(() => {});
}

/** The sun / moon in the top bar, beside "?": switches the whole CRM between dark and light. */
export default function ThemeToggle() {
  const theme = useTheme();
  const next = otherTheme(theme);
  const label = next === "light" ? "Switch to light mode" : "Switch to dark mode";
  const Icon = next === "light" ? Sun : Moon;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => { pickTheme(next); saveToProfile(next); }}
      className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
    >
      <Icon aria-hidden="true" className="h-4 w-4" />
    </button>
  );
}
