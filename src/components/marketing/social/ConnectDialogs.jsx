/**
 * Connecting accounts, shared by the planner (team members) and the public invite page (the client):
 *   useConnector(api)       start a network's sign-in (OAuth redirect, or the Bluesky dialog), pick pages after it,
 *                           disconnect. `api` = { call(op, data) } bound to socialPlanner or socialInvite.
 *   TargetPickerDialog      the Pages / profiles / boards / locations a sign-in offered; tick which to connect
 *   BlueskyDialog           handle + app password
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { KeyRound } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog, Field } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { AccountAvatar } from "./NetworkIcon";
import { RULES } from "./socialModel";
import { useTranslation } from "@/i18n/react";

/** Reads ?social_pending / ?social_error after a network's sign-in sends the browser back, then removes them. */
export function readReturnParams() {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const pending = url.searchParams.get("social_pending");
  const error = url.searchParams.get("social_error");
  const network = url.searchParams.get("network");
  if (!pending && !error) return null;
  for (const k of ["social_pending", "social_error", "network"]) url.searchParams.delete(k);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  return { pending, error, network };
}

export function useConnector(api, { onChanged } = {}) {
  const { t } = useTranslation("marketing");
  const [busyNetwork, setBusyNetwork] = useState(null);
  const [pickerNonce, setPickerNonce] = useState(null);
  const [blueskyOpen, setBlueskyOpen] = useState(false);

  useEffect(() => {
    const back = readReturnParams();
    if (!back) return;
    if (back.error) toast.error(back.error);
    if (back.pending) setPickerNonce(back.pending);
  }, []);

  const connect = useCallback(async (network) => {
    if (network === "bluesky") {
      setBlueskyOpen(true);
      return;
    }
    setBusyNetwork(network);
    try {
      const { url } = await api.call("connect_url", { network });
      window.location.assign(url);
    } catch (err) {
      toast.error(err?.message || t("social.connect.startFailed"));
      setBusyNetwork(null);
    }
  }, [api, t]);

  const disconnect = useCallback(async (account) => {
    const label = RULES[account.network]?.label || account.network;
    const ok = await confirmAction({
      title: t("social.connect.disconnectTitle", { name: account.name }),
      description: t("social.connect.disconnectBody", { network: label }),
      confirmText: t("social.connect.disconnect"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.call("disconnect", { socialAccountId: account.id });
      toast.success(t("social.connect.disconnected", { name: account.name }));
      onChanged?.();
    } catch (err) {
      toast.error(err?.message || t("social.connect.disconnectFailed"));
    }
  }, [api, onChanged, t]);

  return { busyNetwork, connect, disconnect, pickerNonce, setPickerNonce, blueskyOpen, setBlueskyOpen };
}

export function TargetPickerDialog({ api, nonce, onClose, onConnected }) {
  const { t } = useTranslation("marketing");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!nonce) return;
    let alive = true;
    setData(null);
    setError("");
    api.call("pending_targets", { nonce })
      .then((d) => {
        if (!alive) return;
        setData(d);
        setChosen(new Set((d.targets || []).map((t) => t.external_id)));
      })
      .catch((err) => alive && setError(err?.message || "Couldn't load the accounts."));
    return () => { alive = false; };
  }, [api, nonce]);

  const toggle = (id) => setChosen((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  const submit = async () => {
    setSaving(true);
    try {
      const r = await api.call("select_targets", { nonce, ids: [...chosen] });
      toast.success(t("social.connect.connectedN", { count: r.connected.length }));
      onConnected?.(r);
      onClose();
    } catch (err) {
      toast.error(err?.message || t("social.connect.connectFailed"));
    } finally {
      setSaving(false);
    }
  };

  const label = data?.label || t("social.connect.theNetwork");
  return (
    <FormDialog
      open={Boolean(nonce)}
      onOpenChange={(o) => !o && onClose()}
      title={data ? t("social.connect.chooseOf", { network: label }) : t("social.connect.choose")}
      description={data ? t("social.connect.tick") : undefined}
      onSubmit={submit}
      submitText={t("social.connect.connectSelected")}
      submitting={saving}
      submitDisabled={!chosen.size || !data}
    >
      {error ? (
        <p className="text-[13px] text-red-300">{error}</p>
      ) : !data ? (
        <SkeletonList rows={4} dense label={t("common:status.loading")} className="rounded-lg border border-line" />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line" aria-label={t("social.connect.offered")}>
          {data.targets.map((tg) => (
            <li key={tg.external_id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                <Checkbox checked={chosen.has(tg.external_id)} onCheckedChange={() => toggle(tg.external_id)} aria-label={t("social.landing.connectOne", { network: tg.name })} />
                <AccountAvatar account={{ ...tg, network: data.network }} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{tg.name}</span>
                  {tg.username && <span className="block truncate text-[12px] text-ink-3">{data.network === "gbp" ? tg.username : `@${tg.username}`}</span>}
                </span>
                {tg.connected_here && <span className="text-[11.5px] text-ink-3">{t("social.connect.already")}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
    </FormDialog>
  );
}

export function BlueskyDialog({ api, open, onOpenChange, onConnected }) {
  const { t } = useTranslation("marketing");
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      const r = await api.call("connect_bluesky", { handle: handle.trim(), appPassword: password.trim() });
      toast.success(t("social.connect.connectedOne", { name: r.connected[0]?.name || "Bluesky" }));
      setPassword("");
      onConnected?.(r);
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || t("social.connect.blueskyFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("social.connect.bluesky")}
      description={t("social.connect.blueskyBody")}
      onSubmit={submit}
      submitText={t("social.connect.bluesky")}
      submitting={saving}
      submitDisabled={!handle.trim() || !password.trim()}
      size="sm"
    >
      <div className="space-y-4">
        <Field label={t("social.connect.handle")} hint={t("social.connect.handleHint")} required>
          <Input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="yourbusiness.bsky.social" autoComplete="username" spellCheck={false} />
        </Field>
        <Field label={t("social.connect.appPassword")} hint={t("social.connect.appPasswordHint")} required error={error || undefined}>
          <Input value={password} onChange={(e) => setPassword(e.target.value)} placeholder="xxxx-xxxx-xxxx-xxxx" type="password" autoComplete="new-password" spellCheck={false} />
        </Field>
        <p className="flex items-start gap-2 text-[12px] text-ink-3">
          <KeyRound aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {t("social.connect.stored")}
        </p>
      </div>
    </FormDialog>
  );
}
