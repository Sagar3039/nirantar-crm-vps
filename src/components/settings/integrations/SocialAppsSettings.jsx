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

const APPS = [
  {
    key: "linkedin",
    title: "LinkedIn",
    networks: ["linkedin"],
    idLabel: "Client ID",
    idKey: "client_id",
    secretLabel: "Client secret",
    toggles: [{ key: "organizations", label: "Company pages (Community Management API approved)" }],
    steps: [
      "Create an app at linkedin.com/developers (it must be linked to a LinkedIn company page).",
      "Products: add “Sign In with LinkedIn using OpenID Connect” and “Share on LinkedIn” (personal profiles, approved instantly).",
      "For company pages, request “Community Management API”; switch the toggle on once LinkedIn approves it.",
      "Auth tab: add the redirect URL below, then copy the Client ID and Client secret here.",
    ],
  },
  {
    key: "google",
    title: "Google (YouTube & Business Profile)",
    networks: ["youtube", "gbp"],
    idLabel: "OAuth client ID",
    idKey: "client_id",
    secretLabel: "Client secret",
    toggles: [
      { key: "youtube", label: "YouTube (YouTube Data API v3 enabled)" },
      { key: "gbp", label: "Google Business Profile (API access approved by Google)" },
    ],
    steps: [
      "Google Cloud console: enable “YouTube Data API v3” and, once Google grants access, the Business Profile APIs.",
      "OAuth consent screen: add the scopes youtube.upload, youtube.readonly and business.manage; publish the app and complete Google’s verification.",
      "Credentials: create an OAuth client of type “Web application”, add the redirect URI below, copy the ID and secret here.",
      "Until YouTube’s API audit is passed, uploads from the API are kept private by YouTube (the planner says so).",
    ],
  },
  {
    key: "threads",
    title: "Threads",
    networks: ["threads"],
    idLabel: "Threads app ID",
    idKey: "app_id",
    secretLabel: "Threads app secret",
    steps: [
      "In your Meta app add the “Access the Threads API” use case; its Settings show the Threads app ID and secret.",
      "Add the redirect URI below to “Redirect callback URLs”; request threads_basic and threads_content_publish (App Review for other users).",
    ],
  },
  {
    key: "pinterest",
    title: "Pinterest",
    networks: ["pinterest"],
    idLabel: "App ID",
    idKey: "client_id",
    secretLabel: "App secret key",
    steps: [
      "developers.pinterest.com > My apps > Connect app; request Standard access for pins:write.",
      "Add the redirect URI below, then copy the App ID and secret key here.",
    ],
  },
  {
    key: "tiktok",
    title: "TikTok",
    networks: ["tiktok"],
    idLabel: "Client key",
    idKey: "client_key",
    secretLabel: "Client secret",
    steps: [
      "developers.tiktok.com: create an app, add Login Kit and the Content Posting API (Direct Post).",
      "Scopes: user.info.basic, user.info.profile, video.publish. Add the redirect URI below.",
      "Until TikTok audits the app, posts can only be private (“Only me”); the planner explains this to users.",
    ],
  },
];

/** One developer app: its ID, its write-only secret, its switches; saved on its own. */
function AppForm({ app, view, onSaved, onDirty }) {
  const current = view?.[app.key] || {};
  const togglesOf = () => Object.fromEntries((app.toggles || []).map((t) => [t.key, current[t.key] === true]));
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
    if (!id.trim()) { setError(`Enter the ${app.idLabel}.`); document.getElementById(`social-${app.key}-id`)?.focus(); return; }
    if (!secret && !current.has_secret) { setError(`Enter the ${app.secretLabel.toLowerCase()}.`); document.getElementById(`social-${app.key}-secret`)?.focus(); return; }
    setError("");
    setSaving(true);
    try {
      const v = await callPlanner("save_app", { app: app.key, client_id: id.trim(), client_secret: secret, ...toggles });
      if (secretRef.current) secretRef.current.value = "";
      setSecretTyped(false);
      setSavedVersion((n) => n + 1);
      onSaved(v);
      toast.success(`${app.title} saved.`);
    } catch (err) {
      toast.error(err?.message || "Couldn't save.");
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
    <form onSubmit={save} noValidate autoComplete="off" aria-label={`${app.title} app`} className="border-t border-line">
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1">{app.networks.map((n) => <NetworkGlyph key={n} network={n} />)}</span>
          <h3 className="text-[13.5px] font-semibold text-ink">{app.title}</h3>
          <StatusPill tone={on ? "green" : "neutral"}>{on ? "Set up" : "Not set up"}</StatusPill>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`social-${app.key}-id`} label={app.idLabel} error={error && !id.trim() ? error : undefined}>
            <Input value={id} onChange={(e) => { setId(e.target.value); setError(""); }} autoComplete="off" spellCheck={false} disabled={saving} className="font-mono" />
          </Field>
          <SecretInput
            id={`social-${app.key}-secret`}
            label={app.secretLabel}
            saved={Boolean(current.has_secret)}
            inputRef={secretRef}
            disabled={saving}
            onTyped={(v) => { setSecretTyped(v); if (v) setError(""); }}
            savedVersion={savedVersion}
            error={error && id.trim() ? error : undefined}
          />
        </div>
        {(app.toggles || []).map((t) => (
          <label key={t.key} className="flex cursor-pointer items-center justify-between gap-3 text-[13px] text-ink-2">
            {t.label}
            <Switch checked={toggles[t.key]} disabled={saving} onCheckedChange={(v) => setToggles((s) => ({ ...s, [t.key]: v }))} />
          </label>
        ))}
        <details className="text-[12.5px] text-ink-3">
          <summary className="cursor-pointer text-ink-2">Setup steps</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">{app.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        </details>
      </div>
      <SaveBar dirty={dirty} saving={saving} saveText={`Save ${app.title.split(" ")[0]}`} savedText={saved ? "Saved" : "Not saved yet"} onDiscard={discard} />
    </form>
  );
}

