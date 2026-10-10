import { useEffect, useState } from "react";
import { Loader2, Save, ShieldCheck, Info } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  RECORDING_MODES,
  RETENTION_OPTIONS,
  DEFAULT_NOTICE_TEXT,
  loadRecordingSettings,
  saveRecordingSettings,
} from "@/lib/recordingService";

/** Sub-account recording policy: auto-record mode, caller notice, retention. Admins only. */
export default function RecordingSettingsPanel({ accountId }) {
  const [settings, setSettings] = useState(null);
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setSettings(null);
    setLoadError("");
    loadRecordingSettings(accountId)
      .then((s) => {
        if (cancelled) return;
        setSettings(s);
        setSaved(s);
      })
      .catch((e) => !cancelled && setLoadError(e?.message || "Could not load recording settings."));
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (loadError) return <p className="text-sm text-red-600">{loadError}</p>;
  if (!settings) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const dirty = JSON.stringify(settings) !== JSON.stringify(saved);
  const autoOn = settings.mode !== "off";
  const patch = (p) => setSettings((s) => ({ ...s, ...p }));

  const save = async () => {
    setSaving(true);
    try {
      await saveRecordingSettings(accountId, settings);
      setSaved(settings);
      toast.success("Recording settings saved");
    } catch (e) {
      toast.error(e?.message || "Could not save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-semibold text-foreground mb-2">Automatic recording</p>
        <div className="grid sm:grid-cols-2 gap-2">
          {RECORDING_MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => patch({ mode: m.value })}
              className={cn(
                "text-left px-3 py-2.5 rounded-xl border transition-colors cursor-pointer",
                settings.mode === m.value ? "border-blue-600 bg-blue-50" : "border-border bg-white hover:bg-muted/50"
              )}
            >
              <span className={cn("text-sm font-semibold block", settings.mode === m.value ? "text-blue-700" : "text-foreground")}>
                {m.label}
              </span>
              <span className="text-xs text-muted-foreground">{m.hint}</span>
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground mt-2 flex items-start gap-1.5">
          <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
          Agents can always start a recording by hand from the dialer during a call, whatever this is set to.
        </p>
      </div>

      <div className={cn("rounded-xl border border-border p-4 space-y-3", !autoOn && "opacity-60")}>
        <label className="flex items-start justify-between gap-3 cursor-pointer">
          <span>
            <span className="text-sm font-semibold text-foreground flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600" /> Announce recording to the other person
            </span>
            <span className="text-xs text-muted-foreground block mt-0.5">
              Played automatically at the start of every automatically-recorded call. Many countries and US states
              require everyone on a call to be told — keep this on unless your legal advice says otherwise.
            </span>
          </span>
          <input
            type="checkbox"
            checked={settings.notice}
            disabled={!autoOn}
            onChange={(e) => patch({ notice: e.target.checked })}
            className="w-4 h-4 mt-1 rounded text-blue-600 cursor-pointer"
          />
        </label>
        {settings.notice && (
          <div>
            <label className="text-xs font-semibold text-muted-foreground block mb-1">Announcement wording</label>
            <textarea
              value={settings.noticeText}
              disabled={!autoOn}
              onChange={(e) => patch({ noticeText: e.target.value.slice(0, 300) })}
              placeholder={DEFAULT_NOTICE_TEXT}
              rows={2}
              className="w-full text-sm p-2.5 border border-border rounded-lg outline-none focus:ring-1 focus:ring-blue-500 resize-none bg-white"
            />
            <p className="text-[11px] text-muted-foreground mt-1">Leave blank to use the standard wording. {settings.noticeText.length}/300</p>
          </div>
        )}
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-2">
          Recordings you start by hand are <b>not</b> announced automatically — tell the person on the call that you are
          recording.
        </p>
      </div>

      <div>
        <label className="text-sm font-semibold text-foreground block mb-1.5">Delete recordings automatically after</label>
        <select
          value={settings.retentionDays}
          onChange={(e) => patch({ retentionDays: Number(e.target.value) })}
          className="text-sm border border-border rounded-lg px-3 py-2 bg-white outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
        >
          {RETENTION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground mt-1.5">
          Permanently removes the audio (from Twilio too) once it is older than this. Runs daily; "Keep forever" never
          deletes anything.
        </p>
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        {dirty && (
          <button type="button" onClick={() => setSettings(saved)} className="px-3 py-2 text-sm rounded-lg border border-border hover:bg-muted cursor-pointer">
            Discard
          </button>
        )}
        <button
          type="button"
          onClick={save}
          disabled={!dirty || saving}
          className="px-4 py-2 text-sm font-bold rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white flex items-center gap-2 cursor-pointer"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Save settings
        </button>
      </div>
    </div>
  );
}
