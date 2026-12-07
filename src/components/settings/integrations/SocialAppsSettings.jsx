/**
 * Platform Settings > "Social Planner apps": the developer apps every sub-account connects its social accounts
 * through (Marketing > Social Planner). Saved by the socialPlanner callable (op save_app) into the server-only
 * PlatformSecret/social document; secrets are encrypted there and never sent back (only "saved" / "not saved").
 * Bluesky needs nothing here. DEPLOY.md "Social Planner" has the full steps and the app reviews each network needs.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { callPlanner } from "@/components/marketing/social/socialApi";
import { NetworkGlyph } from "@/components/marketing/social/NetworkIcon";
import { Notice } from "@/components/settings/email/parts";
import { CopyRow, LoadError, LoadingRows, SaveBar, SecretInput, useReportDirty } from "@/components/platform/settings/parts";
import { useTranslation } from "@/i18n/react";

/**
 * The developer apps. Labels live in settings:integrations.social.apps.<key>.* (title, id_label, secret_label,
 * toggles.<toggle>, steps.<step>); `brand` names the Save button.
 */
const APPS = [
  { key: "linkedin", brand: "LinkedIn", networks: ["linkedin"], idKey: "client_id", toggles: ["organizations"], steps: ["create", "products", "company_pages", "auth"] },
  { key: "google", brand: "Google", networks: ["youtube", "gbp"], idKey: "client_id", toggles: ["youtube", "gbp"], steps: ["enable", "consent", "credentials", "audit"] },
  { key: "threads", brand: "Threads", networks: ["threads"], idKey: "app_id", steps: ["use_case", "redirect"] },
  { key: "pinterest", brand: "Pinterest", networks: ["pinterest"], idKey: "client_id", steps: ["create", "redirect"] },
  { key: "tiktok", brand: "TikTok", networks: ["tiktok"], idKey: "client_key", steps: ["create", "scopes", "audit"] },
];

