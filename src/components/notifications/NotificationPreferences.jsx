import { useEffect, useId, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { writeOwnProfile } from "@/lib/tenancyWrites";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { watchOwnProfile } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Section } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { desktopPermission, desktopSupported, playChime, requestDesktopPermission, testDesktopNotification } from "./notificationAlerts";
import { isPermissionDenied } from "./notificationsApi";
import { EMAIL_SWITCHES, notificationsPathFor, staffPrefOn, useAlertPrefs } from "./notificationUtils";
import usePushDevice from "./usePushDevice";
import { useTranslation } from "@/i18n/react";

function ToggleRow({ label, hint, checked, onChange, disabled, indent = false, locked = false, children }) {
  const { t } = useTranslation("notifications");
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
              <span className="sr-only">{t("prefs.locked_sr")}</span>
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
  const { t } = useTranslation("notifications");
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
      toast.error(t("prefs.device.unsupported_toast"));
      return;
    }
    if (permission === "denied") {
      toast.error(t("prefs.device.blocked_toast"));
      return;
    }
    const result = permission === "granted" ? "granted" : await requestDesktopPermission();
    setPermission(result);
    if (result === "granted") {
      // Proves this browser can show them (Chrome on Android only allows installed apps to): a short confirmation.
      if (!testDesktopNotification()) {
        setPermission(desktopPermission());
        setPrefs({ desktop: false });
        toast.error(t("prefs.device.installed_only_toast"));
        return;
      }
      setPrefs({ desktop: true });
      toast.success(t("prefs.device.desktop_on_toast"));
    } else {
      toast(t("prefs.device.desktop_refused_toast"));
    }
  };

  const toggleSound = (on) => {
    setPrefs({ sound: on });
    if (on) playChime(); // a preview, and the click unlocks audio for later
  };

  const desktopHint =
    permission === "unsupported"
      ? t("prefs.device.desktop_hint_unsupported")
      : permission === "denied"
        ? t("prefs.device.desktop_hint_denied")
        : t("prefs.device.desktop_hint");

  return (
    <Section title={t("prefs.device.title")} description={t("prefs.device.description")}>
      <div className="divide-y divide-line">
        <ToggleRow
          label={t("prefs.device.popup")}
          hint={t("prefs.device.popup_hint")}
          checked={prefs.toast}
          onChange={(v) => setPrefs({ toast: v })}
        />
        <ToggleRow
          label={t("prefs.device.desktop")}
          hint={desktopHint}
          checked={desktopOn}
          onChange={toggleDesktop}
          disabled={permission === "unsupported"}
        />
        <ToggleRow label={t("prefs.device.sound")} hint={t("prefs.device.sound_hint")} checked={prefs.sound} onChange={toggleSound} />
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
  const { t } = useTranslation("notifications");
  const { support, on, busy, toggle, sendTest } = usePushDevice();
  const { accountId } = useParams();
  const { pathname } = useLocation();
  const blocked = support.state !== "ok";
  const hint = on
    ? t("prefs.push.hint_on")
    : blocked
      ? support.message
      : t("prefs.push.hint_off");
  return (
    <ToggleRow label={t("prefs.push.label")} hint={hint} checked={on} onChange={toggle} disabled={busy || (blocked && !on)}>
      {on && (
        <Button type="button" variant="outline" size="sm" className="mt-2" disabled={busy} onClick={() => sendTest(notificationsPathFor(pathname))}>
          {t("prefs.push.send_test")}
        </Button>
      )}
      {!on && support.state === "ios-install-first" && accountId && (
        <Link to={`/account/${accountId}/mobile-app`} className="mt-2 inline-block text-[12.5px] font-medium text-blue-300 hover:text-blue-200">
          {t("prefs.push.ios_help")}
        </Link>
      )}
    </ToggleRow>
  );
}

const ADMIN_ROLES = ["sub_account_admin", "sub_account_owner", "subaccount_admin"];

// Text: notifications:prefs.items.<key>.label (and .hint where `hint` is set).
const ACCOUNT_ITEMS = [
  { key: "in_app", hint: true },
  { key: "unassigned", hint: true, adminOnly: true, parent: "in_app" },
  // functions/src/push/prefs.js: a push for each bell entry, on the devices where push is switched on.
  { key: "push", hint: true, parent: "in_app" },
  { key: "push_leads", parent: "push" },
  { key: "push_messages", parent: "push" },
  { key: "push_appointments", parent: "push" },
  { key: "push_tasks", parent: "push" },
  { key: "push_payments", parent: "push" },
  { key: "push_deals", parent: "push" },
  { key: "push_other", hint: true, parent: "push" },
  // functions/src/lib/notifyEmail.js: the same events by email. Several at once arrive as one email.
  { key: "email", hint: true },
  ...EMAIL_SWITCHES.map((s) => ({ ...s, parent: "email" })),
  // Texts are paid from the sub-account's phone (Twilio) balance, so only admins switch them on for themselves.
  { key: "sms", hint: true, adminManaged: true },
  // functions/src/billing/notices.js: the only optional billing alert (receipts and payment problems always go out).
  { key: "low_balance", hint: true, adminOnly: true },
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
  const { t } = useTranslation("notifications");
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
    return watchOwnProfile(
      (data) => {
        setPrefs(data?.notifications && typeof data.notifications === "object" ? data.notifications : {});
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
      await writeOwnProfile(uid, { notifications: next }, { merge: false, label: t("prefs.account.write_label") });
    } catch (err) {
      console.warn("[notifications] saving notification settings failed:", err?.code || err?.message);
      setPrefs(before);
      if (isPermissionDenied(err)) {
        setStatus("readonly");
        toast.error(t("prefs.account.admin_manages_toast"));
      } else {
        toast.error(t("prefs.account.save_failed"));
      }
    } finally {
      setSaving("");
    }
  };

  if (status === "readonly") {
    return (
      <Section title={t("prefs.account.title")}>
        <p className="text-[12.5px] text-ink-3">{t("prefs.account.readonly")}</p>
      </Section>
    );
  }

  return (
    <Section title={t("prefs.account.title")} description={t("prefs.account.description")}>
      {status === "loading" || !prefs ? (
        <SkeletonGroup label={t("common:status.loading")}>
          {["w-2/5", "w-1/3", "w-1/2", "w-1/4", "w-[45%]", "w-[30%]", "w-[55%]", "w-[35%]"].map((w) => (
            <div key={w} className="flex items-start justify-between gap-4 border-b border-line py-2.5 last:border-b-0">
              <div className="min-w-0 flex-1 space-y-2.5 py-1"><Skeleton className={cn("h-3", w)} /><Skeleton className="h-2.5 w-3/4 opacity-60" /></div>
              <Skeleton className="mt-0.5 h-5 w-9 shrink-0 rounded-full" />
            </div>
          ))}
        </SkeletonGroup>
      ) : (
        <div className="divide-y divide-line">
          {ACCOUNT_ITEMS.filter((item) => !item.adminOnly || isAdmin).map((item) => {
            const locked = Boolean(item.adminManaged) && !isAdmin;
            const parents = parentsOf(item.key);
            return (
              <ToggleRow
                key={item.key}
                label={t(`prefs.items.${item.key}.label`)}
                hint={locked ? t("prefs.account.sms_locked_hint") : item.hint ? t(`prefs.items.${item.key}.hint`) : undefined}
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
                    label="SMS alerts" // i18n-ignore: saved on the request (data the admin reads)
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
