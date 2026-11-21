/**
 * The installable app's plumbing for the signed-in app (mounted once in App.jsx, inside the router). Renders nothing.
 *
 *   - Links the web app manifest on the app's own pages (not on visitor pages such as checkout or booking, and never
 *     on a customer's domain), and switches it to the agency's white label once the person's agency is known.
 *   - Registers the service worker a few seconds after start (it must not compete with the first screen) and shows
 *     "New version available - Reload" when a newer build is waiting.
 *   - Opens the page of a clicked push notification in this tab (message from the service worker).
 *   - Keeps this browser's push registration current for whoever is signed in (src/lib/push/pushClient.js).
 */
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { isVisitorPath } from "@/lib/publicPaths";
import { applyBrandedManifest, ensureManifestLink, removeManifestLink } from "@/lib/pwa/manifestLink";
import { applyUpdate, onUpdateAvailable, pwaHostAllowed, registerServiceWorker, serviceWorkerEnabled } from "@/lib/pwa/serviceWorker";
import "@/lib/pwa/installPrompt"; // starts listening for the browser's install prompt
import { readPushState } from "@/lib/push/pushModel";
import { safeLink } from "@/components/notifications/notificationUtils";

const REGISTER_DELAY_MS = 4000;

export default function PwaHost() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const uid = user?.uid || null;
  const agencyId = user?.agency_id || null;
  const installable = pwaHostAllowed() && !isVisitorPath(pathname);

  // The manifest: on the app's own pages only.
  useEffect(() => {
    if (installable) ensureManifestLink();
    else removeManifestLink();
  }, [installable]);

  // White label: the agency's app name, colour and icon for the installed app.
  useEffect(() => {
    if (!installable || !uid || !agencyId) return undefined;
    let undo = null;
    let alive = true;
    getDoc(doc(db, "Agency", agencyId))
      .then((snap) => {
        if (alive && snap.exists()) undo = applyBrandedManifest(snap.data());
      })
      .catch(() => {}); // not readable (e.g. invited from another agency): the default manifest stays
    return () => {
      alive = false;
      undo?.();
    };
  }, [installable, uid, agencyId]);

  // Service worker + "New version available".
  useEffect(() => {
    if (!serviceWorkerEnabled()) return undefined;
    const off = onUpdateAvailable(() => {
      toast("A new version of the app is available.", {
        id: "pwa-update",
        duration: Infinity,
        action: { label: "Reload", onClick: () => applyUpdate() },
      });
    });
    const timer = setTimeout(() => { registerServiceWorker(); }, REGISTER_DELAY_MS);
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);

  // A push notification was clicked while this tab was open: show its page here.
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.serviceWorker) return undefined;
    const sw = navigator.serviceWorker;
    const onMessage = (e) => {
      if (e.data?.type !== "nirantar:open") return;
      const link = safeLink(e.data.link);
      if (link) navigate(link);
      e.ports?.[0]?.postMessage({ ok: Boolean(link) });
    };
    sw.addEventListener("message", onMessage);
    sw.startMessages?.();
    return () => sw.removeEventListener("message", onMessage);
  }, [navigate]);

  // Push registration of this browser follows whoever is signed in.
  useEffect(() => {
    if (!readPushState()) return undefined; // push was never switched on here: nothing to load
    let alive = true;
    const timer = setTimeout(() => {
      import("@/lib/push/pushClient")
        .then((m) => (alive ? m.syncPushDevice(uid) : null))
        .catch((err) => console.debug("[push] device sync skipped:", err?.code || err?.message));
    }, REGISTER_DELAY_MS + 1000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [uid]);

  return null;
}