/** One developer app: its ID, its write-only secret, its switches; saved on its own. */
function AppForm({ app, view, onSaved, onDirty }) {
  const { t } = useTranslation("settings");
  const text = (k, o) => t(`integrations.social.apps.${app.key}.${k}`, o);
  const title = text("title");
  const idLabel = text("id_label");
  const secretLabel = text("secret_label");
  const current = view?.[app.key] || {};
  const togglesOf = () => Object.fromEntries((app.toggles || []).map((k) => [k, current[k] === true]));
  const [id, setId] = useState(current[app.idKey] || "");
  const [toggles, setToggles] = useState(togglesOf);
  const [secretTyped, setSecretTyped] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const secretRef = useRef(null);
  useEffect(() => {
    setId(current[app.idKey] || "");
    setToggles(togglesOf());
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  const saved = Boolean(current[app.idKey] && current.has_secret);
  const on = saved && (!app.toggles || app.key !== "google" || toggles.youtube || toggles.gbp);
  const dirty = id !== (current[app.idKey] || "") || secretTyped || JSON.stringify(toggles) !== JSON.stringify(togglesOf());
  useEffect(() => { onDirty(app.key, dirty); }, [app.key, dirty, onDirty]);
  useEffect(() => () => onDirty(app.key, false), [app.key, onDirty]);

  const save = async (e) => {
    e.preventDefault();
    const secret = secretRef.current?.value?.trim() || "";
    if (!id.trim()) { setError(t("integrations.social.enter_value", { label: idLabel })); document.getElementById(`social-${app.key}-id`)?.focus(); return; }
    if (!secret && !current.has_secret) { setError(t("integrations.social.enter_value", { label: secretLabel.toLowerCase() })); document.getElementById(`social-${app.key}-secret`)?.focus(); return; }
    setError("");
    setSaving(true);
    try {
      const v = await callPlanner("save_app", { app: app.key, client_id: id.trim(), client_secret: secret, ...toggles });
      if (secretRef.current) secretRef.current.value = "";
      setSecretTyped(false);
      setSavedVersion((n) => n + 1);
      onSaved(v);
      toast.success(t("integrations.social.app_saved", { name: title }));
    } catch (err) {
      toast.error(err?.message || t("integrations.media.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setId(current[app.idKey] || "");
    setToggles(togglesOf());
    if (secretRef.current) secretRef.current.value = "";
    setSecretTyped(false);
    setError("");
  };

  return (
    <form onSubmit={save} noValidate autoComplete="off" aria-label={t("integrations.social.app_label", { name: title })} className="border-t border-line">
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1">{app.networks.map((n) => <NetworkGlyph key={n} network={n} />)}</span>
          <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
          <StatusPill tone={on ? "green" : "neutral"}>{on ? t("integrations.media.set_up") : t("integrations.media.not_set_up")}</StatusPill>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`social-${app.key}-id`} label={idLabel} error={error && !id.trim() ? error : undefined}>
            <Input value={id} onChange={(e) => { setId(e.target.value); setError(""); }} autoComplete="off" spellCheck={false} disabled={saving} className="font-mono" />
          </Field>
          <SecretInput
            id={`social-${app.key}-secret`}
            label={secretLabel}
            saved={Boolean(current.has_secret)}
            inputRef={secretRef}
            disabled={saving}
            onTyped={(v) => { setSecretTyped(v); if (v) setError(""); }}
            savedVersion={savedVersion}
            error={error && id.trim() ? error : undefined}
          />
        </div>
        {(app.toggles || []).map((k) => (
          <label key={k} className="flex cursor-pointer items-center justify-between gap-3 text-[13px] text-ink-2">
            {text(`toggles.${k}`)}
            <Switch checked={toggles[k]} disabled={saving} onCheckedChange={(v) => setToggles((s) => ({ ...s, [k]: v }))} />
          </label>
        ))}
        <details className="text-[12.5px] text-ink-3">
          <summary className="cursor-pointer text-ink-2">{t("integrations.media.setup_steps")}</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">{app.steps.map((k) => <li key={k}>{text(`steps.${k}`)}</li>)}</ol>
        </details>
      </div>
      <SaveBar dirty={dirty} saving={saving} saveText={t("integrations.social.save_app", { name: app.brand })} savedText={saved ? t("integrations.media.saved") : t("integrations.media.not_saved")} onDiscard={discard} />
    </form>
  );
}

export default function SocialAppsSettings() {
  const { t } = useTranslation("settings");
  const [view, setView] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [savingMeta, setSavingMeta] = useState(false);
  const [dirtyApps, setDirtyApps] = useState({});
  const onDirty = useCallback((key, on) => setDirtyApps((d) => (Boolean(d[key]) === on ? d : { ...d, [key]: on })), []);
  useReportDirty("social", Object.values(dirtyApps).some(Boolean));

  useEffect(() => {
    let alive = true;
    setError("");
    callPlanner("app_status").then((v) => alive && setView(v)).catch((err) => alive && setError(err?.message || t("integrations.social.load_failed")));
    return () => { alive = false; };
  }, [attempt]);

  const setMeta = async (enabled) => {
    setSavingMeta(true);
    try {
      setView(await callPlanner("save_app", { app: "meta", enabled }));
      toast.success(enabled ? t("integrations.social.meta_on") : t("integrations.social.meta_off"));
    } catch (err) {
      toast.error(err?.message || t("integrations.media.save_failed"));
    } finally {
      setSavingMeta(false);
    }
  };

  const count = view ? APPS.filter((a) => view[a.key]?.[a.idKey] && view[a.key]?.has_secret).length + (view.meta?.app_configured && view.meta?.enabled ? 1 : 0) : 0;
  return (
    <Section
      title={t("integrations.social.title")}
      description={t("integrations.social.description")}
      actions={view ? <StatusPill tone={count ? "green" : "neutral"}>{t("integrations.media.count", { count, total: APPS.length + 1 })}</StatusPill> : null}
      flush
    >
      {error ? <LoadError message={error} onRetry={() => setAttempt((n) => n + 1)} /> : !view ? <LoadingRows rows={3} /> : (
        <>
          <div className="space-y-4 border-t border-line p-5">
            {!view.token_key && (
              <Notice tone="amber"><p>{t("integrations.social.no_token_key")}</p></Notice>
            )}
            <CopyRow label={t("integrations.social.redirect_uri")} value={view.redirect_uri} />
          </div>

          <div className="space-y-3 border-t border-line p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1"><NetworkGlyph network="facebook" /><NetworkGlyph network="instagram" /></span>
              <h3 className="text-[13.5px] font-semibold text-ink">{t("integrations.social.meta_title")}</h3>
              <StatusPill tone={view.meta.app_configured && view.meta.enabled ? "green" : "neutral"}>{view.meta.app_configured && view.meta.enabled ? t("integrations.media.set_up") : t("integrations.media.not_set_up")}</StatusPill>
            </div>
            <label className="flex cursor-pointer items-center justify-between gap-3 text-[13px] text-ink-2">
              <span>{t("integrations.social.meta_switch")}</span>
              <Switch checked={view.meta.enabled} disabled={savingMeta || !view.meta.app_configured} onCheckedChange={setMeta} />
            </label>
            {!view.meta.app_configured && <p className="text-[12.5px] text-ink-3">{t("integrations.social.meta_needs_app")}</p>}
            <details className="text-[12.5px] text-ink-3">
              <summary className="cursor-pointer text-ink-2">{t("integrations.media.setup_steps")}</summary>
              <ol className="ml-5 mt-2 list-decimal space-y-1">
                <li>{t("integrations.social.meta_steps.redirect")}</li>
                <li>{t("integrations.social.meta_steps.permissions")}</li>
                <li>{t("integrations.social.meta_steps.live")}</li>
              </ol>
            </details>
          </div>

          {APPS.map((app) => <AppForm key={app.key} app={app} view={view} onSaved={setView} onDirty={onDirty} />)}
        </>
      )}
    </Section>
  );
}
