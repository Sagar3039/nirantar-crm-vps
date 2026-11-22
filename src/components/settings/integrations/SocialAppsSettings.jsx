/**
 * Platform Settings > "Social Planner apps": the developer apps every sub-account connects its social accounts
 * through (Marketing > Social Planner). Saved by the socialPlanner callable (op save_app) into the server-only
 * PlatformSecret/social document; secrets are encrypted there and never sent back (only "saved" / "not saved").
 * Bluesky needs nothing here. DEPLOY.md "Social Planner" has the full steps and the app reviews each network needs.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { callPlanner } from "@/components/marketing/social/socialApi";
import { NetworkGlyph } from "@/components/marketing/social/NetworkIcon";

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

function CopyRow({ label, value }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-ink-2">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-ink" title={value}>{value || "—"}</code>
        <Button type="button" size="sm" variant="outline" aria-label={`Copy ${label}`} disabled={!value} onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            toast.error("Couldn't copy. Select the text and copy it instead.");
          }
        }}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

function AppForm({ app, view, onSaved }) {
  const current = view?.[app.key] || {};
  const [id, setId] = useState(current[app.idKey] || "");
  const [secret, setSecret] = useState("");
  const [toggles, setToggles] = useState(() => Object.fromEntries((app.toggles || []).map((t) => [t.key, current[t.key] === true])));
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setId(current[app.idKey] || "");
    setToggles(Object.fromEntries((app.toggles || []).map((t) => [t.key, current[t.key] === true])));
  }, [view]);
  const saved = Boolean(current[app.idKey] && current.has_secret);
  const on = saved && (!app.toggles || app.key !== "google" || toggles.youtube || toggles.gbp);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const v = await callPlanner("save_app", { app: app.key, client_id: id.trim(), client_secret: secret.trim(), ...toggles });
      setSecret("");
      onSaved(v);
      toast.success(`${app.title} saved.`);
    } catch (err) {
      toast.error(err?.message || "Couldn't save.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2">
        <span className="flex items-center gap-1">{app.networks.map((n) => <NetworkGlyph key={n} network={n} />)}</span>
        <h3 className="text-[13.5px] font-semibold text-ink">{app.title}</h3>
        <StatusPill tone={on ? "green" : "neutral"}>{on ? "Set up" : "Not set up"}</StatusPill>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={app.idLabel}><Input value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
        <Field label={app.secretLabel} hint={current.has_secret ? "Saved. Leave empty to keep it." : undefined}>
          <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" placeholder={current.has_secret ? "••••••••" : ""} />
        </Field>
      </div>
      {(app.toggles || []).map((t) => (
        <label key={t.key} className="flex items-center justify-between gap-3 text-[13px] text-ink-2">
          {t.label}
          <Switch checked={toggles[t.key]} onCheckedChange={(v) => setToggles((s) => ({ ...s, [t.key]: v }))} />
        </label>
      ))}
      <details className="text-[12.5px] text-ink-3">
        <summary className="cursor-pointer text-ink-2">Setup steps</summary>
        <ol className="ml-5 mt-2 list-decimal space-y-1">{app.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      </details>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={saving || !id.trim()}><Save aria-hidden="true" />{saving ? "Saving…" : `Save ${app.title.split(" ")[0]}`}</Button>
      </div>
    </form>
  );
}

export default function SocialAppsSettings() {
  const [view, setView] = useState(null);
  const [error, setError] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  useEffect(() => {
    callPlanner("app_status").then(setView).catch((err) => setError(err?.message || "Couldn't load the Social Planner apps."));
  }, []);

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

  return (
    <Section title="Social Planner apps" description="The developer apps sub-accounts connect their social accounts through (Marketing > Social Planner). Bluesky needs no app: accounts connect with an app password.">
      {error ? (
        <p className="text-[13px] text-red-300">{error}</p>
      ) : !view ? (
        <p className="text-[13px] text-ink-3">Loading…</p>
      ) : (
        <div className="space-y-5">
          {!view.token_key && (
            <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
              The token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY) isn’t set, so no network can be connected. Set the secret and redeploy the functions (DEPLOY.md).
            </p>
          )}
          <CopyRow label="OAuth redirect URI (register it in every app below and in the Meta app)" value={view.redirect_uri} />

          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1"><NetworkGlyph network="facebook" /><NetworkGlyph network="instagram" /></span>
              <h3 className="text-[13.5px] font-semibold text-ink">Facebook &amp; Instagram (the Meta app above)</h3>
              <StatusPill tone={view.meta.app_configured && view.meta.enabled ? "green" : "neutral"}>{view.meta.app_configured && view.meta.enabled ? "Set up" : "Not set up"}</StatusPill>
            </div>
            <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">
              Use the Meta app for publishing (it has pages_manage_posts, pages_read_engagement, instagram_basic and instagram_content_publish)
              <Switch checked={view.meta.enabled} disabled={savingMeta || !view.meta.app_configured} onCheckedChange={setMeta} />
            </label>
            {!view.meta.app_configured && <p className="text-[12.5px] text-ink-3">Save the Meta app (App ID, App Secret) in the section above first.</p>}
            <details className="text-[12.5px] text-ink-3">
              <summary className="cursor-pointer text-ink-2">Setup steps</summary>
              <ol className="ml-5 mt-2 list-decimal space-y-1">
                <li>In the Meta app, Facebook Login for Business → Settings: add the redirect URI above to “Valid OAuth Redirect URIs”.</li>
                <li>Request the permissions pages_manage_posts, pages_read_engagement, instagram_basic and instagram_content_publish (App Review: Advanced Access).</li>
                <li>While the app is in Development mode only people with a role on the app can connect; switch it to Live after review.</li>
              </ol>
            </details>
          </div>

          {APPS.map((app) => <AppForm key={app.key} app={app} view={view} onSaved={setView} />)}
        </div>
      )}
    </Section>
  );
}
