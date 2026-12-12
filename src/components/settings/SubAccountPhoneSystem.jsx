import { useState, useEffect } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Section, EmptyState, StatusPill } from "@/components/app/kit";
import { Phone, Plus, Trash2, Loader2, Star, RefreshCw, Lock, MessageSquare, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonLines, SkeletonList } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { _getDoc, _updateDoc } from "@/lib/firestoreCrud";
import {
  getTwilioStatus,
  assignTwilioNumber,
  unassignTwilioNumber,
  setDefaultTwilioNumber,
  setDefaultCountryCode,
  getTwilioNumbers,
  syncTwilioNumberWebhooks,
  usesPostgresPhone,
} from "@/lib/twilioCredentialsService";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { receivingBadge } from "@/lib/phoneSystemModel";
import CallTrackingSection from "@/components/settings/CallTrackingSection";
import { BuyNumberDialog, CallHandlingSection, ConnectTwilioSection, ReleaseNumberDialog, TwilioChangesNote } from "@/components/settings/PhoneSystemVps";
import { Trans, useTranslation } from "@/i18n/react";
import { formatRegion, isEnglish } from "@/i18n/format";

// Shown as "🇮🇳 India (+91)": the English name in English, the Intl region name (formatRegion) in other languages.
const COUNTRY_OPTIONS = [
  { code: "91", iso: "IN", flag: "🇮🇳", name: "India" },
  { code: "1", iso: "US", flag: "🇺🇸", name: "United States" },
  { code: "44", iso: "GB", flag: "🇬🇧", name: "United Kingdom" },
  { code: "61", iso: "AU", flag: "🇦🇺", name: "Australia" },
  { code: "49", iso: "DE", flag: "🇩🇪", name: "Germany" },
  { code: "33", iso: "FR", flag: "🇫🇷", name: "France" },
  { code: "971", iso: "AE", flag: "🇦🇪", name: "UAE" },
  { code: "65", iso: "SG", flag: "🇸🇬", name: "Singapore" },
  { code: "81", iso: "JP", flag: "🇯🇵", name: "Japan" },
];

/** "YYYY-MM-DD" of a date in the viewer's own time zone. */
const dayString = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** The start of a "YYYY-MM-DD" day, or (end) its last millisecond, in the viewer's own time zone, as an ISO time. */
const dayEdge = (day, end) => {
  const [y, m, d] = String(day).split("-").map(Number);
  return new Date(y, m - 1, d + (end ? 1 : 0), 0, 0, 0, end ? -1 : 0).toISOString();
};
const RECOVER_MAX_DAYS = 400; // Twilio keeps its message log for about 400 days

/** Whether a number's incoming texts reach the CRM (getTwilioNumbers `receiving`; the VPS adds more states). */
// Label and hint: settings:phone.sub.receiving.<state> (VPS states: phone.sub.vps_receiving.<state>).
const RECEIVING = {
  ok: { tone: "green" },
  repaired: { tone: "green" },
  elsewhere: { tone: "amber" },
};
const badgeFor = (state, vps) => (vps ? receivingBadge(state) : RECEIVING[state] || null);

function Capability({ ok, title, okText, missingText }) {
  const { t } = useTranslation("settings");
  return (
  <div className="flex items-start justify-between gap-4 py-3 border-b border-line last:border-0">
    <div className="min-w-0">
      <p className="text-[13.5px] font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">{ok ? okText : missingText}</p>
    </div>
    <StatusPill tone={ok ? "green" : "amber"}>{ok ? t("phone.sub.ready") : t("phone.sub.not_set_up")}</StatusPill>
  </div>
  );
}

/** Shown to non-admins: the page stays readable, the controls are disabled, and they can ask for access. */
function AdminOnlyNote({ accountId }) {
  const { t } = useTranslation("settings");
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-1 px-3.5 py-2.5">
      <Lock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
      <p className="min-w-0 flex-1 text-[12.5px] leading-5 text-ink-2">{t("phone.sub.admin_only")}</p>
      <RequestAccessButton
        accountId={accountId}
        kind="role"
        requestKey="settings:phone"
        label={t("phone.sub.request_label")}
        variant="outline"
        size="sm"
      />
    </div>
  );
}

