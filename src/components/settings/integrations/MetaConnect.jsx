import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, Facebook, Instagram, Loader2, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonLines } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import i18n from "@/i18n";
import { useTranslation } from "@/i18n/react";

/**
 * Facebook Messenger + Instagram DMs on Settings > Integrations. One Meta connection (a Facebook Page and the
 * Instagram professional account linked to it) serves both cards. Tokens never reach the browser: the callables in
 * functions/src/conversations/meta/connect.js return names and status only.
 *
 * Flow: "Connect" -> Facebook Login (same tab) -> back here with ?meta=<nonce> -> page picker (MetaConnectPagePicker).
 */

export function callMeta(name, data) {
  return httpsCallable(functions, name)(data).then((r) => r.data);
}

/** Loads the sub-account's Meta connections and handles the return from Facebook Login. */
export function useMetaIntegration(accountId) {
  const { t } = useTranslation("settings");
  const [state, setState] = useState({ loading: true, appConfigured: false, canManage: false, connections: [], error: null });
  const [connecting, setConnecting] = useState(false);
  const [busyPage, setBusyPage] = useState(null);
  const [pickerNonce, setPickerNonce] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();

  const reload = useCallback(async () => {
    if (!accountId) return;
    try {
      const res = await callMeta("metaConnections", { accountId });
      setState({ loading: false, appConfigured: Boolean(res?.appConfigured), canManage: Boolean(res?.canManage), connections: res?.connections || [], error: null });
    } catch (err) {
      setState((s) => ({ ...s, loading: false, error: err?.message || i18n.t("settings:metaConnect.card.load_failed") }));
    }
  }, [accountId]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Back from Facebook Login: ?meta=<nonce> opens the page picker, ?meta_error=<message> explains what went wrong.
  const returnedNonce = searchParams.get("meta");
  const returnedError = searchParams.get("meta_error");
  useEffect(() => {
    if (!returnedNonce && !returnedError) return;
    const next = new URLSearchParams(searchParams);
    next.delete("meta");
    next.delete("meta_error");
    setSearchParams(next, { replace: true });
    if (returnedError) toast.error(returnedError);
    if (returnedNonce) setPickerNonce(returnedNonce);
  }, [returnedNonce, returnedError, searchParams, setSearchParams]);

  const connect = useCallback(async () => {
    setConnecting(true);
    try {
      const res = await callMeta("metaConnectUrl", { accountId });
      if (!res?.url) throw new Error(t("metaConnect.card.connect_failed"));
      window.location.assign(res.url);
    } catch (err) {
      toast.error(err?.message || t("metaConnect.card.connect_failed"));
      setConnecting(false);
    }
  }, [accountId, t]);

  const disconnect = useCallback(async (conn) => {
    const ok = await confirmAction({
      title: conn.page_name ? t("metaConnect.disconnect.title", { name: conn.page_name }) : t("metaConnect.disconnect.title_default"),
      description: conn.ig_username ? t("metaConnect.disconnect.body_ig", { username: conn.ig_username }) : t("metaConnect.disconnect.body"),
      confirmText: t("metaConnect.disconnect.confirm"),
      tone: "danger",
    });
    if (!ok) return;
    setBusyPage(conn.page_id);
    try {
      await callMeta("metaDisconnect", { accountId, pageId: conn.page_id });
      toast.success(conn.page_name ? t("metaConnect.disconnect.done", { name: conn.page_name }) : t("metaConnect.disconnect.done_default"));
      await reload();
    } catch (err) {
      toast.error(err?.message || t("metaConnect.disconnect.failed"));
    } finally {
      setBusyPage(null);
    }
  }, [accountId, reload, t]);

  return { ...state, reload, connect, connecting, disconnect, busyPage, pickerNonce, closePicker: () => setPickerNonce(null) };
}

function ConnectionStatusPill({ meta, items }) {
  const { t } = useTranslation("settings");
  if (meta.loading) return <StatusPill tone="neutral" dot={false}>{t("metaConnect.status.checking")}</StatusPill>;
  if (!meta.appConfigured) return <StatusPill tone="neutral" dot={false}>{t("metaConnect.status.unavailable")}</StatusPill>;
  if (!items.length) return <StatusPill tone="neutral">{t("metaConnect.status.not_connected")}</StatusPill>;
  if (items.some((c) => c.status !== "connected")) return <StatusPill tone="amber">{t("metaConnect.status.attention")}</StatusPill>;
  return <StatusPill tone="green">{t("metaConnect.status.connected")}</StatusPill>;
}

function ConnectionRow({ conn, kind, meta }) {
  const { t } = useTranslation("settings");
  const problem = conn.status === "needs_reconnect" ? t("metaConnect.row.expired") : conn.status === "error" ? conn.last_error || t("metaConnect.row.error") : null;
  const pageName = conn.page_name || t("metaConnect.row.page_default");
  const primary = kind === "instagram" ? `@${conn.ig_username || "instagram"}` : pageName;
  const secondary = kind === "instagram" ? t("metaConnect.row.via", { name: pageName }) : conn.ig_username ? `Instagram @${conn.ig_username}` : t("metaConnect.row.no_instagram");
  return (
    <li className="flex items-start gap-2 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-ink" title={primary}>{primary}</p>
        <p className="truncate text-[12px] text-ink-3" title={secondary}>{secondary}</p>
        {problem && (
          <p className="mt-1 flex items-start gap-1 text-[12px] text-amber-300">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{problem}</span>
          </p>
        )}
      </div>
      {meta.canManage && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[12px]"
          disabled={meta.busyPage === conn.page_id}
          onClick={() => meta.disconnect(conn)}
          aria-label={t("metaConnect.row.disconnect_label", { name: conn.page_name || t("metaConnect.row.page_short") })}
        >
          {meta.busyPage === conn.page_id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Unplug aria-hidden="true" />}
          {t("metaConnect.disconnect.confirm")}
        </Button>
      )}
    </li>
  );
}

