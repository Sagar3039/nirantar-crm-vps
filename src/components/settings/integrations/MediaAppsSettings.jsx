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
import { Trans, useTranslation } from "@/i18n/react";

export const CANVA_ID_RE = /^OC-[A-Za-z0-9_-]{6,80}$/;
export const PICKER_KEY_RE = /^AIza[\w-]{30,60}$/;

// Setup steps: settings:integrations.media.drive_steps.* / canva_steps.*
const DRIVE_STEPS = ["enable_apis", "oauth_client", "api_key", "scope"];
const CANVA_STEPS = ["create", "scopes", "auth", "configuration"];

function useDirtyReporter(onDirty, key, dirty) {
  useEffect(() => { onDirty(key, dirty); }, [key, dirty, onDirty]);
  useEffect(() => () => onDirty(key, false), [key, onDirty]);
}

function CanvaForm({ view, onSaved, onDirty }) {
  const { t } = useTranslation("settings");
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
    if (!CANVA_ID_RE.test(id.trim())) { setError(t("integrations.media.canva_id_invalid")); document.getElementById("media-canva-id")?.focus(); return; }
    const keepsSecret = current.has_secret && current.client_id === id.trim();
    if (!secret && !keepsSecret) { setError(t("integrations.media.canva_secret_missing")); document.getElementById("media-canva-secret")?.focus(); return; }
    setError("");
    setSaving(true);
    try {
      const v = await mediaPlatformApps("platform_apps_save", { app: "canva", client_id: id.trim(), client_secret: secret });
      if (secretRef.current) secretRef.current.value = "";
      setSecretTyped(false);
      setSavedVersion((n) => n + 1);
      onSaved(v);
      toast.success(t("integrations.media.canva_saved"));
    } catch (err) {
      toast.error(err?.message || t("integrations.media.save_failed"));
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
    <form onSubmit={save} noValidate autoComplete="off" aria-label={t("integrations.media.canva_label")} className="border-t border-line">
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          {/* i18n-ignore: product name */}
          <h3 className="text-[13.5px] font-semibold text-ink">Canva</h3>
          <StatusPill tone={on ? "green" : "neutral"}>{on ? t("integrations.media.set_up") : t("integrations.media.not_set_up")}</StatusPill>
        </div>
        {fromEnv ? (
          <p className="text-[12.5px] text-ink-3">
            <Trans t={t} i18nKey="integrations.media.canva_env" values={{ id: current.client_id || t("integrations.media.missing") }} components={{ v: <span className="font-mono" /> }} />
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="media-canva-id" label={t("integrations.media.client_id")} error={error && !CANVA_ID_RE.test(id.trim()) ? error : undefined}>
              {/* i18n-ignore: sample value */}
              <Input value={id} onChange={(e) => { setId(e.target.value); setError(""); }} autoComplete="off" spellCheck={false} disabled={saving} placeholder="OC-…" className="font-mono" />
            </Field>
            <SecretInput
              id="media-canva-secret"
              label={t("integrations.media.client_secret")}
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
          <summary className="cursor-pointer text-ink-2">{t("integrations.media.setup_steps")}</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">{CANVA_STEPS.map((k) => <li key={k}>{t(`integrations.media.canva_steps.${k}`)}</li>)}</ol>
        </details>
      </div>
      {!fromEnv && <SaveBar dirty={dirty} saving={saving} saveText={t("integrations.media.save_canva")} savedText={on ? t("integrations.media.saved") : t("integrations.media.not_saved")} onDiscard={discard} />}
    </form>
  );
}

function DriveForm({ view, onSaved, onDirty }) {
  const { t } = useTranslation("settings");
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
    if (!PICKER_KEY_RE.test(key)) { setError(t("integrations.media.picker_key_invalid")); document.getElementById("media-picker-key")?.focus(); return; }
    setError("");
    setSaving(true);
    try {
      const v = await mediaPlatformApps("platform_apps_save", { app: "drive", picker_api_key: key });
      if (keyRef.current) keyRef.current.value = "";
      setTyped(false);
      setSavedVersion((n) => n + 1);
      onSaved(v);
      toast.success(t("integrations.media.drive_saved"));
    } catch (err) {
      toast.error(err?.message || t("integrations.media.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (keyRef.current) keyRef.current.value = "";
    setTyped(false);
    setError("");
  };

  return ( // i18n-ignore: product name
    <form onSubmit={save} noValidate autoComplete="off" aria-label="Google Drive" className="border-t border-line">
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          {/* i18n-ignore: product name */}
          <h3 className="text-[13.5px] font-semibold text-ink">Google Drive</h3>
          <StatusPill tone={on ? "green" : "neutral"}>{on ? t("integrations.media.set_up") : t("integrations.media.not_set_up")}</StatusPill>
        </div>
        <p className="text-[12.5px] text-ink-3">{t("integrations.media.drive_intro")}</p>
        {fromEnv ? (
          <p className="text-[12.5px] text-ink-3">{t("integrations.media.drive_env")}</p>
        ) : (
          <SecretInput
            id="media-picker-key"
            label={t("integrations.media.picker_key")}
            saved={on}
            inputRef={keyRef}
            disabled={saving}
            onTyped={(v) => { setTyped(v); if (v) setError(""); }}
            savedVersion={savedVersion}
            error={error || undefined}
            hint={t("integrations.media.picker_key_hint")}
          />
        )}
        <details className="text-[12.5px] text-ink-3">
          <summary className="cursor-pointer text-ink-2">{t("integrations.media.setup_steps")}</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">{DRIVE_STEPS.map((k) => <li key={k}>{t(`integrations.media.drive_steps.${k}`)}</li>)}</ol>
        </details>
      </div>
      {!fromEnv && <SaveBar dirty={dirty} saving={saving} saveText={t("integrations.media.save_key")} savedText={on ? t("integrations.media.saved") : t("integrations.media.not_saved")} onDiscard={discard} />}
    </form>
  );
}

export default function MediaAppsSettings() {
  const { t } = useTranslation("settings");
  const [view, setView] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [dirtyForms, setDirtyForms] = useState({});
  const onDirty = useCallback((key, on) => setDirtyForms((d) => (Boolean(d[key]) === on ? d : { ...d, [key]: on })), []);
  useReportDirty("media", Object.values(dirtyForms).some(Boolean));

  useEffect(() => {
    let alive = true;
    setError("");
    mediaPlatformApps("platform_apps").then((v) => alive && setView(v)).catch((err) => alive && setError(err?.message || t("integrations.media.load_failed")));
    return () => { alive = false; };
  }, [attempt]);

  const count = view ? Number(Boolean(view.drive?.has_picker_key)) + Number(Boolean(view.canva?.client_id && view.canva?.has_secret)) : 0;
  return (
    <Section
      title={t("integrations.media.title")}
      description={t("integrations.media.description")}
      actions={view ? <StatusPill tone={count ? "green" : "neutral"}>{t("integrations.media.count", { count, total: 2 })}</StatusPill> : null}
      flush
    >
      {error ? <LoadError message={error} onRetry={() => setAttempt((n) => n + 1)} /> : !view ? <LoadingRows rows={2} /> : (
        <>
          <div className="space-y-4 border-t border-line p-5">
            {!view.token_key && (
              <Notice tone="amber"><p>{t("integrations.media.no_token_key")}</p></Notice>
            )}
            <CopyRow label={t("integrations.media.redirect_uri")} value={view.redirect_uri} />
          </div>
          <DriveForm view={view} onSaved={setView} onDirty={onDirty} />
          <CanvaForm view={view} onSaved={setView} onDirty={onDirty} />
        </>
      )}
    </Section>
  );
}
