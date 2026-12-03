import { useState, useEffect } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Section, EmptyState, StatusPill } from "@/components/app/kit";
import { Phone, Plus, Trash2, Loader2, Star, RefreshCw, Lock, MessageSquare, History } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { BuyNumberDialog, CallHandlingSection, ConnectTwilioSection, ReleaseNumberDialog, TwilioChangesNote } from "@/components/settings/PhoneSystemVps";

const COUNTRY_OPTIONS = [
  { code: "91", label: "🇮🇳 India (+91)" },
  { code: "1", label: "🇺🇸 United States (+1)" },
  { code: "44", label: "🇬🇧 United Kingdom (+44)" },
  { code: "61", label: "🇦🇺 Australia (+61)" },
  { code: "49", label: "🇩🇪 Germany (+49)" },
  { code: "33", label: "🇫🇷 France (+33)" },
  { code: "971", label: "🇦🇪 UAE (+971)" },
  { code: "65", label: "🇸🇬 Singapore (+65)" },
  { code: "81", label: "🇯🇵 Japan (+81)" },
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
const RECEIVING = {
  ok: { tone: "green", label: "Receiving texts", hint: "Replies to this number show in Conversations." },
  repaired: { tone: "green", label: "Receiving texts", hint: "This number's reply address was wrong and has just been fixed." },
  elsewhere: { tone: "amber", label: "Texts go elsewhere", hint: "Twilio sends this number's texts to another system, so replies don't show here. Disconnect and add it again to point it at the CRM." },
};
const badgeFor = (state, vps) => (vps ? receivingBadge(state) : RECEIVING[state] || null);

function Capability({ ok, title, okText, missingText }) {
  return (
  <div className="flex items-start justify-between gap-4 py-3 border-b border-line last:border-0">
    <div className="min-w-0">
      <p className="text-[13.5px] font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">{ok ? okText : missingText}</p>
    </div>
    <StatusPill tone={ok ? "green" : "amber"}>{ok ? "Ready" : "Not set up"}</StatusPill>
  </div>
  );
}

/** Shown to non-admins: the page stays readable, the controls are disabled, and they can ask for access. */
function AdminOnlyNote({ accountId }) {
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-1 px-3.5 py-2.5">
      <Lock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
      <p className="min-w-0 flex-1 text-[12.5px] leading-5 text-ink-2">Only account admins can change these settings.</p>
      <RequestAccessButton
        accountId={accountId}
        kind="role"
        requestKey="settings:phone"
        label="Phone System settings"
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
      toast.success("Voice and missed call settings saved");
    } catch (e) {
      toast.error("Failed to save voice settings");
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
      toast.error(e.message || "Could not refresh numbers from Twilio");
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
      toast.error(e.message || "Failed to assign number");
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
      toast.error(e.message || "Failed to disconnect number");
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
      toast.error(e.message || "Failed to set default number");
    } finally {
      setWorking(null);
    }
  };

  // Texts that reached Twilio but are missing from Conversations, both sides: received and sent (the CRM also checks
  // received texts every hour on its own).
  const today = dayString(new Date());
  const oldestDay = dayString(new Date(Date.now() - RECOVER_MAX_DAYS * 86400000));
  const recoverInvalid = !recoverFrom || !recoverTo ? "Pick a From and a To date."
    : recoverFrom > recoverTo ? "The From date must be on or before the To date."
      : recoverFrom < oldestDay ? `Twilio keeps texts for about ${RECOVER_MAX_DAYS} days: pick a From date on or after ${oldestDay}.`
        : recoverTo > today ? "The To date can't be in the future." : "";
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
      if (total > 0) toast.success(`${total} missing ${total === 1 ? "text" : "texts"} brought back to Conversations.`);
      else toast.success("Nothing was missing: every text in that period is already in Conversations.");
    } catch (e) {
      toast.error(e.message || "Could not check Twilio for missing texts");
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
      toast.success("Webhooks checked");
    } catch (e) {
      toast.error(e.message || "Could not fix the webhooks");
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
      toast.error(e.message || "Failed to update country code");
    } finally {
      setWorking(null);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center py-20">
      <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-ink-4" />
      <span className="sr-only">Loading…</span>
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
        title="Twilio is not connected"
        body={canConnectTwilio
          ? "Connect your Twilio account in Agency Settings, under Phone Integration. Then assign one of its numbers to this sub-account here."
          : "Ask your agency admin to add Twilio credentials in Agency Settings, under Phone Integration."}
        action={canConnectTwilio
          ? <Button size="sm" onClick={() => navigate("/settings?tab=phone")}><Phone aria-hidden="true" className="w-3.5 h-3.5" /> Open Phone Integration</Button>
          : null}
      />
    </Section>
  );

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
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 px-3.5 py-2.5 text-[12.5px] text-ink-2">Twilio refused this account's keys at the last check: texts and calls may have stopped. Connect Twilio again with the current Auth Token.</div>
      )}
      <Section
        title="Twilio Account"
        description={<span className="font-mono">{status.account_sid_masked}</span>}
        actions={
          <>
            <StatusPill tone="green">Connected</StatusPill>
            <Button variant="outline" size="sm" onClick={fetchLiveNumbers} disabled={fetching}>
              {fetching ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />}
              {fetching ? "Fetching…" : "Refresh Numbers"}
            </Button>
          </>
        }
      >
        <Capability
          ok={status.voice_configured}
          title="Browser Calling"
          okText="API key and TwiML app are configured."
          missingText="Add an API key SID, secret and TwiML app SID to turn on the dialer."
        />
        <Capability
          ok={status.whatsapp_configured}
          title="WhatsApp"
          okText="A WhatsApp sender is configured."
          missingText="Add a WhatsApp-enabled number in the Twilio credentials."
        />
        <div className="flex flex-col gap-3 pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <label htmlFor="phone-default-country" className="text-[13.5px] font-medium text-ink">Default Country Code</label>
            <p className="mt-0.5 text-[12.5px] text-ink-3">Used when a contact's number has no country code.</p>
          </div>
          <select
            id="phone-default-country"
            value={status.default_country_code}
            onChange={(e) => changeCountryCode(e.target.value)}
            disabled={!canEdit || working === "country"}
            className="h-9 border border-line-2 rounded-lg px-3 text-[13px] text-ink bg-surface-3 min-w-[200px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-60"
          >
            {COUNTRY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
          </select>
        </div>
      </Section>

      {vps && status.shared_from && canEdit && (
        <ConnectTwilioSection accountId={accountId} status={status} canEdit={canEdit} canConnectTwilio={canConnectTwilio} onChanged={loadStatus} />
      )}

      <Section
        flush
        title="Assigned Numbers"
        description={`${assignedNumbers.length} ${assignedNumbers.length === 1 ? "number" : "numbers"} this sub-account calls and texts from.`}
        actions={vps ? (canEdit ? (
          <>
            {assignedNumbers.length > 0 && (
              <Button variant="outline" size="sm" onClick={fixWebhooks} disabled={!!working} title="Points this sub-account's own numbers at the CRM again">
                {working === "webhooks" ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />}
                Fix webhooks
              </Button>
            )}
            {status.own_credentials && (
              <Button size="sm" onClick={() => setBuyOpen(true)} disabled={!!working}>
                <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Buy number
              </Button>
            )}
          </>
        ) : null) : assignedNumbers.length > 0 && canEdit ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => { setRecoverResult(null); setRecoverOpen(true); }}
            disabled={recovering}
            title="Brings back texts (received and sent) that are missing from Conversations, for a period you pick"
          >
            {recovering ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <History aria-hidden="true" className="w-3.5 h-3.5" />}
            {recovering ? "Checking…" : "Recover missed texts"}
          </Button>
        ) : null}
      >
        {assignedNumbers.length === 0 ? (
          <div className="border-t border-line">
            <EmptyState
              compact
              icon={Phone}
              title="No numbers assigned"
              body={canEdit ? "Add a number from the available list below." : "An account admin can add one from the available list below."}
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
                    {isDefault && <StatusPill tone="blue" dot={false}>Default</StatusPill>}
                    {badgeFor(receiving[num], vps) && (
                      <span title={warnings[num] || badgeFor(receiving[num], vps).hint}>
                        <StatusPill tone={badgeFor(receiving[num], vps).tone}>{badgeFor(receiving[num], vps).label}</StatusPill>
                      </span>
                    )}
                  </div>
                  {!isDefault && (
                    <Button variant="ghost" size="sm" onClick={() => setDefault(num)} disabled={!canEdit || working === num}>
                      {working === num ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Star aria-hidden="true" className="w-3.5 h-3.5" />}
                      Set Default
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
                    Disconnect
                  </Button>
                  {vps && status.own_credentials && canEdit && (
                    <Button variant="ghost" size="sm" onClick={() => setReleasing(num)} disabled={!!working} className="text-red-300 hover:text-red-200 hover:bg-red-500/10" title="Give the number back to Twilio">
                      Release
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
            <DialogTitle className="text-[15px] font-semibold text-ink">Recover missing texts</DialogTitle>
            <DialogDescription className="text-[12.5px] text-ink-3">
              Brings back both sides of the conversations: texts your numbers received and texts they sent in this period
              that are missing from Conversations. Texts already there are skipped, so nothing shows twice. Nothing is
              sent and no workflow starts.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[12.5px] font-medium text-ink-2">
              From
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
              To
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
            <p role="status" className="text-[12.5px] text-ink-3">Checking Twilio… a long period can take a few minutes. If it stops, run it again: it carries on where it left off.</p>
          ) : null}
          {recoverResult ? (
            <div role="status" className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink-2">
              <p><strong className="text-ink">{recoverResult.received || 0}</strong> received and <strong className="text-ink">{recoverResult.sent || 0}</strong> sent texts brought back.</p>
              {recoverResult.already ? <p>{recoverResult.already} were already in Conversations.</p> : null}
              {recoverResult.skipped ? <p>{recoverResult.skipped} sent texts went to numbers that aren't contacts here (for example staff alerts) and were left out.</p> : null}
            </div>
          ) : null}
          <DialogFooter className="pt-2">
            <Button variant="ghost" size="sm" onClick={() => setRecoverOpen(false)} disabled={recovering}>
              {recoverResult ? "Close" : "Cancel"}
            </Button>
            <Button size="sm" onClick={recoverTexts} disabled={recovering || Boolean(recoverInvalid)}>
              {recovering ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <History aria-hidden="true" className="w-3.5 h-3.5" />}
              {recovering ? "Checking…" : "Recover texts"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {availableList.length > 0 ? (
        <Section flush title="Available Numbers" description={`${availableList.length} numbers in your Twilio account.`}>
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
                    <StatusPill tone="green">Assigned</StatusPill>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => assign(n)} disabled={!canEdit || !!working}>
                      {working === phoneNumber ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Plus aria-hidden="true" className="w-3.5 h-3.5" />}
                      Add Number
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : (
        <Section>
          <EmptyState compact icon={RefreshCw} title="No numbers loaded" body="Select Refresh Numbers to load the phone numbers in your Twilio account." />
        </Section>
      )}

      {vps ? <CallHandlingSection accountId={accountId} canEdit={canEdit} /> : (
      <Section title="Voice, Voicemail & Missed Call Text-Back" description="Configure call timeout duration, voicemail message, and automated text-back when an incoming call is missed.">
        <div className="space-y-4 pt-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="incoming-timeout" className="block text-[13px] font-medium text-ink">Incoming Call Timeout (seconds)</label>
              <p className="text-[12px] text-ink-3 mt-0.5">Ring duration before forwarding to voicemail or missed call handling.</p>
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
              <label htmlFor="voicemail-msg" className="block text-[13px] font-medium text-ink">Voicemail Greeting / Instructions</label>
              <p className="text-[12px] text-ink-3 mt-0.5">Spoken prompt played when a caller reaches voicemail.</p>
              <input
                id="voicemail-msg"
                type="text"
                placeholder="Please leave your name and message after the tone."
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
                  <h4 className="text-[13.5px] font-medium text-ink">Automated Missed Call Text-Back</h4>
                  <p className="text-[12px] text-ink-3">Automatically text callers when their call is missed.</p>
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
                <label htmlFor="missed-call-body" className="block text-[12.5px] font-medium text-ink-2">Text message template</label>
                <textarea
                  id="missed-call-body"
                  rows={2}
                  value={voiceSettings.missed_call_text_back_message}
                  onChange={(e) => setVoiceSettings((prev) => ({ ...prev, missed_call_text_back_message: e.target.value }))}
                  disabled={!canEdit}
                  className="mt-1.5 w-full rounded-lg border border-line-2 bg-surface-1 p-2.5 text-[13px] text-ink leading-relaxed"
                />
                <p className="text-[11.5px] text-ink-4 mt-1">Available merge tags: {"{{location.name}}"}, {"{{contact.first_name}}"}</p>
              </div>
            )}
          </div>

          {canEdit && (
            <div className="flex justify-end pt-2">
              <Button onClick={saveVoice} disabled={savingVoice} size="sm">
                {savingVoice ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : null}
                Save Voice Settings
              </Button>
            </div>
          )}
        </div>
      </Section>
      )}
    </div>
  );
}