/**
 * Card for "facebook" (Messenger) or "instagram" (DMs). Same look as the other integration cards.
 * Without `meta.canManage` (not an admin) the connect button stays visible but locked, so people can ask for access.
 */
export function MetaConnectCard({ kind, item, meta }) {
  const { t } = useTranslation("settings");
  const { accountId } = useParams();
  const Icon = kind === "instagram" ? Instagram : Facebook;
  const items = kind === "instagram" ? meta.connections.filter((c) => c.ig_account_id) : meta.connections;
  const hasPages = meta.connections.length > 0;

  let body;
  if (meta.loading) {
    body = <SkeletonLines lines={2} label={t("metaConnect.card.checking")} />;
  } else if (meta.error) {
    body = <p role="alert" className="text-[12.5px] text-red-300">{meta.error}</p>;
  } else if (!meta.appConfigured) {
    body = <p className="text-[12.5px] text-ink-3">{t("metaConnect.card.no_app")}</p>;
  } else if (!hasPages) {
    body = meta.canManage ? null : <p className="text-[12.5px] text-ink-3">{t("metaConnect.card.ask_admin")}</p>;
  } else if (!items.length) {
    body = (
      <p className="text-[12.5px] text-ink-3">
        {t("metaConnect.card.no_instagram")}
      </p>
    );
  } else {
    body = (
      <ul className="-my-2 divide-y divide-line" aria-label={kind === "instagram" ? t("metaConnect.card.list_instagram") : t("metaConnect.card.list_pages")}>
        {items.map((c) => <ConnectionRow key={c.page_id} conn={c} kind={kind} meta={meta} />)}
      </ul>
    );
  }

  return (
    <div className="panel p-5 flex flex-col">
      <div className="flex items-center gap-3 mb-3">
        <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 flex items-center justify-center flex-shrink-0">
          <Icon aria-hidden="true" className="w-[18px] h-[18px] text-ink-2" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-ink text-[14px] leading-tight">{item.name}</p>
          <div className="mt-1"><ConnectionStatusPill meta={meta} items={items} /></div>
        </div>
      </div>
      <p className="text-[13px] text-ink-3 leading-relaxed mb-3">{item.description}</p>
      <div className="flex-1 mb-4">{body}</div>
      {!meta.loading && !meta.error && meta.appConfigured && (meta.canManage ? (
        <Button type="button" size="sm" variant={hasPages ? "outline" : "default"} className="w-full" disabled={meta.connecting} onClick={meta.connect}>
          {meta.connecting ? <Loader2 aria-hidden="true" className="animate-spin" /> : hasPages ? <RefreshCw aria-hidden="true" /> : <Icon aria-hidden="true" />}
          {hasPages ? t("metaConnect.card.reconnect") : t("metaConnect.card.connect")}
        </Button>
      ) : (
        <LockedButton
          size="sm"
          variant={hasPages ? "outline" : "default"}
          className="w-full"
          icon={hasPages ? RefreshCw : Icon}
          label={t("metaConnect.card.connect")}
          requestKey="settings:integrations"
          accountId={accountId || null}
          help={t("leadAds.card.admins_only")}
        >
          {hasPages ? t("metaConnect.card.reconnect") : t("metaConnect.card.connect")}
        </LockedButton>
      ))}
      {!meta.loading && hasPages && !meta.canManage && (
        <p className="mt-2 text-[12px] text-ink-4">{t("metaConnect.card.admins_only")}</p>
      )}
    </div>
  );
}
