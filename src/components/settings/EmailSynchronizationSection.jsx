import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Mail, CheckCircle2, AlertCircle, RefreshCw, Unplug,
  ExternalLink, Star, ShieldCheck, ArrowRight, Info
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useConnectedMailboxes } from "@/hooks/useConnectedMailboxes";
import { connectMailbox, disconnectMailbox, setDefaultMailbox } from "@/lib/mailboxService";

// Clean Google & Microsoft SVG icons
function GoogleIcon({ className = "w-5 h-5" }) {
  return (
    <svg className={className} viewBox="0 0 24 24">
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
    <svg className={className} viewBox="0 0 24 24">
      <path fill="#F25022" d="M1 1h10v10H1z" />
      <path fill="#7FBA00" d="M13 1h10v10H13z" />
      <path fill="#00A4EF" d="M1 13h10v10H1z" />
      <path fill="#FFB900" d="M13 13h10v10H13z" />
    </svg>
  );
}

export default function EmailSynchronizationSection({ currentUserEmail = "" }) {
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
      toast.success(`Successfully connected ${label}${email ? ` (${email})` : ""}!`);
      // Clean query params from URL without full reload
      params.delete("mailbox_connected");
      params.delete("mailbox_email");
      const nextSearch = params.toString();
      const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash;
      window.history.replaceState({}, "", nextUrl);
      reload();
    } else if (error) {
      toast.error(`Mailbox connection failed: ${error}`);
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
      toast.error(err.message || `Failed to initiate ${provider} connection`);
      setConnectingProvider(null);
    }
  };

  const handleDisconnect = async (provider) => {
    const label = provider === "google" ? "Gmail" : "Outlook";
    setDisconnectingProvider(provider);
    try {
      await disconnectMailbox(provider);
      toast.success(`Disconnected ${label} mailbox`);
      await reload();
    } catch (err) {
      console.error("Disconnect mailbox error:", err);
      toast.error(err.message || `Failed to disconnect ${label}`);
    } finally {
      setDisconnectingProvider(null);
    }
  };

  const handleSetDefault = async (provider) => {
    setSettingDefault(provider);
    try {
      await setDefaultMailbox(provider);
      const label = provider === "google" ? "Gmail" : "Outlook";
      toast.success(`Set ${label} as your default sending mailbox`);
      await reload();
    } catch (err) {
      console.error("Set default mailbox error:", err);
      toast.error(err.message || "Failed to set default sending account");
    } finally {
      setSettingDefault(null);
    }
  };

  const totalConnected = (googleConn ? 1 : 0) + (msConn ? 1 : 0);

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-6">
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">Email Synchronization</h2>
            <Badge variant="outline" className="text-[10px] font-semibold text-blue-600 bg-blue-50/60 border-blue-200">
              OAuth 2.0
            </Badge>
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl leading-relaxed">
            Synchronize your personal or work email account. When connected, all emails you send from Nirantar using the email feature will be sent directly from your synchronized mailbox—using that mailbox address as the <span className="font-semibold text-slate-700">From</span> address instead of your Nirantar login email.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={reload}
          disabled={loading}
          className="text-xs text-slate-500 hover:text-slate-800 self-start sm:self-auto cursor-pointer"
          title="Refresh connection status"
        >
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin text-blue-600" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Info Callout: Login vs Sending Email */}
      {currentUserEmail && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-blue-50/60 border border-blue-100 text-xs text-blue-900">
          <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold">Nirantar Login Account: <span className="font-mono text-blue-800">{currentUserEmail}</span></p>
            <p className="text-slate-600 text-[11px] leading-relaxed">
              Your login email is used solely for CRM authentication. Connecting a Gmail or Outlook mailbox allows you to send outbound emails as that mailbox address.
            </p>
          </div>
        </div>
      )}

      {/* Provider Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* ================= 1. GMAIL ================= */}
        <div className={`p-5 rounded-xl border transition-all ${
          googleConn
            ? "border-emerald-200 bg-emerald-50/20"
            : "border-slate-200 bg-slate-50/30"
        }`}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center shadow-xs shrink-0">
                <GoogleIcon className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Gmail</h3>
                  {googleConn?.is_default && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded">
                      <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                      Default
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">Google OAuth 2.0 &bull; Gmail API</p>
              </div>
            </div>

            {googleConn ? (
              <Badge className="bg-emerald-100 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 text-[10px] font-semibold shrink-0">
                Connected
              </Badge>
            ) : (
              <Badge variant="outline" className="text-slate-500 border-slate-300 text-[10px] font-medium shrink-0">
                Not connected
              </Badge>
            )}
          </div>

          {/* Details / Action */}
          <div className="mt-4 pt-3 border-t border-slate-200/60 space-y-3">
            {googleConn ? (
              <>
                <div className="p-2.5 bg-white border border-slate-200 rounded-lg">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Connected Mailbox</p>
                  <p className="text-xs font-mono font-semibold text-slate-800 break-all mt-0.5">
                    {googleConn.email}
                  </p>
                  <p className="text-[11px] text-emerald-700 mt-1 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                    All Nirantar emails will send From: <span className="font-mono font-semibold">{googleConn.email}</span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {totalConnected > 1 && !googleConn.is_default ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleSetDefault("google")}
                      disabled={settingDefault === "google"}
                      className="text-xs text-blue-600 hover:text-blue-700 hover:bg-blue-50 p-0 h-auto cursor-pointer"
                    >
                      {settingDefault === "google" ? "Updating..." : "Set as default sending account"}
                    </Button>
                  ) : <div />}

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleDisconnect("google")}
                    disabled={disconnectingProvider === "google"}
                    className="text-xs text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer h-8"
                  >
                    <Unplug className="w-3 h-3 mr-1 text-red-500" />
                    {disconnectingProvider === "google" ? "Disconnecting..." : "Disconnect"}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Sign in with your Google Account to authorize Nirantar to send emails on your behalf via Gmail API. No password is stored.
                </p>
                <div className="pt-1">
                  <Button
                    type="button"
                    onClick={() => handleConnect("google")}
                    disabled={connectingProvider === "google"}
                    className="w-full bg-[#1e66f5] hover:bg-[#1554cd] text-white text-xs font-semibold h-9 rounded-lg shadow-xs cursor-pointer flex items-center justify-center gap-2"
                  >
                    <GoogleIcon className="w-4 h-4 bg-white rounded-full p-0.5" />
                    {connectingProvider === "google" ? "Connecting to Google..." : "Connect Gmail"}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* ================= 2. OUTLOOK ================= */}
        <div className={`p-5 rounded-xl border transition-all ${
          msConn
            ? "border-emerald-200 bg-emerald-50/20"
            : "border-slate-200 bg-slate-50/30"
        }`}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center shadow-xs shrink-0">
                <MicrosoftIcon className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Outlook / Microsoft 365</h3>
                  {msConn?.is_default && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded">
                      <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                      Default
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">Microsoft identity platform &bull; Graph API</p>
              </div>
            </div>

            {msConn ? (
              <Badge className="bg-emerald-100 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 text-[10px] font-semibold shrink-0">
                Connected
              </Badge>
            ) : (
              <Badge variant="outline" className="text-slate-500 border-slate-300 text-[10px] font-medium shrink-0">
                Not connected
              </Badge>
            )}
          </div>

          {/* Details / Action */}
          <div className="mt-4 pt-3 border-t border-slate-200/60 space-y-3">
            {msConn ? (
              <>
                <div className="p-2.5 bg-white border border-slate-200 rounded-lg">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Connected Mailbox</p>
                  <p className="text-xs font-mono font-semibold text-slate-800 break-all mt-0.5">
                    {msConn.email}
                  </p>
                  <p className="text-[11px] text-emerald-700 mt-1 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                    All Nirantar emails will send From: <span className="font-mono font-semibold">{msConn.email}</span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {totalConnected > 1 && !msConn.is_default ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleSetDefault("microsoft")}
                      disabled={settingDefault === "microsoft"}
                      className="text-xs text-blue-600 hover:text-blue-700 hover:bg-blue-50 p-0 h-auto cursor-pointer"
                    >
                      {settingDefault === "microsoft" ? "Updating..." : "Set as default sending account"}
                    </Button>
                  ) : <div />}

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleDisconnect("microsoft")}
                    disabled={disconnectingProvider === "microsoft"}
                    className="text-xs text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer h-8"
                  >
                    <Unplug className="w-3 h-3 mr-1 text-red-500" />
                    {disconnectingProvider === "microsoft" ? "Disconnecting..." : "Disconnect"}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Sign in with your Microsoft account (personal, work, or school) to authorize sending via Microsoft Graph API.
                </p>
                <div className="pt-1">
                  <Button
                    type="button"
                    onClick={() => handleConnect("microsoft")}
                    disabled={connectingProvider === "microsoft"}
                    className="w-full bg-[#1e66f5] hover:bg-[#1554cd] text-white text-xs font-semibold h-9 rounded-lg shadow-xs cursor-pointer flex items-center justify-center gap-2"
                  >
                    <MicrosoftIcon className="w-4 h-4 bg-white rounded-xs p-0.5" />
                    {connectingProvider === "microsoft" ? "Connecting to Microsoft..." : "Connect Outlook"}
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Multiple Connected Providers Selector */}
      {totalConnected > 1 && (
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
              Default Outgoing Mailbox
            </span>
            <span className="text-[11px] text-slate-500">
              Pre-selected in email composers
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            {connections.map((c) => (
              <button
                key={c.provider}
                type="button"
                onClick={() => handleSetDefault(c.provider)}
                disabled={settingDefault === c.provider}
                className={`p-3 rounded-lg border text-left flex items-center justify-between transition-all cursor-pointer ${
                  c.is_default
                    ? "bg-white border-blue-500 ring-2 ring-blue-500/20 shadow-xs"
                    : "bg-white/60 border-slate-200 hover:border-slate-300"
                }`}
              >
                <div className="flex items-center gap-2.5 truncate">
                  {c.provider === "google" ? <GoogleIcon className="w-4 h-4 shrink-0" /> : <MicrosoftIcon className="w-4 h-4 shrink-0" />}
                  <div className="truncate">
                    <p className="text-xs font-semibold text-slate-900 leading-none">{c.label}</p>
                    <p className="text-[11px] font-mono text-slate-600 truncate mt-1">{c.email}</p>
                  </div>
                </div>
                {c.is_default && (
                  <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full shrink-0">
                    Active
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Security Note Footer */}
      <div className="pt-2 border-t border-slate-100 flex items-center gap-2 text-[11px] text-slate-500">
        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
        <span>
          Tokens are encrypted with AES-256-GCM and stored securely on the backend. Passwords are never requested or stored.
        </span>
      </div>
    </div>
  );
}