/**
 * canEdit - false for anyone who isn't an admin of this sub-account: assigning numbers, the default number and the
 * default country code are admin-only on the server (requireTwilioAdmin). Everything stays visible, read-only.
 */
export default function SubAccountPhoneSystem({ canEdit = true }) {
  const { t } = useTranslation("settings");
  const { accountId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  // The agency owner (or a platform admin) is the one who connects Twilio: they get the way there, not "ask your admin".
  const canConnectTwilio = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);
  const [status, setStatus] = useState(null);
  const [allNumbers, setAllNumbers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [working, setWorking] = useState(null);
  const [receiving, setReceiving] = useState({});
  const [warnings, setWarnings] = useState({});
  const [buyOpen, setBuyOpen] = useState(false);
  // "Add a phone number" after creating a sub-account links here with ?buy=1: the search opens at once, defaulted to
  // the sub-account's time zone (BuyNumberDialog).
  const [searchParams] = useSearchParams();
  const wantsBuy = searchParams.get("buy") === "1";
  const [releasing, setReleasing] = useState(null);
  // Sub-accounts served by the VPS: buy / release numbers, call handling, connect Twilio here (server/src/phone).
  const vps = usesPostgresPhone(accountId);
  useEffect(() => { if (wantsBuy && vps && canEdit) setBuyOpen(true); }, [wantsBuy, vps, canEdit]);
  const [recovering, setRecovering] = useState(false);
  const [recoverOpen, setRecoverOpen] = useState(false);
  const [recoverFrom, setRecoverFrom] = useState(() => dayString(new Date(Date.now() - 30 * 86400000)));
  const [recoverTo, setRecoverTo] = useState(() => dayString(new Date()));
  const [recoverResult, setRecoverResult] = useState(null);
  const [savingVoice, setSavingVoice] = useState(false);
  const [voiceSettings, setVoiceSettings] = useState({
    incoming_call_timeout: 20,
    voicemail_message: "",
    auto_missed_call_text_back: true,
    missed_call_text_back_message: "Hi, this is {{location.name}}. Sorry we missed your call, how can we help?"
  });

  const loadStatus = () => getTwilioStatus(accountId).then(setStatus);

  useEffect(() => {
    setLoading(true);
    loadStatus().catch(() => setStatus(null)).finally(() => setLoading(false));
    if (accountId && !vps) {
      _getDoc("SubAccount", accountId).then((sub) => {
        if (sub?.settings) {
          setVoiceSettings({
            incoming_call_timeout: sub.settings.incoming_call_timeout ?? 20,
            voicemail_message: sub.settings.voicemail_message ?? "",
            auto_missed_call_text_back: sub.settings.auto_missed_call_text_back ?? true,
            missed_call_text_back_message: sub.settings.missed_call_text_back_message || "Hi, this is {{location.name}}. Sorry we missed your call, how can we help?"
          });
        }
      }).catch(() => {});
    }
  }, [accountId]);

  const saveVoice = async () => {
    if (!canEdit) return;
    setSavingVoice(true);
    try {
      await _updateDoc("SubAccount", accountId, {
        "settings.incoming_call_timeout": Number(voiceSettings.incoming_call_timeout) || 20,
        "settings.voicemail_message": voiceSettings.voicemail_message || "",
        "settings.auto_missed_call_text_back": Boolean(voiceSettings.auto_missed_call_text_back),
        "settings.missed_call_text_back_message": voiceSettings.missed_call_text_back_message || "",
        updated_at: new Date().toISOString()
      });
      toast.success(t("phone.sub.voice.saved"));
    } catch (e) {
      toast.error(t("phone.sub.voice.save_failed"));
    } finally {
      setSavingVoice(false);
    }
  };

  const fetchLiveNumbers = async () => {
    setFetching(true);
    try {
      const res = await getTwilioNumbers(accountId);
      setAllNumbers(res.all || []);
      setReceiving(res.receiving || {});
      setWarnings(res.warnings || {});
      await loadStatus();
    } catch (e) {
      // stays with whatever cached numbers loadStatus already provided
      toast.error(e.message || t("phone.sub.toasts.refresh_failed"));
    }
    setFetching(false);
  };

  useEffect(() => {
    if (status?.connected) fetchLiveNumbers();
  }, [status?.connected]);  

  const assign = async (num) => {
    if (!canEdit) return;
    setWorking(num.phone_number);
    try {
      await assignTwilioNumber(accountId, num.phone_number);
      await loadStatus();
    } catch (e) {
      toast.error(e.message || t("phone.sub.toasts.assign_failed"));
    } finally {
      setWorking(null);
    }
  };

  const unassign = async (phoneNumber) => {
    if (!canEdit) return;
    setWorking(phoneNumber);
    try {
      await unassignTwilioNumber(accountId, phoneNumber);
      await loadStatus();
    } catch (e) {
      toast.error(e.message || t("phone.sub.toasts.disconnect_failed"));
    } finally {
      setWorking(null);
    }
  };

  const setDefault = async (num) => {
    if (!canEdit) return;
    setWorking(num);
    try {
      await setDefaultTwilioNumber(accountId, num);
      await loadStatus();
    } catch (e) {
      toast.error(e.message || t("phone.sub.toasts.default_failed"));
    } finally {
      setWorking(null);
    }
  };

  // Texts that reached Twilio but are missing from Conversations, both sides: received and sent (the CRM also checks
  // received texts every hour on its own).
  const today = dayString(new Date());
  const oldestDay = dayString(new Date(Date.now() - RECOVER_MAX_DAYS * 86400000));
  const recoverInvalid = !recoverFrom || !recoverTo ? t("phone.sub.recover.pick_dates")
    : recoverFrom > recoverTo ? t("phone.sub.recover.from_after_to")
      : recoverFrom < oldestDay ? t("phone.sub.recover.too_old", { days: RECOVER_MAX_DAYS, date: oldestDay })
        : recoverTo > today ? t("phone.sub.recover.future") : "";
  const recoverTexts = async () => {
    if (!canEdit || recoverInvalid) return;
    setRecovering(true);
    setRecoverResult(null);
    try {
      const res = await httpsCallable(functions, "recoverMissedTexts", { timeout: 560000 })({
        accountId, from: dayEdge(recoverFrom, false), to: dayEdge(recoverTo, true),
      }).then((r) => r.data);
      setRecoverResult(res);
      const total = (res.received || 0) + (res.sent || 0);
      if (total > 0) toast.success(t("phone.sub.recover.done", { count: total }));
      else toast.success(t("phone.sub.recover.nothing"));
    } catch (e) {
      toast.error(e.message || t("phone.sub.recover.failed"));
    } finally {
      setRecovering(false);
    }
  };

  // VPS: point the sub-account's own numbers at the CRM again (only its own; other systems' addresses need a decision).
  const fixWebhooks = async () => {
    if (!canEdit) return;
    setWorking("webhooks");
    try {
      const r = await syncTwilioNumberWebhooks(accountId);
      setReceiving((prev) => ({ ...prev, ...(r.receiving || {}) }));
      setWarnings((prev) => ({ ...prev, ...(r.warnings || {}) }));
      toast.success(t("phone.sub.toasts.webhooks_checked"));
    } catch (e) {
      toast.error(e.message || t("phone.sub.toasts.webhooks_failed"));
    } finally {
      setWorking(null);
    }
  };

  const changeCountryCode = async (code) => {
    if (!canEdit) return;
    setWorking("country");
    try {
      await setDefaultCountryCode(accountId, code);
      await loadStatus();
    } catch (e) {
      toast.error(e.message || t("phone.sub.toasts.country_failed"));
    } finally {
      setWorking(null);
    }
  };

  if (loading) return (
    <div className="flex flex-col gap-6">
      <Section><SkeletonLines lines={4} label={t("common:status.loading")} /></Section>
      <Section flush><SkeletonList rows={3} avatar={false} label={t("common:status.loading")} /></Section>
    </div>
  );

  if (!status?.connected && vps) return (
    <div className="flex flex-col gap-6">
      {!canEdit && <AdminOnlyNote accountId={accountId} />}
      <ConnectTwilioSection accountId={accountId} status={status} canEdit={canEdit} canConnectTwilio={canConnectTwilio} onChanged={loadStatus} />
    </div>
  );

  if (!status?.connected) return (
    <Section>
      <EmptyState
        icon={Phone}
        title={t("phone.sub.not_connected.title")}
        body={canConnectTwilio
          ? t("phone.sub.not_connected.body_owner")
          : t("phone.sub.not_connected.body_member")}
        action={canConnectTwilio
          ? <Button size="sm" onClick={() => navigate("/settings?tab=phone")}><Phone aria-hidden="true" className="w-3.5 h-3.5" /> {t("phone.sub.not_connected.open")}</Button>
          : null}
      />
    </Section>
  );

  // The receiving badge's words in the person's language (the state decides tone and text).
  const badgeText = (state, part) => t(`phone.sub.${vps ? "vps_receiving" : "receiving"}.${state}.${part}`);
  const rawAssigned = status.assigned_numbers || [];
  const defaultNumber = status.default_number;
  const assignedNumbers = defaultNumber && rawAssigned.includes(defaultNumber)
    ? [defaultNumber, ...rawAssigned.filter((n) => n !== defaultNumber)]
    : rawAssigned;
  const storedNumbers = status.cached_numbers || [];
  const availableList = allNumbers.length > 0 ? allNumbers : storedNumbers;

  return (
    <div className="flex flex-col gap-6">
      {!canEdit && <AdminOnlyNote accountId={accountId} />}
      {vps && <TwilioChangesNote status={status} />}
      {vps && status.account_error === "keys_refused" && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 px-3.5 py-2.5 text-[12.5px] text-ink-2">{t("phone.sub.keys_refused")}</div>
      )}
      <Section
        title={t("phone.sub.account.title")}
        description={<span className="font-mono">{status.account_sid_masked}</span>}
        actions={
          <>
            <StatusPill tone="green">{t("phone.sub.account.connected")}</StatusPill>
            <Button variant="outline" size="sm" onClick={fetchLiveNumbers} disabled={fetching}>
              {fetching ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />}
              {fetching ? t("phone.sub.account.fetching") : t("phone.sub.account.refresh")}
            </Button>
          </>
        }
      >
        <Capability
          ok={status.voice_configured}
          title={t("phone.sub.account.browser_calling")}
          okText={t("phone.sub.account.browser_calling_ok")}
          missingText={t("phone.sub.account.browser_calling_missing")}
        />
        <Capability
          ok={status.whatsapp_configured}
          title="WhatsApp"
          okText={t("phone.sub.account.whatsapp_ok")}
          missingText={t("phone.sub.account.whatsapp_missing")}
        />
        <div className="flex flex-col gap-3 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <label htmlFor="phone-default-country" className="text-[13.5px] font-medium text-ink">{t("phone.sub.account.country_code")}</label>
            <p className="mt-0.5 text-[12.5px] text-ink-3">{t("phone.sub.account.country_code_hint")}</p>
          </div>
          <select
            id="phone-default-country"
            value={status.default_country_code}
            onChange={(e) => changeCountryCode(e.target.value)}
            disabled={!canEdit || working === "country"}
            className="h-9 border border-line-2 rounded-lg px-3 text-[13px] text-ink bg-surface-3 min-w-[200px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-60"
          >
            {COUNTRY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{t("phone.sub.account.country_option", { flag: c.flag, name: isEnglish() ? c.name : formatRegion(c.iso) || c.name, code: c.code })}</option>)}
          </select>
        </div>
      </Section>

      {vps && status.shared_from && canEdit && (
        <ConnectTwilioSection accountId={accountId} status={status} canEdit={canEdit} canConnectTwilio={canConnectTwilio} onChanged={loadStatus} />
      )}

      <Section
        flush
        title={t("phone.sub.assigned.title")}
        description={t("phone.sub.assigned.description", { count: assignedNumbers.length })}
        actions={vps ? (canEdit ? (
          <>
            {assignedNumbers.length > 0 && (
              <Button variant="outline" size="sm" onClick={fixWebhooks} disabled={!!working} title={t("phone.sub.assigned.fix_webhooks_title")}>
                {working === "webhooks" ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />}
                {t("phone.sub.assigned.fix_webhooks")}
              </Button>
            )}
            {status.own_credentials && (
              <Button size="sm" onClick={() => setBuyOpen(true)} disabled={!!working}>
                <Plus aria-hidden="true" className="w-3.5 h-3.5" /> {t("phone.buy.buy")}
              </Button>
            )}
          </>
        ) : null) : assignedNumbers.length > 0 && canEdit ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => { setRecoverResult(null); setRecoverOpen(true); }}
            disabled={recovering}
            title={t("phone.sub.recover.button_title")}
          >
            {recovering ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <History aria-hidden="true" className="w-3.5 h-3.5" />}
            {recovering ? t("phone.sub.recover.checking") : t("phone.sub.recover.button")}
          </Button>
        ) : null}
      >
        {assignedNumbers.length === 0 ? (
          <div className="border-t border-line">
            <EmptyState
              compact
              icon={Phone}
              title={t("phone.sub.assigned.empty_title")}
              body={canEdit ? t("phone.sub.assigned.empty_body") : t("phone.sub.assigned.empty_body_read_only")}
            />
          </div>
        ) : (
          <ul className="border-t border-line divide-y divide-line">
            {assignedNumbers.map((num) => {
              const isDefault = num === defaultNumber;
              return (
                <li key={num} className="flex items-center gap-3 px-5 py-2.5">
                  <Phone aria-hidden="true" className="w-4 h-4 flex-shrink-0 text-ink-4" />
                  <div className="flex-1 min-w-0 flex items-center gap-2">
                    <span className="text-[13px] font-mono text-ink">{num}</span>
                    {(() => {
                      const f = (allNumbers.find((n) => (n.phone_number || n) === num) || {}).friendly_name;
                      return f && f !== num ? <span className="text-[12px] text-ink-3 truncate">{f}</span> : null;
                    })()}
                    {isDefault && <StatusPill tone="blue" dot={false}>{t("phone.sub.assigned.default")}</StatusPill>}
                    {badgeFor(receiving[num], vps) && (
                      <span title={warnings[num] || badgeText(receiving[num], "hint")}>
                        <StatusPill tone={badgeFor(receiving[num], vps).tone}>{badgeText(receiving[num], "label")}</StatusPill>
                      </span>
                    )}
                  </div>
                  {!isDefault && (
                    <Button variant="ghost" size="sm" onClick={() => setDefault(num)} disabled={!canEdit || working === num}>
                      {working === num ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Star aria-hidden="true" className="w-3.5 h-3.5" />}
                      {t("phone.sub.assigned.set_default")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => unassign(num)}
                    disabled={!canEdit || !!working}
                    className="text-red-300 hover:text-red-200 hover:bg-red-500/10"
                  >
                    {working === num ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />}
                    {t("phone.sub.assigned.disconnect")}
                  </Button>
                  {vps && status.own_credentials && canEdit && (
                    <Button variant="ghost" size="sm" onClick={() => setReleasing(num)} disabled={!!working} className="text-red-300 hover:text-red-200 hover:bg-red-500/10" title={t("phone.sub.assigned.release_title")}>
                      {t("phone.sub.assigned.release")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {vps && (
        <>
          <BuyNumberDialog accountId={accountId} open={buyOpen} onClose={() => setBuyOpen(false)} onBought={() => loadStatus().then(fetchLiveNumbers)} />
          <ReleaseNumberDialog accountId={accountId} number={releasing} onClose={() => setReleasing(null)} onReleased={() => loadStatus().then(fetchLiveNumbers)} />
        </>
      )}

      <Dialog open={recoverOpen} onOpenChange={(open) => { if (!recovering) setRecoverOpen(open); }}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-ink">{t("phone.sub.recover.title")}</DialogTitle>
            <DialogDescription className="text-[12.5px] text-ink-3">
              {t("phone.sub.recover.description")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[12.5px] font-medium text-ink-2">
              {t("phone.sub.recover.from")}
              <input
                type="date"
                value={recoverFrom}
                min={oldestDay}
                max={today}
                onChange={(e) => setRecoverFrom(e.target.value)}
                disabled={recovering}
                className="h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              />
            </label>
            <label className="flex flex-col gap-1 text-[12.5px] font-medium text-ink-2">
              {t("phone.sub.recover.to")}
              <input
                type="date"
                value={recoverTo}
                min={oldestDay}
                max={today}
                onChange={(e) => setRecoverTo(e.target.value)}
                disabled={recovering}
                className="h-9 rounded-lg border border-line-2 bg-surface-3 px-3 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              />
            </label>
          </div>
          {recoverInvalid ? <p role="alert" className="text-[12.5px] text-amber-500">{recoverInvalid}</p> : null}
          {recovering ? (
            <p role="status" className="text-[12.5px] text-ink-3">{t("phone.sub.recover.progress")}</p>
          ) : null}
          {recoverResult ? (
            <div role="status" className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink-2">
              <p><Trans t={t} i18nKey="phone.sub.recover.result" values={{ received: recoverResult.received || 0, sent: recoverResult.sent || 0 }} components={{ b: <strong className="text-ink" /> }} /></p>
              {recoverResult.already ? <p>{t("phone.sub.recover.already", { n: recoverResult.already })}</p> : null}
              {recoverResult.skipped ? <p>{t("phone.sub.recover.skipped", { n: recoverResult.skipped })}</p> : null}
            </div>
          ) : null}
          <DialogFooter className="pt-2">
            <Button variant="ghost" size="sm" onClick={() => setRecoverOpen(false)} disabled={recovering}>
              {recoverResult ? t("common:actions.close") : t("common:actions.cancel")}
            </Button>
            <Button size="sm" onClick={recoverTexts} disabled={recovering || Boolean(recoverInvalid)}>
              {recovering ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <History aria-hidden="true" className="w-3.5 h-3.5" />}
              {recovering ? t("phone.sub.recover.checking") : t("phone.sub.recover.submit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {availableList.length > 0 ? (
        <Section flush title={t("phone.sub.available.title")} description={t("phone.sub.available.description", { n: availableList.length })}>
          <ul className="border-t border-line divide-y divide-line">
            {availableList.map((n) => {
              const phoneNumber = n.phone_number || n;
              const friendlyName = n.friendly_name || phoneNumber;
              const isAssigned = assignedNumbers.includes(phoneNumber);
              return (
                <li key={phoneNumber} className="flex items-center gap-3 px-5 py-2.5">
                  <Phone aria-hidden="true" className="w-4 h-4 text-ink-4 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <span className="text-[13px] font-mono text-ink">{phoneNumber}</span>
                    {friendlyName !== phoneNumber && <span className="text-[12px] text-ink-3 ml-2">{friendlyName}</span>}
                  </div>
                  {isAssigned ? (
                    <StatusPill tone="green">{t("phone.sub.available.assigned")}</StatusPill>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => assign(n)} disabled={!canEdit || !!working}>
                      {working === phoneNumber ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Plus aria-hidden="true" className="w-3.5 h-3.5" />}
                      {t("phone.sub.available.add")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : (
        <Section>
          <EmptyState compact icon={RefreshCw} title={t("phone.sub.available.empty_title")} body={t("phone.sub.available.empty_body")} />
        </Section>
      )}

      {vps ? <><CallTrackingSection accountId={accountId} canEdit={canEdit} reloadKey={status} /><CallHandlingSection accountId={accountId} canEdit={canEdit} /></> : (
      <Section title={t("phone.sub.voice.title")} description={t("phone.sub.voice.description")}>
        <div className="space-y-4 pt-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="incoming-timeout" className="block text-[13px] font-medium text-ink">{t("phone.sub.voice.timeout")}</label>
              <p className="text-[12px] text-ink-3 mt-0.5">{t("phone.sub.voice.timeout_hint")}</p>
              <input
                id="incoming-timeout"
                type="number"
                min="5"
                max="120"
                value={voiceSettings.incoming_call_timeout}
                onChange={(e) => setVoiceSettings((prev) => ({ ...prev, incoming_call_timeout: e.target.value }))}
                disabled={!canEdit}
                className="mt-1.5 h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink"
              />
            </div>
            <div>
              <label htmlFor="voicemail-msg" className="block text-[13px] font-medium text-ink">{t("phone.sub.voice.greeting")}</label>
              <p className="text-[12px] text-ink-3 mt-0.5">{t("phone.sub.voice.greeting_hint")}</p>
              <input
                id="voicemail-msg"
                type="text"
                placeholder={t("phone.sub.voice.greeting_placeholder")}
                value={voiceSettings.voicemail_message}
                onChange={(e) => setVoiceSettings((prev) => ({ ...prev, voicemail_message: e.target.value }))}
                disabled={!canEdit}
                className="mt-1.5 h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink"
              />
            </div>
          </div>

          <div className="rounded-lg border border-line bg-surface-2/40 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <MessageSquare className="w-4 h-4 text-blue-400" aria-hidden="true" />
                <div>
                  <h4 className="text-[13.5px] font-medium text-ink">{t("phone.sub.voice.text_back")}</h4>
                  <p className="text-[12px] text-ink-3">{t("phone.sub.voice.text_back_hint")}</p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={voiceSettings.auto_missed_call_text_back}
                  onChange={(e) => setVoiceSettings((prev) => ({ ...prev, auto_missed_call_text_back: e.target.checked }))}
                  disabled={!canEdit}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-surface-4 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary"></div>
              </label>
            </div>

            {voiceSettings.auto_missed_call_text_back && (
              <div className="pt-2">
                <label htmlFor="missed-call-body" className="block text-[12.5px] font-medium text-ink-2">{t("phone.sub.voice.template")}</label>
                <textarea
                  id="missed-call-body"
                  rows={2}
                  value={voiceSettings.missed_call_text_back_message}
                  onChange={(e) => setVoiceSettings((prev) => ({ ...prev, missed_call_text_back_message: e.target.value }))}
                  disabled={!canEdit}
                  className="mt-1.5 w-full rounded-lg border border-line-2 bg-surface-1 p-2.5 text-[13px] text-ink leading-relaxed"
                />
                <p className="text-[11.5px] text-ink-4 mt-1">{t("phone.sub.voice.merge_tags", { tag1: "{{location.name}}", tag2: "{{contact.first_name}}" })}</p>
              </div>
            )}
          </div>

          {canEdit && (
            <div className="flex justify-end pt-2">
              <Button onClick={saveVoice} disabled={savingVoice} size="sm">
                {savingVoice ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : null}
                {t("phone.sub.voice.save")}
              </Button>
            </div>
          )}
        </div>
      </Section>
      )}
    </div>
  );
}
