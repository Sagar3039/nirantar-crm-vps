import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { RefreshCw, AlertCircle, Phone, Trash2, Star } from "lucide-react";

import { cn } from "@/lib/utils";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { assignTwilioNumber, unassignTwilioNumber, setDefaultTwilioNumber, syncTwilioNumberWebhooks } from "@/lib/twilioCredentialsService";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, Section, EmptyState, StatusPill } from "@/components/app/kit";

// NOTE: this screen is near-identical to
// src/components/settings/SubAccountPhoneSystem.jsx (same assign/unassign/
// default-number UI, different layout). Worth consolidating into one
// component down the line - left as two for now to avoid changing routes.
export default function AccountPhoneSystem() {
  const { accountId } = useParams();
  const [assigned, setAssigned] = useState([]);
  const [available, setAvailable] = useState([]);
  const [allNumbers, setAllNumbers] = useState([]);
  const [defaultNumber, setDefaultNumber] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [lastSync, setLastSync] = useState(null);

  const fetchNumbers = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await httpsCallable(functions, "getTwilioNumbers")({ accountId }).then((r) => r.data);
      const { assigned: assignedNums = [], available: availableNums = [], all: allNums = [], defaultNumber: defNum = "" } = res || {};
      setAssigned(assignedNums);
      setAvailable(availableNums);
      setAllNumbers(allNums);
      setDefaultNumber(defNum);
      setLastSync(new Date().toLocaleTimeString());
      // Keep Twilio phone number webhooks connected to Nirantar CRM
      syncTwilioNumberWebhooks(accountId).catch((e) => console.warn("Webhook sync note:", e));
    } catch (err) {
      setError("Failed to fetch numbers. Check if Twilio is configured.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchNumbers();
  }, [accountId]);  

  const handleAssign = async (phoneNum) => {
    try {
      await assignTwilioNumber(accountId, phoneNum);
      await fetchNumbers();
    } catch (err) {
      setError("Failed to assign number");
    }
  };

  const handleUnassign = async (phoneNum) => {
    try {
      await unassignTwilioNumber(accountId, phoneNum);
      await fetchNumbers();
    } catch (err) {
      setError("Failed to unassign number");
    }
  };

  const handleSetDefault = async (phoneNum) => {
    try {
      await setDefaultTwilioNumber(accountId, phoneNum);
      await fetchNumbers();
    } catch (err) {
      setError("Failed to set default number");
    }
  };

  return (
    <Page>
      <PageHeader
        title="Phone System"
        description="Choose which Twilio numbers this account uses for calls and SMS."
        actions={
          <>
            {lastSync && <span className="text-[12.5px] text-ink-3">Synced at {lastSync}</span>}
            <Button variant="outline" size="sm" onClick={fetchNumbers} disabled={loading}>
              <RefreshCw aria-hidden="true" className={cn(loading && "animate-spin")} />
              {loading ? "Syncing…" : "Sync Numbers"}
            </Button>
          </>
        }
      />

      {error && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3">
          <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <p className="text-[13px] text-red-300">{error}</p>
        </div>
      )}

      <Section
        flush
        title="Assigned Numbers"
        description="Numbers this account calls and texts from. The starred number is the default."
        actions={<span className="text-[12.5px] tabular-nums text-ink-3">{assigned.length} assigned</span>}
      >
        {assigned.length > 0 ? (
          <ul className="divide-y divide-line border-t border-line">
            {assigned.map((num) => {
              const f = (allNumbers.find((n) => (n.phone_number || n) === num) || {}).friendly_name;
              const isDefault = defaultNumber === num;
              return (
                <li key={num} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-2">
                  <Phone aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-[13.5px] font-medium tabular-nums text-ink">
                      {num}
                      {isDefault && <StatusPill tone="blue" dot={false}>Default</StatusPill>}
                    </p>
                    {f && f !== num && <p className="truncate text-[12px] text-ink-3">{f}</p>}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn("h-8 w-8", isDefault && "text-amber-300 hover:text-amber-200")}
                    aria-label={isDefault ? `${num} is the default number` : `Set ${num} as default`}
                    aria-pressed={isDefault}
                    title="Set as default"
                    onClick={() => handleSetDefault(num)}
                  >
                    <Star aria-hidden="true" fill={isDefault ? "currentColor" : "none"} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 hover:text-red-300"
                    aria-label={`Unassign ${num}`}
                    title="Unassign number"
                    onClick={() => handleUnassign(num)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            compact
            className="border-t border-line"
            icon={Phone}
            title="No numbers assigned"
            body="Assign one of the available numbers below to start calling and texting."
          />
        )}
      </Section>

      <Section
        flush
        title="Available Numbers"
        description="Numbers in your Twilio account that are not assigned yet."
        actions={<span className="text-[12.5px] tabular-nums text-ink-3">{available.length} available</span>}
      >
        {available.length > 0 ? (
          <ul className="divide-y divide-line border-t border-line">
            {available.map((item) => {
              const phoneNum = typeof item === "string" ? item : item.phone_number;
              const friendlyName = typeof item === "string" ? phoneNum : item.friendly_name;
              return (
                <li key={phoneNum} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-2">
                  <Phone aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium tabular-nums text-ink">{phoneNum}</p>
                    {friendlyName && friendlyName !== phoneNum && <p className="truncate text-[12px] text-ink-3">{friendlyName}</p>}
                  </div>
                  <Button variant="outline" size="sm" onClick={() => handleAssign(phoneNum)}>
                    Assign Number
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            compact
            className="border-t border-line"
            icon={Phone}
            title="No available numbers"
            body="Buy or port a number in your Twilio account, then sync to see it here."
          />
        )}
      </Section>
    </Page>
  );
}
