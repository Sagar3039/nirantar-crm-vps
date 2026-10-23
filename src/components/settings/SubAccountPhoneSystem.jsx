import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Phone, Plus, Trash2, Loader2, CheckCircle2, Star, MessageCircle, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  getTwilioStatus,
  assignTwilioNumber,
  unassignTwilioNumber,
  setDefaultTwilioNumber,
  setDefaultCountryCode,
} from "@/lib/twilioCredentialsService";
import { httpsCallable } from "firebase/functions";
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

export default function SubAccountPhoneSystem() {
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
      <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
    </div>
  );

  if (!status?.connected) return (
    <div className="text-center py-16">
      <Phone className="w-12 h-12 mx-auto mb-3 text-muted-foreground opacity-20" />
      <p className="font-medium text-foreground">No Phone Integration</p>
      <p className="text-sm text-muted-foreground mt-1">Twilio credentials have not been configured for this account.</p>
      <p className="text-xs text-muted-foreground mt-1">Ask your agency admin to add credentials in Agency Settings → Phone Integration.</p>
    </div>
  );

  const rawAssigned = status.assigned_numbers || [];
  const defaultNumber = status.default_number;
  const assignedNumbers = defaultNumber && rawAssigned.includes(defaultNumber)
    ? [defaultNumber, ...rawAssigned.filter((n) => n !== defaultNumber)]
    : rawAssigned;
  const storedNumbers = status.cached_numbers || [];
  const availableList = allNumbers.length > 0 ? allNumbers : storedNumbers;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 p-4 bg-green-50 border border-green-100 rounded-2xl">
        <CheckCircle2 className="w-5 h-5 text-green-500 flex-shrink-0" />
        <div className="flex-1">
          <p className="text-sm font-semibold text-foreground">Twilio Connected</p>
          <p className="text-xs text-muted-foreground font-mono">{status.account_sid_masked}</p>
        </div>
        <Button variant="outline" size="sm" onClick={fetchLiveNumbers} disabled={fetching} className="rounded-xl text-xs gap-1.5">
          {fetching ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
          {fetching ? "Fetching..." : "Refresh Numbers"}
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className={cn(
          "flex items-center gap-3 px-4 py-3 rounded-2xl border text-sm",
          status.voice_configured ? "bg-emerald-50/80 border-emerald-200 text-emerald-900" : "bg-amber-50/80 border-amber-200 text-amber-900"
        )}>
          {status.voice_configured ? <CheckCircle2 className="w-4 h-4 flex-shrink-0" /> : <XCircle className="w-4 h-4 flex-shrink-0" />}
          <div>
            <p className="font-semibold">Browser Calling</p>
            <p className="text-xs opacity-80">
              {status.voice_configured ? "API Key + TwiML App configured" : "Add API Key SID, Secret & TwiML App SID to enable the dialer"}
            </p>
          </div>
        </div>
        <div className={cn(
          "flex items-center gap-3 px-4 py-3 rounded-2xl border text-sm",
          status.whatsapp_configured ? "bg-emerald-50/80 border-emerald-200 text-emerald-900" : "bg-amber-50/80 border-amber-200 text-amber-900"
        )}>
          <MessageCircle className="w-4 h-4 flex-shrink-0" />
          <div>
            <p className="font-semibold">WhatsApp</p>
            <p className="text-xs opacity-80">
              {status.whatsapp_configured ? "WhatsApp sender configured" : "No WhatsApp-enabled number set — add one in credentials"}
            </p>
          </div>
        </div>
      </div>

      <div className="bg-card border border-border rounded-2xl p-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold text-foreground">Default Country Code</p>
            <p className="text-xs text-muted-foreground mt-0.5">Used when contact phone numbers don't include a country code</p>
          </div>
          <select
            value={status.default_country_code}
            onChange={(e) => changeCountryCode(e.target.value)}
            disabled={working === "country"}
            className="border border-border rounded-xl px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white min-w-[180px]"
          >
            {COUNTRY_OPTIONS.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
          </select>
        </div>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-foreground mb-3">Assigned Phone Numbers ({assignedNumbers.length})</h3>
        {assignedNumbers.length === 0 ? (
          <div className="bg-card border border-border rounded-2xl p-6 text-center text-muted-foreground">
            <p className="text-sm">No numbers assigned yet. Fetch and assign numbers from below.</p>
          </div>
        ) : (
          <div className="bg-card border border-border rounded-2xl overflow-hidden divide-y divide-border">
            {assignedNumbers.map((num) => {
              const isDefault = num === defaultNumber;
              return (
                <div key={num} className="flex items-center gap-3 px-4 py-3">
                  <Phone className={cn("w-4 h-4 flex-shrink-0", isDefault ? "text-primary" : "text-muted-foreground")} />
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-mono font-medium">{num}</span>
                    {(() => {
                      const f = (allNumbers.find((n) => (n.phone_number || n) === num) || {}).friendly_name;
                      return f && f !== num ? <span className="ml-2 text-xs text-muted-foreground">{f}</span> : null;
                    })()}
                    {isDefault && <span className="ml-2 text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded-full font-semibold">Default</span>}
                  </div>
                  {!isDefault && (
                    <Button variant="outline" size="sm" onClick={() => setDefault(num)} disabled={working === num} className="rounded-xl text-xs gap-1.5">
                      {working === num ? <Loader2 className="w-3 h-3 animate-spin" /> : <Star className="w-3 h-3" />}
                      Set Default
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => unassign(num)}
                    disabled={!!working}
                    className="rounded-xl text-xs gap-1.5 text-destructive hover:text-destructive border-destructive/20 hover:bg-destructive/5"
                  >
                    {working === num ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                    Disconnect
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {availableList.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-foreground mb-3">Available Numbers ({availableList.length})</h3>
          <div className="bg-card border border-border rounded-2xl overflow-hidden divide-y divide-border">
            {availableList.map((n) => {
              const phoneNumber = n.phone_number || n;
              const friendlyName = n.friendly_name || phoneNumber;
              const isAssigned = assignedNumbers.includes(phoneNumber);
              return (
                <div key={phoneNumber} className="flex items-center gap-3 px-4 py-3">
                  <Phone className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-mono font-medium">{phoneNumber}</span>
                    {friendlyName !== phoneNumber && <span className="text-xs text-muted-foreground ml-2">{friendlyName}</span>}
                  </div>
                  {isAssigned ? (
                    <span className="text-xs bg-green-100 text-green-700 px-2.5 py-1 rounded-full font-medium">Assigned</span>
                  ) : (
                    <Button size="sm" onClick={() => assign(n)} disabled={!!working} className="rounded-xl text-xs gap-1.5">
                      {working === phoneNumber ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
                      Add
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {availableList.length === 0 && (
        <div className="bg-card border border-border rounded-2xl p-6 text-center text-muted-foreground">
          <p className="text-sm">Click <strong>Refresh Numbers</strong> to load phone numbers from your Twilio account.</p>
        </div>
      )}
    </div>
  );
}
