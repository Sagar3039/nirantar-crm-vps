import { BRAND } from "@/lib/brand";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, RefreshCw, Unplug, ShieldCheck, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, StatusPill } from "@/components/app/kit";
import { SkeletonInline } from "@/components/ui/skeleton";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { connectMailbox, disconnectMailbox, setDefaultMailbox } from "@/lib/mailboxService";
import { useTranslation, Trans } from "@/i18n/react";

// Clean Google & Microsoft SVG icons
function GoogleIcon({ className = "w-5 h-5" }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
      />
    </svg>
  );
}

function MicrosoftIcon({ className = "w-5 h-5" }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24">
      <path fill="#F25022" d="M1 1h10v10H1z" />
      <path fill="#7FBA00" d="M13 1h10v10H13z" />
      <path fill="#00A4EF" d="M1 13h10v10H1z" />
      <path fill="#FFB900" d="M13 13h10v10H13z" />
    </svg>
  );
}

export default function EmailSynchronizationSection({ currentUserEmail = "" }) {
  const { t } = useTranslation("settings");
  const {
    connections,
    configured,
    loading,
    reload,
  } = useConnectedMailboxes();

  const [connectingProvider, setConnectingProvider] = useState(null);
  const [disconnectingProvider, setDisconnectingProvider] = useState(null);
  const [settingDefault, setSettingDefault] = useState(null);

  // Handle return from OAuth callback (query params in URL)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("mailbox_connected");
    const email = params.get("mailbox_email");
    const error = params.get("mailbox_error");

    if (connected) {
      const label = connected === "google" ? "Gmail" : "Outlook";
      toast.success(email ? t("email.sync.connected_email", { label, email }) : t("email.sync.connected_toast", { label }));
      // Clean query params from URL without full reload
      params.delete("mailbox_connected");
      params.delete("mailbox_email");
      const nextSearch = params.toString();
      const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash;
      window.history.replaceState({}, "", nextUrl);
      reload();
    } else if (error) {
      toast.error(t("email.sync.connect_failed", { error }));
      params.delete("mailbox_error");
      params.delete("mailbox_provider");
      const nextSearch = params.toString();
      const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash;
      window.history.replaceState({}, "", nextUrl);
      reload();
    }
  }, [reload]);

  const googleConn = connections.find((c) => c.provider === "google");
  const msConn = connections.find((c) => c.provider === "microsoft");

  const handleConnect = async (provider) => {
    setConnectingProvider(provider);
    try {
      const returnUrl = window.location.href.split("?")[0];
      await connectMailbox(provider, returnUrl);
    } catch (err) {
      console.error("Connect mailbox error:", err);
      toast.error(err.message || t("email.sync.initiate_failed", { provider }));
      setConnectingProvider(null);
    }
  };

  const handleDisconnect = async (provider) => {
    const label = provider === "google" ? "Gmail" : "Outlook";
    setDisconnectingProvider(provider);
    try {
      await disconnectMailbox(provider);
      toast.success(t("email.sync.disconnected", { label }));
      await reload();
    } catch (err) {
      console.error("Disconnect mailbox error:", err);
      toast.error(err.message || t("email.sync.disconnect_failed", { label }));
    } finally {
      setDisconnectingProvider(null);
    }
  };

  const handleSetDefault = async (provider) => {
    setSettingDefault(provider);
    try {
      await setDefaultMailbox(provider);
      const label = provider === "google" ? "Gmail" : "Outlook";
      toast.success(t("email.sync.default_set", { label }));
      await reload();
    } catch (err) {
      console.error("Set default mailbox error:", err);
      toast.error(err.message || t("email.sync.default_failed"));
    } finally {
      setSettingDefault(null);
    }
  };

  const totalConnected = (googleConn ? 1 : 0) + (msConn ? 1 : 0);

  const providers = [
    {
      key: "google",
      name: "Gmail",
      icon: GoogleIcon,
      conn: googleConn,
      connectLabel: t("email.sync.connect_gmail"),
      connectingLabel: t("email.sync.connecting_google"),
      hint: t("email.sync.gmail_hint"),
    },
    {
      key: "microsoft",
      name: "Outlook / Microsoft 365", // i18n-ignore (product name)
      icon: MicrosoftIcon,
      conn: msConn,
      connectLabel: t("email.sync.connect_outlook"),
      connectingLabel: t("email.sync.connecting_microsoft"),
      hint: t("email.sync.outlook_hint"),
    },
  ];

  return (
    <Section
      flush
      title={t("email.sync.title")}
      description={t("email.sync.description", { brand: BRAND.name })}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={reload} disabled={loading} title={t("email.sync.refresh_title")}>
          <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : ""} />
          {t("common:actions.refresh")}
        </Button>
      }
    >
      {currentUserEmail && (
        <div className="mx-5 mb-3 flex items-start gap-2.5 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
          <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-4" />
          <p>
            <Trans t={t} i18nKey="email.sync.sign_in_as" values={{ email: currentUserEmail }} components={{ m: <span className="font-mono text-ink-2" /> }} />
          </p>
        </div>
      )}

      <ul className="divide-y divide-line border-t border-line">
        {providers.map((p) => {
          const Icon = p.icon;
          const conn = p.conn;
          return (
            <li key={p.key} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2">
                  <Icon className="h-[18px] w-[18px]" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[13.5px] font-medium text-ink">{p.name}</h3>
                    {conn ? <StatusPill tone="green">{t("email.sync.connected")}</StatusPill> : loading ? <SkeletonInline className="w-24" /> : <StatusPill>{t("email.sync.not_connected")}</StatusPill>}
                    {conn?.is_default && <StatusPill tone="blue" dot={false}>{t("email.sync.default")}</StatusPill>}
                  </div>
                  {conn ? (
                    <p className="mt-0.5 truncate text-[12.5px] text-ink-3">
                      <Trans t={t} i18nKey="email.sync.sending_from" values={{ email: conn.email }} components={{ m: <span className="font-mono text-ink-2" /> }} />
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[12.5px] text-ink-3">{p.hint}</p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2 sm:pl-4">
                {conn ? (
                  <>
                    {totalConnected > 1 && !conn.is_default && (
                      <Button type="button" variant="ghost" size="sm" onClick={() => handleSetDefault(p.key)} disabled={settingDefault === p.key}>
                        {settingDefault === p.key ? t("email.sync.updating") : t("email.sync.make_default")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleDisconnect(p.key)}
                      disabled={disconnectingProvider === p.key}
                      className="text-red-300 hover:text-red-200"
                    >
                      <Unplug aria-hidden="true" />
                      {disconnectingProvider === p.key ? t("email.sync.disconnecting") : t("email.sync.disconnect")}
                    </Button>
                  </>
                ) : (
                  <Button type="button" variant="outline" size="sm" onClick={() => handleConnect(p.key)} disabled={connectingProvider === p.key}>
                    <Icon className="h-4 w-4" />
                    {connectingProvider === p.key ? p.connectingLabel : p.connectLabel}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {totalConnected > 1 && (
        <fieldset className="border-t border-line px-5 py-4">
          <legend className="sr-only">{t("email.sync.default_mailbox")}</legend>
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-[12.5px] font-medium text-ink-2">{t("email.sync.default_mailbox")}</p>
            <p className="text-[12px] text-ink-3">{t("email.sync.default_hint")}</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {connections.map((c) => (
              <button
                key={c.provider}
                type="button"
                aria-pressed={Boolean(c.is_default)}
                onClick={() => handleSetDefault(c.provider)}
                disabled={settingDefault === c.provider}
                className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  c.is_default ? "border-line-2 bg-surface-3" : "border-line bg-surface-1 hover:bg-surface-2"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  {c.provider === "google" ? <GoogleIcon className="h-4 w-4 shrink-0" /> : <MicrosoftIcon className="h-4 w-4 shrink-0" />}
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-medium text-ink">{c.label}</span>
                    <span className="block truncate font-mono text-[11.5px] text-ink-3">{c.email}</span>
                  </span>
                </span>
                {c.is_default && <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-400" />}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <p className="flex items-center gap-2 border-t border-line px-5 py-3 text-[12px] text-ink-3">
        <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        {t("email.sync.tokens_note", { brand: BRAND.name })}
      </p>
    </Section>
  );
}
