/** Turns on the CRM's motion (src/motion.css) while the CRM is on screen. */
import { useEffect } from "react";
import { startGlide } from "./glide.js";
import { preloadPage } from "@/lib/lazyWithRetry";
import { pageKey } from "@/lib/pageShapes";

/** Pointing at a sidebar link fetches that page's code, so it is usually there by the time of the click. */
function warmOnHover(e) {
  const a = e.target?.closest?.('aside a[href^="/"]');
  if (a) preloadPage(pageKey(new URL(a.href).pathname));
}

export function useAppMotion(active) {
  useEffect(() => {
    if (!active) return undefined;
    document.documentElement.setAttribute("data-app-motion", "");
    const stopGlide = startGlide();
    document.addEventListener("pointerover", warmOnHover, { passive: true });
    return () => {
      document.documentElement.removeAttribute("data-app-motion");
      stopGlide();
      document.removeEventListener("pointerover", warmOnHover);
    };
  }, [active]);
}
