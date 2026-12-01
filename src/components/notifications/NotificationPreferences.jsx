import { useEffect, useId, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { doc, onSnapshot } from "firebase/firestore";
import { writeOwnProfile } from "@/lib/tenancyWrites";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { desktopPermission, desktopSupported, playChime, requestDesktopPermission, testDesktopNotification } from "./notificationAlerts";
import { isPermissionDenied } from "./notificationsApi";
import { EMAIL_SWITCHES, notificationsPathFor, staffPrefOn, useAlertPrefs } from "./notificationUtils";
import usePushDevice from "./usePushDevice";

function ToggleRow({ label, hint, checked, onChange, disabled, indent = false, locked = false, children }) {
  const id = useId();
  const depth = indent === true ? 1 : Number(indent) || 0;
  return (
    <div className={cn("flex items-start justify-between gap-4 py-2.5", depth === 1 && "pl-4", depth >= 2 && "pl-8")}>
      <div className="min-w-0">
        <label htmlFor={id} className={cn("flex items-center gap-1.5 text-[13px] font-medium", disabled ? "text-ink-4" : "text-ink-2")}>
          {label}
          {locked && (
            <>
              <Lock aria-hidden="true" className="h-3 w-3 text-ink-4" />
              <span className="sr-only">(locked)</span>
            </>
          )}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="mt-0.5 text-[12px] text-ink-3">
            {hint}
          </p>
        )}
        {children}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} className="mt-0.5" />
    </div>
  );
}

