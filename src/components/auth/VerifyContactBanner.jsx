import { useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { auth } from "@/lib/firebase";
import { useMyContactStatus, EmailVerifyControl, PhoneVerifyControl } from "@/components/auth/ContactVerification";
import { useTranslation } from "@/i18n/react";

const DISMISS_KEY = (uid) => `nirantar_verify_contact_dismissed:${uid}`;
const DISMISS_DAYS = 30;

const dismissedRecently = (uid) => {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY(uid)) || 0);
    return Date.now() - at < DISMISS_DAYS * 86400000;
  } catch {
    return false;
  }
};

/**
 * A gentle reminder at the top of the app for someone whose email and phone are both unverified: without one of them
 * a forgotten password can only be reset with the emailed link, never with a code. Never blocks anything; "Dismiss"
 * hides it on this browser for 30 days. Gone as soon as either is verified.
 */
export default function VerifyContactBanner() {
  const { t } = useTranslation("auth");
  const uid = auth.currentUser?.uid || null;
  const { status, refresh } = useMyContactStatus();
  const [hidden, setHidden] = useState(() => (uid ? dismissedRecently(uid) : true));
  if (!uid || hidden || !status || status.emailVerified || status.phoneVerified) return null;

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY(uid), String(Date.now())); } catch { /* storage unavailable: hide for now */ }
    setHidden(true);
  };

  return (
    <div role="region" aria-label={t("banner.label")} className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-blue-500/25 bg-blue-500/10 px-4 py-2 text-[12.5px] text-blue-100 sm:px-6">
      <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 flex-shrink-0 text-blue-300" />
      <span className="min-w-0 flex-1">{t("banner.text")}</span>
      <div className="flex items-center gap-2">
        <EmailVerifyControl status={status} refresh={refresh} label={t("banner.verify_email")} />
        <PhoneVerifyControl status={status} refresh={refresh} label={t("banner.verify_phone")} />
        <button type="button" onClick={dismiss} aria-label={t("banner.dismiss")} className="grid h-7 w-7 place-items-center rounded-md text-blue-200 hover:bg-blue-500/15">
          <X aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
