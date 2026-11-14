import { useEffect, useState } from "react";

/**
 * true while someone can actually be looking at the page: the tab is visible AND the window has focus.
 * A conversation left open on a second monitor while the person works in another app is not being read, so a message
 * that arrives then must stay unread (and show in the badge / tab title) until they come back.
 * Focus is tracked from events only (assumed focused until a blur is seen) so embedded or test environments that
 * never report focus are not treated as "away".
 */
export default function usePageAttention() {
  const [visible, setVisible] = useState(() => (typeof document === "undefined" ? true : document.visibilityState !== "hidden"));
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState !== "hidden");
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
  return visible && focused;
}
