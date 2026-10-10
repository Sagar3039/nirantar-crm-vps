import { useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { RefreshCw, CheckCircle, AlertCircle, Phone, Trash2, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { assignTwilioNumber, unassignTwilioNumber, setDefaultTwilioNumber, syncTwilioNumberWebhooks } from "@/lib/twilioCredentialsService";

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
    <div className="flex flex-col h-full bg-background p-6 gap-6 overflow-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Phone System</h1>
          <p className="text-sm text-muted-foreground mt-1">Manage phone numbers for this account</p>
        </div>
        <button
          onClick={fetchNumbers}
          disabled={loading}
          className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 disabled:opacity-60"
        >
          <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} />
          Sync from Backend
        </button>
      </div>

      {lastSync && <div className="text-xs text-muted-foreground">Last synced: {lastSync}</div>}

      {error && (
        <div className="flex items-start gap-3 p-4 bg-red-50 border border-red-200 rounded-lg">
          <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}

      <div className="bg-white rounded-lg border border-border overflow-hidden">
        <div className="px-6 py-4 border-b border-border bg-green-50">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-5 h-5 text-green-600" />
            <h2 className="font-semibold text-foreground">Assigned Numbers ({assigned.length})</h2>
          </div>
          <p className="text-xs text-muted-foreground mt-1">Numbers ready to use for messaging</p>
        </div>
        {assigned.length > 0 ? (
          <div className="divide-y divide-border">
            {assigned.map((num) => (
              <div key={num} className="px-6 py-4 flex items-center justify-between hover:bg-muted/50">
                <div className="flex items-center gap-4 flex-1">
                  <Phone className="w-4 h-4 text-green-600" />
                  <div>
                    <p className="font-medium text-foreground">{num}</p>
                    {(() => {
                      const f = (allNumbers.find((n) => (n.phone_number || n) === num) || {}).friendly_name;
                      return f && f !== num ? <p className="text-xs text-muted-foreground">{f}</p> : null;
                    })()}
                    {defaultNumber === num && <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded mt-1 inline-block">Default</span>}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleSetDefault(num)}
                    className={cn("p-1.5 rounded hover:bg-muted transition-colors", defaultNumber === num ? "text-yellow-500" : "text-muted-foreground hover:text-foreground")}
                    title="Set as default"
                  >
                    <Star className="w-4 h-4" fill={defaultNumber === num ? "currentColor" : "none"} />
                  </button>
                  <button onClick={() => handleUnassign(num)} className="p-1.5 rounded hover:bg-red-100 hover:text-red-600 transition-colors text-muted-foreground" title="Unassign number">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-6 py-12 text-center text-muted-foreground">
            <p className="text-sm">No assigned numbers yet. Assign from available numbers below.</p>
          </div>
        )}
      </div>

      <div className="bg-white rounded-lg border border-border overflow-hidden">
        <div className="px-6 py-4 border-b border-border bg-blue-50">
          <div className="flex items-center gap-2">
            <Phone className="w-5 h-5 text-blue-600" />
            <h2 className="font-semibold text-foreground">Available Numbers ({available.length})</h2>
          </div>
          <p className="text-xs text-muted-foreground mt-1">Numbers from your Twilio account ready to be assigned</p>
        </div>
        {available.length > 0 ? (
          <div className="divide-y divide-border">
            {available.map((item) => {
              const phoneNum = typeof item === "string" ? item : item.phone_number;
              const friendlyName = typeof item === "string" ? phoneNum : item.friendly_name;
              return (
                <div key={phoneNum} className="px-6 py-4 flex items-center justify-between hover:bg-muted/50">
                  <div>
                    <p className="font-medium text-foreground">{phoneNum}</p>
                    <p className="text-xs text-muted-foreground mt-1">{friendlyName}</p>
                  </div>
                  <button onClick={() => handleAssign(phoneNum)} className="px-4 py-2 bg-primary text-white text-sm rounded hover:bg-primary/90 transition-colors">
                    Assign
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="px-6 py-12 text-center text-muted-foreground">
            <p className="text-sm">No available numbers. Add numbers to your Twilio account first.</p>
          </div>
        )}
      </div>

      <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 flex items-center gap-2">
        <div className="w-2 h-2 bg-green-500 rounded-full"></div>
        <p className="text-sm text-blue-700">Connected to Twilio • {assigned.length} active number{assigned.length !== 1 ? "s" : ""}</p>
      </div>
    </div>
  );
}