export default function SocialAppsSettings() {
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
    callPlanner("app_status").then((v) => alive && setView(v)).catch((err) => alive && setError(err?.message || "Couldn't load the Social Planner apps."));
    return () => { alive = false; };
  }, [attempt]);

  const setMeta = async (enabled) => {
    setSavingMeta(true);
    try {
      setView(await callPlanner("save_app", { app: "meta", enabled }));
      toast.success(enabled ? "Facebook and Instagram publishing is on." : "Facebook and Instagram publishing is off.");
    } catch (err) {
      toast.error(err?.message || "Couldn't save.");
    } finally {
      setSavingMeta(false);
    }
  };

  const count = view ? APPS.filter((a) => view[a.key]?.[a.idKey] && view[a.key]?.has_secret).length + (view.meta?.app_configured && view.meta?.enabled ? 1 : 0) : 0;
  return (
    <Section
      title="Social Planner Apps"
      description="The developer apps sub-accounts connect their social accounts through (Marketing > Social Planner). Bluesky needs no app: accounts connect with an app password."
      actions={view ? <StatusPill tone={count ? "green" : "neutral"}>{count} of {APPS.length + 1} set up</StatusPill> : null}
      flush
    >
      {error ? <LoadError message={error} onRetry={() => setAttempt((n) => n + 1)} /> : !view ? <LoadingRows rows={3} /> : (
        <>
          <div className="space-y-4 border-t border-line p-5">
            {!view.token_key && (
              <Notice tone="amber"><p>The token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY) isn&apos;t set, so no network can be connected. Set the secret and redeploy the functions (DEPLOY.md).</p></Notice>
            )}
            <CopyRow label="OAuth redirect URI (register it in every app below and in the Meta app)" value={view.redirect_uri} />
          </div>

          <div className="space-y-3 border-t border-line p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1"><NetworkGlyph network="facebook" /><NetworkGlyph network="instagram" /></span>
              <h3 className="text-[13.5px] font-semibold text-ink">Facebook &amp; Instagram (the Meta app)</h3>
              <StatusPill tone={view.meta.app_configured && view.meta.enabled ? "green" : "neutral"}>{view.meta.app_configured && view.meta.enabled ? "Set up" : "Not set up"}</StatusPill>
            </div>
            <label className="flex cursor-pointer items-center justify-between gap-3 text-[13px] text-ink-2">
              <span>Use the Meta app for publishing (it has pages_manage_posts, pages_read_engagement, instagram_basic and instagram_content_publish). Saves right away.</span>
              <Switch checked={view.meta.enabled} disabled={savingMeta || !view.meta.app_configured} onCheckedChange={setMeta} />
            </label>
            {!view.meta.app_configured && <p className="text-[12.5px] text-ink-3">Save the Meta app (App ID, App Secret) in the Facebook &amp; Instagram section first.</p>}
            <details className="text-[12.5px] text-ink-3">
              <summary className="cursor-pointer text-ink-2">Setup steps</summary>
              <ol className="ml-5 mt-2 list-decimal space-y-1">
                <li>In the Meta app, Facebook Login for Business → Settings: add the redirect URI above to &ldquo;Valid OAuth Redirect URIs&rdquo;.</li>
                <li>Request the permissions pages_manage_posts, pages_read_engagement, instagram_basic and instagram_content_publish (App Review: Advanced Access).</li>
                <li>While the app is in Development mode only people with a role on the app can connect; switch it to Live after review.</li>
              </ol>
            </details>
          </div>

          {APPS.map((app) => <AppForm key={app.key} app={app} view={view} onSaved={setView} onDirty={onDirty} />)}
        </>
      )}
    </Section>
  );
}
