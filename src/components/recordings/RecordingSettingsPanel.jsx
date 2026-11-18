import { useCallback, useEffect, useId, useState } from "react";
import { Loader2, Save, ShieldCheck, Info, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  RECORDING_MODES,
  RETENTION_OPTIONS,
  DEFAULT_NOTICE_TEXT,
  loadRecordingSettings,
  saveRecordingSettings,
} from "@/lib/recordingService";

const sameSettings = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Sub-account recording policy: auto-record mode, caller notice, retention. Admins only.
 * Saves through the saveRecordingSettings callable (the server checks the caller and the values).
 * onDirtyChange(bool) tells the page about unsaved edits (it confirms before switching tabs);
 * onSaved(settings) runs after a successful save.
 */
export default function RecordingSettingsPanel({ accountId, onDirtyChange, onSaved }) {
  const [settings, setSettings] = useState(null);
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [loadNonce, setLoadNonce] = useState(0);
  const legendId = useId();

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
      .catch((e) => {
        if (cancelled) return;
        setLoadError(e?.code === "permission-denied"
          ? "You don't have permission to view recording settings."
          : e?.message || "Could not load recording settings.");
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, loadNonce]);

  const dirty = Boolean(settings && saved && !sameSettings(settings, saved));

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // tell the page we're clean when the panel goes away
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // warn before reloading / closing the tab with unsaved edits
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const patch = useCallback((p) => {
    setSaveError("");
    setSettings((s) => ({ ...s, ...p }));
  }, []);

  if (loadError) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/25 bg-red-500/10 px-4 py-3">
        <p className="text-[13px] text-red-300">{loadError}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => setLoadNonce((n) => n + 1)}>
          <RotateCw aria-hidden="true" />
          Retry
        </Button>
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="space-y-3" role="status">
        <span className="sr-only">Loading recording settings…</span>
        <div aria-hidden="true" className="h-16 animate-pulse rounded-lg bg-surface-2" />
        <div aria-hidden="true" className="h-24 animate-pulse rounded-lg bg-surface-2" />
      </div>
    );
  }

  const autoOn = settings.mode !== "off";

  const save = async () => {
    setSaving(true);
    setSaveError("");
    try {
      const result = await saveRecordingSettings(accountId, settings);
      const next = { ...settings, ...result };
      setSettings(next);
      setSaved(next);
      onSaved?.(next);
      toast.success("Recording settings saved");
    } catch (e) {
      const message = e?.message || "Could not save recording settings.";
      setSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <fieldset>
        <legend id={legendId} className="mb-2 text-[13px] font-medium text-ink">Automatic recording</legend>
        <div role="radiogroup" aria-labelledby={legendId} className="grid gap-2 sm:grid-cols-2">
          {RECORDING_MODES.map((m) => {
            const active = settings.mode === m.value;
            const inputId = `${legendId}-${m.value}`;
            return (
              <label
                key={m.value}
                htmlFor={inputId}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/50",
                  active ? "border-primary/60 bg-primary/10" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
                )}
              >
                <input
                  id={inputId}
                  type="radio"
                  name={`${legendId}-mode`}
                  value={m.value}
                  checked={active}
                  onChange={() => patch({ mode: m.value })}
                  aria-describedby={`${inputId}-hint`}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[#2563eb] focus-visible:outline-none"
                />
                <span>
                  <span className="block text-[13.5px] font-medium text-ink">{m.label}</span>
                  <span id={`${inputId}-hint`} className="block text-[12.5px] text-ink-3">{m.hint}</span>
                </span>
              </label>
            );
          })}
        </div>
        <p className="mt-2 flex items-start gap-1.5 text-[12.5px] text-ink-3">
          <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Agents can always start a recording by hand from the dialer, whatever this is set to.
        </p>
      </fieldset>

      <div className={cn("space-y-3 rounded-lg border border-line p-4", !autoOn && "opacity-60")}>
        <label htmlFor="rec-notice" className="flex cursor-pointer items-start justify-between gap-4">
          <span>
            <span className="flex items-center gap-1.5 text-[13.5px] font-medium text-ink">
              <ShieldCheck aria-hidden="true" className="h-4 w-4 text-ink-3" />
              Announce recording to the other person
            </span>
            <span className="mt-0.5 block text-[12.5px] leading-5 text-ink-3">
              Plays at the start of every call while automatic recording is on (even calls it doesn&rsquo;t record). Many countries and US states require everyone on a
              call to be told, so keep this on unless your legal advice says otherwise.
            </span>
          </span>
          <input
            id="rec-notice"
            type="checkbox"
            checked={settings.notice}
            disabled={!autoOn}
            onChange={(e) => patch({ notice: e.target.checked })}
            className="mt-1 h-4 w-4 cursor-pointer rounded accent-[#2563eb]"
          />
        </label>
        {settings.notice && (
          <div>
            <label htmlFor="rec-notice-text" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Announcement wording</label>
            <Textarea
              id="rec-notice-text"
              value={settings.noticeText}
              disabled={!autoOn}
              onChange={(e) => patch({ noticeText: e.target.value.slice(0, 300) })}
              placeholder={DEFAULT_NOTICE_TEXT}
              rows={2}
              aria-describedby="rec-notice-text-hint"
              className="resize-none"
            />
            <p id="rec-notice-text-hint" className="mt-1 flex justify-between text-[12px] text-ink-3">
              <span>Leave blank to use the standard wording.</span>
              <span className="tabular-nums">{settings.noticeText.length}/300</span>
            </p>
          </div>
        )}
        <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-300">
          Recordings you start by hand are not announced automatically. Tell the person on the call that you are recording.
        </p>
      </div>

      <div>
        <label htmlFor="rec-retention" className="mb-1.5 block text-[13px] font-medium text-ink">Delete recordings automatically after</label>
        <select
          id="rec-retention"
          value={settings.retentionDays}
          onChange={(e) => patch({ retentionDays: Number(e.target.value) })}
          aria-describedby="rec-retention-hint"
          className="h-9 rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
        >
          {RETENTION_OPTIONS.some((o) => o.value === settings.retentionDays) ? null : (
            <option value={settings.retentionDays}>{settings.retentionDays} days</option>
          )}
          {RETENTION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <div id="rec-retention-hint" className="mt-1.5 space-y-1 text-[12.5px] text-ink-3">
          <p>
            Permanently removes the audio (from Twilio too) once it is older than this. Runs daily. “Keep forever” never deletes anything.
          </p>
          <p>Recordings on hold are never auto-deleted.</p>
        </div>
      </div>

      {saveError && (
        <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
          {saveError}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
        {dirty && <span className="mr-auto text-[12.5px] text-amber-300">Unsaved changes</span>}
        {dirty && (
          <Button type="button" variant="ghost" onClick={() => { setSaveError(""); setSettings(saved); }} disabled={saving}>
            Discard Changes
          </Button>
        )}
        <Button type="button" onClick={save} disabled={!dirty || saving}>
          {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />}
          {saving ? "Saving…" : "Save Settings"}
        </Button>
      </div>
    </div>
  );
}