/** "Alerts on this device": toasts, desktop notifications and sound, stored in this browser only. */
function DeviceAlerts() {
  const [prefs, setPrefs] = useAlertPrefs();
  const [permission, setPermission] = useState(() => desktopPermission());

  // The person can change the permission in the browser's site settings while the page is open.
  useEffect(() => {
    const sync = () => setPermission(desktopPermission());
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const desktopOn = prefs.desktop && permission === "granted";

  const toggleDesktop = async (on) => {
    if (!on) {
      setPrefs({ desktop: false });
      return;
    }
    if (!desktopSupported()) {
      toast.error("This browser doesn't support desktop notifications.");
      return;
    }
    if (permission === "denied") {
      toast.error("Desktop notifications are blocked for this site. Allow them in your browser's site settings, then switch this on again.");
      return;
    }
    const result = permission === "granted" ? "granted" : await requestDesktopPermission();
    setPermission(result);
    if (result === "granted") {
      // Proves this browser can show them (Chrome on Android only allows installed apps to): a short confirmation.
      if (!testDesktopNotification()) {
        setPermission(desktopPermission());
        setPrefs({ desktop: false });
        toast.error("This browser only shows notifications from installed apps, so desktop notifications aren't available here.");
        return;
      }
      setPrefs({ desktop: true });
      toast.success("Desktop notifications are on for this browser.");
    } else {
      toast("Desktop notifications weren't allowed.");
    }
  };

  const toggleSound = (on) => {
    setPrefs({ sound: on });
    if (on) playChime(); // a preview, and the click unlocks audio for later
  };

  const desktopHint =
    permission === "unsupported"
      ? "Not available in this browser."
      : permission === "denied"
        ? "Blocked in this browser's site settings. Allow notifications for this site to use them."
        : "Shown by your computer when this tab is in the background.";

  return (
    <Section title="Alerts on this device" description="Only affects this browser.">
      <div className="divide-y divide-line">
        <ToggleRow
          label="Pop-up in the app"
          hint="A short message in the corner when a new notification arrives."
          checked={prefs.toast}
          onChange={(v) => setPrefs({ toast: v })}
        />
        <ToggleRow
          label="Desktop notifications"
          hint={desktopHint}
          checked={desktopOn}
          onChange={toggleDesktop}
          disabled={permission === "unsupported"}
        />
        <ToggleRow label="Sound" hint="A soft chime when a new notification arrives." checked={prefs.sound} onChange={toggleSound} />
        <PushDeviceToggle />
      </div>
    </Section>
  );
}

/**
 * "Push on this device": registers this browser for push (src/lib/push/pushClient.js). The notification permission
 * is asked only when the person switches it on. Fails closed (switched off, with the reason) when the build has no
 * web push key, the browser can't do push, or iOS needs the app on the Home Screen first.
 */
function PushDeviceToggle() {
  const { support, on, busy, toggle, sendTest } = usePushDevice();
  const { accountId } = useParams();
  const { pathname } = useLocation();
  const blocked = support.state !== "ok";
  const hint = on
    ? "On for this browser: alerts arrive even when the app is closed. Choose which ones under Push notifications below."
    : blocked
      ? support.message
      : "Alerts on this phone or computer even when the app is closed. Your browser asks for permission first.";
  return (
    <ToggleRow label="Push on this device" hint={hint} checked={on} onChange={toggle} disabled={busy || (blocked && !on)}>
      {on && (
        <Button type="button" variant="outline" size="sm" className="mt-2" disabled={busy} onClick={() => sendTest(notificationsPathFor(pathname))}>
          Send a test notification
        </Button>
      )}
      {!on && support.state === "ios-install-first" && accountId && (
        <Link to={`/account/${accountId}/mobile-app`} className="mt-2 inline-block text-[12.5px] font-medium text-blue-300 hover:text-blue-200">
          How to add the app to your Home Screen
        </Link>
      )}
    </ToggleRow>
  );
}

const ADMIN_ROLES = ["sub_account_admin", "sub_account_owner", "subaccount_admin"];

const ACCOUNT_ITEMS = [
  { key: "in_app", label: "Notifications in the bell", hint: "Leads, opportunities, bookings, replies and tasks assigned to you." },
  { key: "unassigned", label: "Unassigned items", hint: "New leads, replies and bookings that nobody is assigned to yet.", adminOnly: true, parent: "in_app" },
  // functions/src/push/prefs.js: a push for each bell entry, on the devices where push is switched on.
  { key: "push", label: "Push notifications", hint: "Sends what lands in your bell to the phones and computers where you switched on push.", parent: "in_app" },
  { key: "push_leads", label: "New leads and form submissions", parent: "push" },
  { key: "push_messages", label: "New messages and missed calls", parent: "push" },
  { key: "push_appointments", label: "Appointments booked or cancelled", parent: "push" },
  { key: "push_tasks", label: "Tasks assigned to me", parent: "push" },
  { key: "push_payments", label: "Payments received or failed", parent: "push" },
  { key: "push_deals", label: "Opportunities", parent: "push" },
  { key: "push_other", label: "Everything else", hint: "Documents, workflow alerts and access requests.", parent: "push" },
  // functions/src/lib/notifyEmail.js: the same events by email. Several at once arrive as one email.
  { key: "email", label: "Email notifications", hint: "Master switch for the emails below. When a lot happens at once, you get one email about all of it." },
  ...EMAIL_SWITCHES.map((s) => ({ ...s, parent: "email" })),
  // Texts are paid from the sub-account's phone (Twilio) balance, so only admins switch them on for themselves.
  { key: "sms", label: "Text me when one of my contacts replies", hint: "Sent to the phone number on your profile.", adminManaged: true },
  // functions/src/billing/notices.js: the only optional billing alert (receipts and payment problems always go out).
  { key: "low_balance", label: "Low wallet balance", hint: "Bell and email alerts when a wallet you manage runs low. Receipts and payment problems are always sent.", adminOnly: true },
];

/** The switches an item sits under, nearest first ("push_leads" -> ["push", "in_app"]). */
function parentsOf(key) {
  const out = [];
  let item = ACCOUNT_ITEMS.find((i) => i.key === key);
  while (item?.parent && !out.includes(item.parent)) {
    out.push(item.parent);
    item = ACCOUNT_ITEMS.find((i) => i.key === item.parent);
  }
  return out;
}

/**
 * The person's own Users/{uid}.notifications switches (the same ones My Staff > Notification Settings edits).
 * firestore.rules let a user update their own profile except privileged fields, and `notifications` is not one.
 */
function AccountAlerts() {
  const { user } = useAuth();
  const { accountId } = useParams();
  const uid = user?.uid || null;
  // Unassigned items go to admins (account-wide, or admin of any one sub-account).
  const isAdmin = Boolean(
    user?.isPlatformAdmin || user?.isAgencyOwner || user?.isSubAccountAdmin
      || Object.values(user?.subaccount_access || {}).some((a) => ADMIN_ROLES.includes(a?.role))
  );
  const [prefs, setPrefs] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | ready | readonly
  const [saving, setSaving] = useState("");

  useEffect(() => {
    if (!uid) return undefined;
    setStatus("loading");
    return onSnapshot(
      doc(db, "Users", uid),
      (snap) => {
        const data = snap.exists() ? snap.data() : {};
        setPrefs(data.notifications && typeof data.notifications === "object" ? data.notifications : {});
        setStatus((s) => (s === "readonly" ? s : "ready"));
      },
      (err) => {
        console.warn("[notifications] could not read notification settings:", err?.code || err?.message);
        setStatus("readonly");
      }
    );
  }, [uid]);

  const toggle = async (key, value) => {
    if (!uid || !prefs) return;
    const before = prefs;
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    setSaving(key);
    try {
      // the VPS (which sends the bell / e-mail alerts of VPS sub-accounts) first once the app runs there, then Firestore
      await writeOwnProfile(uid, { notifications: next }, { merge: false, label: "Notification settings" });
    } catch (err) {
      console.warn("[notifications] saving notification settings failed:", err?.code || err?.message);
      setPrefs(before);
      if (isPermissionDenied(err)) {
        setStatus("readonly");
        toast.error("Your admin manages these alerts in Settings > My Staff.");
      } else {
        toast.error("Couldn't save the setting. Try again.");
      }
    } finally {
      setSaving("");
    }
  };

  if (status === "readonly") {
    return (
      <Section title="What you're notified about">
        <p className="text-[12.5px] text-ink-3">Your admin manages email and SMS alerts in Settings &gt; My Staff.</p>
      </Section>
    );
  }

  return (
    <Section title="What you're notified about" description="Applies to your account on every device. Admins can also change these in Settings > My Staff.">
      {status === "loading" || !prefs ? (
        <p role="status" className="py-2 text-[12.5px] text-ink-3">Loading…</p>
      ) : (
        <div className="divide-y divide-line">
          {ACCOUNT_ITEMS.filter((item) => !item.adminOnly || isAdmin).map((item) => {
            const locked = Boolean(item.adminManaged) && !isAdmin;
            const parents = parentsOf(item.key);
            return (
              <ToggleRow
                key={item.key}
                label={item.label}
                hint={locked ? "Your admin manages SMS alerts in Settings > My Staff." : item.hint}
                indent={parents.length}
                locked={locked}
                checked={staffPrefOn(prefs, item.key)}
                disabled={locked || saving === item.key || parents.some((p) => !staffPrefOn(prefs, p))}
                onChange={(v) => toggle(item.key, v)}
              >
                {locked && (
                  <RequestAccessButton
                    accountId={accountId || null}
                    kind="role"
                    requestKey="settings:my-staff"
                    label="SMS alerts"
                    variant="outline"
                    size="sm"
                    className="mt-2"
                  />
                )}
              </ToggleRow>
            );
          })}
        </div>
      )}
    </Section>
  );
}

/** Preferences column on the Notifications page. */
export default function NotificationPreferences({ className }) {
  return (
    <div id="preferences" className={cn("flex scroll-mt-20 flex-col gap-4", className)}>
      <DeviceAlerts />
      <AccountAlerts />
    </div>
  );
}
