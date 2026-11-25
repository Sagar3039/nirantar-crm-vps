import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { adoptTheme, applyTheme, forgetPick, useTheme } from "@/lib/theme";
import { THEME_PROFILE_FIELD, isTheme } from "@/lib/themeModel";

/** Keeps the page in the chosen theme on every route, and brings the theme saved on the person's profile to this device. */
export default function ThemeHost() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const theme = useTheme();
  useLayoutEffect(() => { applyTheme(pathname); }, [theme, pathname]);

  // Once per sign-in (the profile can arrive a moment after the person does): then what they click here wins.
  const uid = user?.uid || null;
  const saved = user?.[THEME_PROFILE_FIELD];
  const last = useRef({ uid: null, taken: false });
  useEffect(() => {
    if (last.current.uid !== uid) {
      if (last.current.uid) forgetPick();
      last.current = { uid, taken: false };
    }
    if (!uid || last.current.taken || !isTheme(saved)) return;
    last.current.taken = true;
    adoptTheme(saved);
  }, [uid, saved]);
  return null;
}
