import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, Facebook, Instagram, Loader2, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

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
      setState((s) => ({ ...s, loading: false, error: err?.message || "Couldn't load the Facebook connection." }));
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
      if (!res?.url) throw new Error("Couldn't start the Facebook connection. Please try again.");
      window.location.assign(res.url);
    } catch (err) {
      toast.error(err?.message || "Couldn't start the Facebook connection. Please try again.");
      setConnecting(false);
    }
  }, [accountId]);

  const disconnect = useCallback(async (conn) => {
    const ok = await confirmAction({
      title: `Disconnect ${conn.page_name || "this Page"}?`,
      description: `New Messenger messages${conn.ig_username ? ` and Instagram DMs to @${conn.ig_username}` : ""} will stop arriving in Conversations, and replies can't be sent. Existing conversations stay. You can connect it again later.`,
      confirmText: "Disconnect",
      tone: "danger",
    });
    if (!ok) return;
    setBusyPage(conn.page_id);
    try {
      await callMeta("metaDisconnect", { accountId, pageId: conn.page_id });
      toast.success(`Disconnected ${conn.page_name || "the Page"}.`);
      await reload();
    } catch (err) {
      toast.error(err?.message || "Couldn't disconnect the Page. Please try again.");
    } finally {
      setBusyPage(null);
    }
  }, [accountId, reload]);

  return { ...state, reload, connect, connecting, disconnect, busyPage, pickerNonce, closePicker: () => setPickerNonce(null) };
}

function ConnectionStatusPill({ meta, items }) {
  if (meta.loading) return <StatusPill tone="neutral" dot={false}>Checking…</StatusPill>;
  if (!meta.appConfigured) return <StatusPill tone="neutral" dot={false}>Not available</StatusPill>;
  if (!items.length) return <StatusPill tone="neutral">Not connected</StatusPill>;
  if (items.some((c) => c.status !== "connected")) return <StatusPill tone="amber">Needs attention</StatusPill>;
  return <StatusPill tone="green">Connected</StatusPill>;
}

function ConnectionRow({ conn, kind, meta }) {
  const problem = conn.status === "needs_reconnect" ? "Facebook access expired. Click Reconnect." : conn.status === "error" ? conn.last_error || "Something went wrong with this Page. Click Reconnect." : null;
  const primary = kind === "instagram" ? `@${conn.ig_username || "instagram"}` : conn.page_name || "Facebook Page";
  const secondary = kind === "instagram" ? `via ${conn.page_name || "Facebook Page"}` : conn.ig_username ? `Instagram @${conn.ig_username}` : "No Instagram account linked";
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
          aria-label={`Disconnect ${conn.page_name || "Page"}`}
        >
          {meta.busyPage === conn.page_id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Unplug aria-hidden="true" />}
          Disconnect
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
  const { accountId } = useParams();
  const Icon = kind === "instagram" ? Instagram : Facebook;
  const items = kind === "instagram" ? meta.connections.filter((c) => c.ig_account_id) : meta.connections;
  const hasPages = meta.connections.length > 0;

  let body;
  if (meta.loading) {
    body = <p className="text-[12.5px] text-ink-3">Checking the connection…</p>;
  } else if (meta.error) {
    body = <p role="alert" className="text-[12.5px] text-red-300">{meta.error}</p>;
  } else if (!meta.appConfigured) {
    body = <p className="text-[12.5px] text-ink-3">Facebook and Instagram aren't available yet. The platform admin needs to finish setting up the Meta app first.</p>;
  } else if (!hasPages) {
    body = meta.canManage ? null : <p className="text-[12.5px] text-ink-3">Not connected. Ask a sub-account admin to connect your Facebook Page.</p>;
  } else if (!items.length) {
    body = (
      <p className="text-[12.5px] text-ink-3">
        None of the connected Facebook Pages has an Instagram professional account linked. Link one to your Page in Meta Business Suite, then click Reconnect.
      </p>
    );
  } else {
    body = (
      <ul className="-my-2 divide-y divide-line" aria-label={kind === "instagram" ? "Connected Instagram accounts" : "Connected Facebook Pages"}>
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
          {hasPages ? "Reconnect or add Pages" : "Connect Facebook & Instagram"}
        </Button>
      ) : (
        <LockedButton
          size="sm"
          variant={hasPages ? "outline" : "default"}
          className="w-full"
          icon={hasPages ? RefreshCw : Icon}
          label="Connect Facebook & Instagram"
          requestKey="settings:integrations"
          accountId={accountId || null}
          help="Only account admins can change this."
        >
          {hasPages ? "Reconnect or add Pages" : "Connect Facebook & Instagram"}
        </LockedButton>
      ))}
      {!meta.loading && hasPages && !meta.canManage && (
        <p className="mt-2 text-[12px] text-ink-4">Only sub-account admins can change this connection.</p>
      )}
    </div>
  );
}
