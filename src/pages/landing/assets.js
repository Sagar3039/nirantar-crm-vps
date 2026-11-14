/**
 * Files the landing page needs from the Taste kit (public/taste/assets). Shared by LandingPage (which
 * applies them) and main.jsx (which starts downloading all of them in parallel the moment "/" is
 * requested, so nothing waits on a chain of imports).
 */
export const BASE = "/taste/assets/";

export const STYLES = [
  "https://fonts.googleapis.com/css2?family=Manrope:wght@400..700&family=JetBrains+Mono:wght@400..500&display=swap",
  "system.css",
  "ui/base.css",
  "ui/cards.css",
  "motion/motion.css",
  "layout/layout.css",
  "icons/icon.css",
  "diagrams/diagram.css",
  "ui/window/fragment.css",
  "ui/chat/fragment.css",
  "ui/notify/fragment.css",
  "ui/stat/fragment.css",
  "ui/toggles/fragment.css",
  "ui/checklist/fragment.css",
];

/** Entry modules the page starts. */
export const MODULES = ["system.js", "motion/motion.js", "layout/layout.js", "diagrams/mount.js"];

/** Modules those entries import later on (preloaded so they don't arrive in waves). */
const MODULE_DEPS = [
  "diagrams/diagram.js",
  "ui/ui.js",
  "moments/moments.js",
  "ui/window/fragment.js",
  "ui/chat/fragment.js",
  "ui/notify/fragment.js",
  "ui/stat/fragment.js",
  "ui/checklist/fragment.js",
  "ui/toggles/fragment.js",
];

let preloaded = false;
/** Start every kit download now (no execution, no styles applied yet). Safe to call more than once. */
export function preloadLandingAssets() {
  if (preloaded || typeof document === "undefined") return;
  preloaded = true;
  const add = (attrs) => {
    const el = document.createElement("link");
    Object.assign(el, attrs);
    document.head.appendChild(el);
  };
  for (const s of STYLES) {
    if (s.startsWith("http")) continue; // the font stylesheet is already linked from index.html
    add({ rel: "preload", as: "style", href: BASE + s });
  }
  for (const m of [...MODULES, ...MODULE_DEPS]) add({ rel: "modulepreload", href: BASE + m });
}
