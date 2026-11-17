import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Section, EmptyState, StatusPill } from "@/components/app/kit";
import { Phone, Plus, Trash2, Loader2, Star, RefreshCw, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import {
  getTwilioStatus,
  assignTwilioNumber,
  unassignTwilioNumber,
  setDefaultTwilioNumber,
  setDefaultCountryCode,
} from "@/lib/twilioCredentialsService";
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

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
  const [status, setStatus] = useState(null);
  const [allNumbers, setAllNumbers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [working, setWorking] = useState(null);

  const loadStatus = () => getTwilioStatus(accountId).then(setStatus);

  useEffect(() => {
    setLoading(true);
    loadStatus().finally(() => setLoading(false));
  }, [accountId]);

  const fetchLiveNumbers = async () => {
    setFetching(true);
    try {
      const res = await httpsCallable(functions, "getTwilioNumbers")({ accountId }).then((r) => r.data);
      setAllNumbers(res.all || []);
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

  if (!status?.connected) return (
    <Section>
      <EmptyState
        icon={Phone}
        title="Twilio is not connected"
        body="Ask your agency admin to add Twilio credentials in Agency Settings, under Phone Integration."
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

      <Section flush title="Assigned Numbers" description={`${assignedNumbers.length} ${assignedNumbers.length === 1 ? "number" : "numbers"} this sub-account calls and texts from.`}>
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
                </li>
              );
            })}
          </ul>
        )}
      </Section>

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
    </div>
  );
}
