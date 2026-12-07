/**
 * State and actions behind "Push on this device" (Notifications > Alerts on this device).
 * { support: { state, message }, on, busy, toggle(next), sendTest(link) } - see src/lib/push/pushClient.js.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/lib/AuthContext";
import { t } from "@/i18n";
import { currentPushSupport, disablePush, enablePush, loadPushConfig, pushDeviceStillRegistered, pushOnHere, sendTestPush } from "@/lib/push/pushClient";

export default function usePushDevice() {
  const { user } = useAuth();
  const uid = user?.uid || null;
  const [support, setSupport] = useState(() => currentPushSupport());
  const [on, setOn] = useState(() => pushOnHere(uid));
  const [busy, setBusy] = useState(false);

  // The server's web push key (VAPID): until it is loaded the switch is not judged.
  useEffect(() => {
    if (!uid) return undefined;
    let alive = true;
    loadPushConfig().then(() => {
      if (alive) setSupport(currentPushSupport());
    });
    return () => {
      alive = false;
    };
  }, [uid]);

  // The server drops registrations the push service reports as dead: the switch follows.
  useEffect(() => {
    setOn(pushOnHere(uid));
    if (!uid) return undefined;
    let alive = true;
    pushDeviceStillRegistered(uid).then((registered) => {
      if (alive) setOn(registered);
    });
    return () => {
      alive = false;
    };
  }, [uid]);

  // The permission can change in the browser's site settings while the page is open.
  useEffect(() => {
    const sync = () => setSupport(currentPushSupport());
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const toggle = useCallback(async (next) => {
    if (busy) return;
    setBusy(true);
    try {
      if (next) {
        await enablePush(uid);
        setOn(true);
        toast.success(t("notifications:push_device.on"));
      } else {
        await disablePush();
        setOn(false);
        toast(t("notifications:push_device.off"));
      }
    } catch (err) {
      console.warn("[push] switching failed:", err?.code || err?.message);
      setOn(pushOnHere(uid));
      toast.error(err?.message || t("notifications:push_device.toggle_failed"));
    } finally {
      setBusy(false);
      setSupport(currentPushSupport());
    }
  }, [busy, uid]);

  const sendTest = useCallback(async (link) => {
    setBusy(true);
    try {
      await sendTestPush(link);
      toast.success(t("notifications:push_device.test_sent"));
    } catch (err) {
      console.warn("[push] test failed:", err?.code || err?.message);
      if (err?.code === "failed-precondition" || err?.code === "functions/failed-precondition") {
        // The server no longer has this browser (expired): show it as off so it can be switched on again.
        await disablePush();
        setOn(false);
      }
      toast.error(err?.message || t("notifications:push_device.test_failed"));
    } finally {
      setBusy(false);
    }
  }, []);

  return { support, on, busy, toggle, sendTest };
}
