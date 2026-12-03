/**
 * Platform Settings > "Media Storage apps": what Media Storage's "Connect Drive" and "Connect Canva" need.
 *   Google Drive  the Google sign-in app of Gmail / calendar sync (already set) + a Google Picker browser key
 *   Canva         a Canva Connect integration: Client ID + Client secret
 * Saved by the VPS mediaLibrary callable (platform_apps_save, server/src/files/mediaLibrary.js) into the server-only
 * app_platform_secrets row "media"; the Canva secret is sealed there with CREDENTIALS_KEY, and neither the secret nor
 * the key is ever sent back (only "saved" / "not saved"). A value set as a server env var wins and is shown as "set on
 * the server". docs/vps/FIREBASE_ZERO.md "Media Storage".
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { mediaPlatformApps } from "@/components/marketing/media/mediaApi";
import { Notice } from "@/components/settings/email/parts";
import { CopyRow, LoadError, LoadingRows, SaveBar, SecretInput, useReportDirty } from "@/components/platform/settings/parts";

export const CANVA_ID_RE = /^OC-[A-Za-z0-9_-]{6,80}$/;
export const PICKER_KEY_RE = /^AIza[\w-]{30,60}$/;

const DRIVE_STEPS = [
  "Google Cloud console, the project of the Gmail / calendar sign-in app: APIs & Services > Library: enable “Google Drive API” and “Google Picker API”.",
  "Credentials > the OAuth client (Web application): add the redirect URI below under “Authorized redirect URIs”, and this app's address under “Authorized JavaScript origins”.",
  "Credentials > Create credentials > API key: restrict it to the Google Picker API and to this app's addresses (HTTP referrers), then paste it here.",
  "People only grant access to the files they pick (drive.file scope): no Google verification is needed for it.",
];
const CANVA_STEPS = [
  "canva.com/developers > Your integrations > Create an integration (Private is enough for your own Canva team; Public needs Canva's review).",
  "Scopes: design:meta:read, design:content:read (read) and profile:read.",
  "Authentication: add the redirect URL below.",
  "Configuration: copy the Client ID, click “Generate secret”, and paste both here.",
];

function useDirtyReporter(onDirty, key, dirty) {
  useEffect(() => { onDirty(key, dirty); }, [key, dirty, onDirty]);
  useEffect(() => () => onDirty(key, false), [key, onDirty]);
}

function CanvaForm({ view, onSaved, onDirty }) {
  const current = view.canva || {};
  const fromEnv = current.source === "env";
  const [id, setId] = useState(current.client_id || "");
  const [secretTyped, setSecretTyped] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const secretRef = useRef(null);
  useEffect(() => { setId(current.client_id || ""); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  const on = Boolean(current.client_id && current.has_secret);
  const dirty = !fromEnv && (id !== (current.client_id || "") || secretTyped);
  useDirtyReporter(onDirty, "canva", dirty);

  const save = async (e) => {
    e.preventDefault();
    const secret = secretRef.current?.value?.trim() || "";
    if (!CANVA_ID_RE.test(id.trim())) { setError("The Canva Client ID starts with OC-."); document.getElementById("media-canva-id")?.focus(); return; }
    const keepsSecret = current.has_secret && current.client_id === id.trim();
    if (!secret && !keepsSecret) { setError("Enter the Canva Client secret."); document.getElementById("media-canva-secret")?.focus(); return; }
    setError("");
    setSaving(true);
    try {
      const v = await mediaPlatformApps("platform_apps_save", { app: "canva", client_id: id.trim(), client_secret: secret });
      if (secretRef.current) secretRef.current.value = "";
      setSecretTyped(false);
      setSavedVersion((n) => n + 1);
      onSaved(v);
      toast.success("Canva saved. Connect Canva now works in Media Storage.");
    } catch (err) {
      toast.error(err?.message || "Couldn't save.");
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setId(current.client_id || "");
    if (secretRef.current) secretRef.current.value = "";
    setSecretTyped(false);
    setError("");
  };

  return (
    <form onSubmit={save} noValidate autoComplete="off" aria-label="Canva app" className="border-t border-line">
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[13.5px] font-semibold text-ink">Canva</h3>
          <StatusPill tone={on ? "green" : "neutral"}>{on ? "Set up" : "Not set up"}</StatusPill>
        </div>
        {fromEnv ? (
          <p className="text-[12.5px] text-ink-3">Set on the server (CANVA_CLIENT_ID / CANVA_CLIENT_SECRET), which wins over this form. Client ID: <span className="font-mono">{current.client_id || "missing"}</span>.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="media-canva-id" label="Client ID" error={error && !CANVA_ID_RE.test(id.trim()) ? error : undefined}>
              <Input value={id} onChange={(e) => { setId(e.target.value); setError(""); }} autoComplete="off" spellCheck={false} disabled={saving} placeholder="OC-…" className="font-mono" />
            </Field>
            <SecretInput
              id="media-canva-secret"
              label="Client secret"
              saved={Boolean(current.has_secret)}
              inputRef={secretRef}
              disabled={saving}
              onTyped={(v) => { setSecretTyped(v); if (v) setError(""); }}
              savedVersion={savedVersion}
              error={error && CANVA_ID_RE.test(id.trim()) ? error : undefined}
            />
          </div>
        )}
        <details className="text-[12.5px] text-ink-3">
          <summary className="cursor-pointer text-ink-2">Setup steps</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">{CANVA_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
        </details>
      </div>
      {!fromEnv && <SaveBar dirty={dirty} saving={saving} saveText="Save Canva" savedText={on ? "Saved" : "Not saved yet"} onDiscard={discard} />}
    </form>
  );
}

function DriveForm({ view, onSaved, onDirty }) {
  const current = view.drive || {};
  const fromEnv = current.source === "env";
  const [typed, setTyped] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const keyRef = useRef(null);
  const on = Boolean(current.has_picker_key);
  const dirty = !fromEnv && typed;
  useDirtyReporter(onDirty, "drive", dirty);

  const save = async (e) => {
    e.preventDefault();
    const key = keyRef.current?.value?.trim() || "";
    if (!PICKER_KEY_RE.test(key)) { setError("A Google API key starts with AIza."); document.getElementById("media-picker-key")?.focus(); return; }
    setError("");
    setSaving(true);
    try {
      const v = await mediaPlatformApps("platform_apps_save", { app: "drive", picker_api_key: key });
      if (keyRef.current) keyRef.current.value = "";
      setTyped(false);
      setSavedVersion((n) => n + 1);
      onSaved(v);
      toast.success("Google Picker key saved. Connect Drive now works in Media Storage.");
    } catch (err) {
      toast.error(err?.message || "Couldn't save.");
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (keyRef.current) keyRef.current.value = "";
    setTyped(false);
    setError("");
  };

  return (
    <form onSubmit={save} noValidate autoComplete="off" aria-label="Google Drive" className="border-t border-line">
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[13.5px] font-semibold text-ink">Google Drive</h3>
          <StatusPill tone={on ? "green" : "neutral"}>{on ? "Set up" : "Not set up"}</StatusPill>
        </div>
        <p className="text-[12.5px] text-ink-3">Signs people in with the same Google app as Gmail and calendar sync. The Google Picker (the file chooser) also needs a browser API key.</p>
        {fromEnv ? (
          <p className="text-[12.5px] text-ink-3">The Picker key is set on the server (GOOGLE_PICKER_API_KEY), which wins over this form.</p>
        ) : (
          <SecretInput
            id="media-picker-key"
            label="Google Picker API key"
            saved={on}
            inputRef={keyRef}
            disabled={saving}
            onTyped={(v) => { setTyped(v); if (v) setError(""); }}
            savedVersion={savedVersion}
            error={error || undefined}
            hint="Restricted to the Google Picker API and this app's addresses. Google requires it in the browser."
          />
        )}
        <details className="text-[12.5px] text-ink-3">
          <summary className="cursor-pointer text-ink-2">Setup steps</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">{DRIVE_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
        </details>
      </div>
      {!fromEnv && <SaveBar dirty={dirty} saving={saving} saveText="Save key" savedText={on ? "Saved" : "Not saved yet"} onDiscard={discard} />}
    </form>
  );
}

export default function MediaAppsSettings() {
  const [view, setView] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [dirtyForms, setDirtyForms] = useState({});
  const onDirty = useCallback((key, on) => setDirtyForms((d) => (Boolean(d[key]) === on ? d : { ...d, [key]: on })), []);
  useReportDirty("media", Object.values(dirtyForms).some(Boolean));

  useEffect(() => {
    let alive = true;
    setError("");
    mediaPlatformApps("platform_apps").then((v) => alive && setView(v)).catch((err) => alive && setError(err?.message || "Couldn't load the Media Storage apps."));
    return () => { alive = false; };
  }, [attempt]);

  const count = view ? Number(Boolean(view.drive?.has_picker_key)) + Number(Boolean(view.canva?.client_id && view.canva?.has_secret)) : 0;
  return (
    <Section
      title="Media Storage Apps"
      description="What “Connect Drive” and “Connect Canva” in every sub-account's Media Storage sign in through. Each person connects their own Drive or Canva."
      actions={view ? <StatusPill tone={count ? "green" : "neutral"}>{count} of 2 set up</StatusPill> : null}
      flush
    >
      {error ? <LoadError message={error} onRetry={() => setAttempt((n) => n + 1)} /> : !view ? <LoadingRows rows={2} /> : (
        <>
          <div className="space-y-4 border-t border-line p-5">
            {!view.token_key && (
              <Notice tone="amber"><p>The token encryption key (CREDENTIALS_KEY) isn&apos;t set on the server, so Drive and Canva sign-ins can&apos;t be stored. Set it in /etc/nirantar/api.env and restart the API (docs/vps/FIREBASE_ZERO.md).</p></Notice>
            )}
            <CopyRow label="Redirect URI (register it in the Google OAuth client and in the Canva integration)" value={view.redirect_uri} />
          </div>
          <DriveForm view={view} onSaved={setView} onDirty={onDirty} />
          <CanvaForm view={view} onSaved={setView} onDirty={onDirty} />
        </>
      )}
    </Section>
  );
}
