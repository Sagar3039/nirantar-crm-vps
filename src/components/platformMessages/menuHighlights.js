/**
 * Menu highlights (System workflows / broadcasts with "In-app highlight -> highlighted menu item"): a tiny store the
 * app shell's PlatformMessagesHost fills and every sidebar's MenuHighlightDot reads, so no provider has to wrap the
 * sidebars. Map<menu path, message>.
 */
import { useSyncExternalStore } from "react";

let current = new Map();
const listeners = new Set();

export function setMenuHighlights(map) {
  current = map instanceof Map ? map : new Map();
  for (const l of listeners) l();
}
export const getMenuHighlights = () => current;
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
export const useMenuHighlights = () => useSyncExternalStore(subscribe, getMenuHighlights, getMenuHighlights);
