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
import { confirmAction } from "@/components/app/confirm";
import { AccountAvatar } from "./NetworkIcon";
import { RULES } from "./socialModel";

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
      toast.error(err?.message || "Couldn't start the connection.");
      setBusyNetwork(null);
    }
  }, [api]);

  const disconnect = useCallback(async (account) => {
    const label = RULES[account.network]?.label || account.network;
    const ok = await confirmAction({
      title: `Disconnect ${account.name}?`,
      description: `Scheduled posts for this ${label} account will fail until it is connected again. Posts already published stay on ${label}.`,
      confirmText: "Disconnect Account",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.call("disconnect", { socialAccountId: account.id });
      toast.success(`${account.name} was disconnected.`);
      onChanged?.();
    } catch (err) {
      toast.error(err?.message || "Couldn't disconnect the account.");
    }
  }, [api, onChanged]);

  return { busyNetwork, connect, disconnect, pickerNonce, setPickerNonce, blueskyOpen, setBlueskyOpen };
}

export function TargetPickerDialog({ api, nonce, onClose, onConnected }) {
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
      toast.success(`Connected ${r.connected.length} ${r.connected.length === 1 ? "account" : "accounts"}.`);
      onConnected?.(r);
      onClose();
    } catch (err) {
      toast.error(err?.message || "Couldn't connect the accounts.");
    } finally {
      setSaving(false);
    }
  };

  const label = data?.label || "the network";
  const noun = RULES[data?.network]?.account_label || "account";
  return (
    <FormDialog
      open={Boolean(nonce)}
      onOpenChange={(o) => !o && onClose()}
      title={data ? `Choose ${label} accounts` : "Choose accounts"}
      description={data ? `Tick each ${noun} to publish to from here.` : undefined}
      onSubmit={submit}
      submitText="Connect Selected"
      submitting={saving}
      submitDisabled={!chosen.size || !data}
    >
      {error ? (
        <p className="text-[13px] text-red-300">{error}</p>
      ) : !data ? (
        <p className="py-6 text-center text-[13px] text-ink-3">Loading…</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Accounts offered">
          {data.targets.map((t) => (
            <li key={t.external_id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                <Checkbox checked={chosen.has(t.external_id)} onCheckedChange={() => toggle(t.external_id)} aria-label={`Connect ${t.name}`} />
                <AccountAvatar account={{ ...t, network: data.network }} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{t.name}</span>
                  {t.username && <span className="block truncate text-[12px] text-ink-3">{data.network === "gbp" ? t.username : `@${t.username}`}</span>}
                </span>
                {t.connected_here && <span className="text-[11.5px] text-ink-3">Already connected</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
    </FormDialog>
  );
}

export function BlueskyDialog({ api, open, onOpenChange, onConnected }) {
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      const r = await api.call("connect_bluesky", { handle: handle.trim(), appPassword: password.trim() });
      toast.success(`Connected ${r.connected[0]?.name || "Bluesky"}.`);
      setPassword("");
      onConnected?.(r);
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Couldn't connect Bluesky.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Connect Bluesky"
      description="Bluesky connects with an app password, so your main password is never shared."
      onSubmit={submit}
      submitText="Connect Bluesky"
      submitting={saving}
      submitDisabled={!handle.trim() || !password.trim()}
      size="sm"
    >
      <div className="space-y-4">
        <Field label="Handle" hint="For example yourbusiness.bsky.social" required>
          <Input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="yourbusiness.bsky.social" autoComplete="username" spellCheck={false} />
        </Field>
        <Field label="App password" hint="Bluesky → Settings → Privacy and security → App passwords → Add App Password. It looks like abcd-efgh-ijkl-mnop." required error={error || undefined}>
          <Input value={password} onChange={(e) => setPassword(e.target.value)} placeholder="xxxx-xxxx-xxxx-xxxx" type="password" autoComplete="new-password" spellCheck={false} />
        </Field>
        <p className="flex items-start gap-2 text-[12px] text-ink-3">
          <KeyRound aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          The app password is stored encrypted and used only to publish your posts. Revoke it in Bluesky any time to cut access.
        </p>
      </div>
    </FormDialog>
  );
}
