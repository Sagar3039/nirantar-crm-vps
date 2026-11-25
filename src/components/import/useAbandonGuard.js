/**
 * Asks before an import somebody started is thrown away. While `active` (a file was chosen):
 *   leaving the page   a link, the sidebar, a programmatic navigate() and browser Back are held until they answer
 *   closing the tab    the browser's own "Leave site?" prompt (beforeunload)
 *   confirmLeave()     the same question for the screen's own Cancel / X / Escape / Back / click outside
 * Moving within the same page (only ?tab= or #... changes) is never held. `running`: the import is being saved, which
 * goes on whatever page is open, so only closing the tab is held.
 *
 *   const { confirmLeave, release } = useAbandonGuard({ active: Boolean(file), description: "Nothing has been imported yet. ..." });
 *   const close = async () => { if (await confirmLeave()) onClose(); };
 *   release() before leaving because the import was started: nothing is asked any more
 *
 * The app uses <BrowserRouter>, which has no useBlocker: the router's own push / replace are wrapped, and a Back is
 * undone (the router never sees it) until it is confirmed.
 */
import { useCallback, useContext, useEffect, useRef } from "react";
import { UNSAFE_LocationContext, UNSAFE_NavigationContext } from "react-router-dom";
import { confirmAction } from "@/components/app/confirm";

const pathOf = (to) => {
  if (to && typeof to === "object") return to.pathname;
  return String(to ?? "").replace(/[?#].*$/, "") || undefined;
};

export default function useAbandonGuard({
  active: started, running = false, title = "Cancel this import?", description = "Nothing has been imported yet.", confirmText = "Yes, Cancel Import", cancelText = "Keep Editing",
}) {
  const active = Boolean(started) && !running;
  const holdTab = Boolean(started) || running;
  const navigator = useContext(UNSAFE_NavigationContext)?.navigator || null;
  const location = useContext(UNSAFE_LocationContext)?.location || null;
  const released = useRef(false); // confirmed: nothing is held any more
  const asking = useRef(null);
  const text = useRef(null);
  text.current = { title, description, confirmText, cancelText };
  const activeRef = useRef(active);
  activeRef.current = active;

  const confirmLeave = useCallback(async () => {
    if (!activeRef.current || released.current) return true;
    if (asking.current) return false; // the question is already on screen
    asking.current = confirmAction(text.current);
    const yes = await asking.current;
    asking.current = null;
    if (yes) released.current = true;
    return yes;
  }, []);

  useEffect(() => { if (active) released.current = false; }, [active]);

  useEffect(() => {
    if (!holdTab) return undefined;
    const warn = (e) => {
      if (released.current && activeRef.current) return undefined;
      e.preventDefault();
      e.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [holdTab]);

  // Links and navigate()
  useEffect(() => {
    if (!active || !navigator) return undefined;
    const original = { push: navigator.push, replace: navigator.replace };
    const held = {};
    for (const how of ["push", "replace"]) {
      held[how] = (...args) => {
        const here = navigator.location?.pathname ?? window.location.pathname;
        const to = pathOf(args[0]);
        if (released.current || to === undefined || to === here) return original[how].apply(navigator, args);
        confirmLeave().then((yes) => { if (yes) original[how].apply(navigator, args); });
        return undefined;
      };
      navigator[how] = held[how];
    }
    return () => {
      for (const how of ["push", "replace"]) if (navigator[how] === held[how]) navigator[how] = original[how];
    };
  }, [active, navigator, confirmLeave]);

  // Browser Back / Forward. Entries of this app carry their position (history.state.idx), so it can be undone exactly.
  const position = useRef(null);
  useEffect(() => { position.current = window.history.state?.idx ?? null; }, [location, active]);
  useEffect(() => {
    if (!active) return undefined;
    const path = window.location.pathname;
    let undone = null; // resolves when the undo has happened
    const onPop = (e) => {
      if (undone) {
        e.stopImmediatePropagation();
        undone();
        undone = null;
        return;
      }
      if (released.current || window.location.pathname === path) return;
      const to = window.history.state?.idx;
      const delta = Number.isInteger(to) && Number.isInteger(position.current) && to !== position.current ? to - position.current : -1;
      e.stopImmediatePropagation(); // before the router's listener: this one runs in the capture phase
      const back = new Promise((resolve) => { undone = resolve; });
      window.history.go(-delta);
      Promise.all([confirmLeave(), back]).then(([yes]) => { if (yes) window.history.go(delta); });
    };
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, [active, confirmLeave]);

  const release = useCallback(() => { released.current = true; }, []);
  return { confirmLeave, release };
}
