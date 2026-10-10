import { useState, useEffect } from "react";
import { toast } from "sonner";
import { getTwilioStatus, setDefaultTwilioNumber } from "@/lib/twilioCredentialsService";

export default function ConversationSettingsView({ accountId, numbers = [] }) {
  const [status, setStatus] = useState(null);
  const [defaultNumber, setLocalDefaultNumber] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getTwilioStatus(accountId).then((s) => {
      setStatus(s);
      setLocalDefaultNumber(s.default_number || "");
    }).catch(err => { console.error('Failed to load Twilio status:', err); });
  }, [accountId]);

  const save = async () => {
    if (!status?.connected) return toast.error("Connect a phone provider in Settings first");
    setSaving(true);
    try {
      await setDefaultTwilioNumber(accountId, defaultNumber);
      toast.success("Default sending number saved");
    } catch (err) {
      toast.error(err.message || "Failed to save default number");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 overflow-auto p-6 space-y-4">
      <h2 className="text-base font-bold text-foreground">Conversation Settings</h2>

      <div className="border border-border rounded-xl bg-white p-4 space-y-3 max-w-xl">
        <div>
          <label className="text-xs font-semibold text-foreground mb-1 block">Default sending number</label>
          <select
            value={defaultNumber}
            onChange={(e) => setLocalDefaultNumber(e.target.value)}
            className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary bg-white"
          >
            <option value="">System default</option>
            {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div className="text-xs text-muted-foreground">
          Provider status: <span className="font-semibold text-foreground capitalize">{status?.connected ? "connected" : "not connected"}</span>
          {status?.account_sid_masked && <span> · {status.account_sid_masked}</span>}
        </div>
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="px-4 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary/90 disabled:opacity-60"
        >
          {saving ? "Saving..." : "Save settings"}
        </button>
      </div>
    </div>
  );
}
