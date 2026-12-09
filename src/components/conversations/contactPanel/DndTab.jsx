/**
 * The DND tab of the contact panel (GHL): "DND all channels", then one switch per channel, then "Inbound Calls and
 * SMS". Each switch saves at once and writes only the channels that changed (dnd_settings.<channel>), so an opt-out the
 * server recorded on another channel (a STOP reply, an unsubscribe) is never reverted from here.
 */
import { useState } from "react";
import { BellOff, Facebook, Instagram, Mail, MessageSquare, MessagesSquare, Phone, PhoneIncoming } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/i18n/react";
import { DND_CHANNELS, DND_INBOUND, dndPatch, dndState, toggleDnd } from "./panelModel";

const ICONS = { email: Mail, sms: MessageSquare, calls: Phone, whatsapp: MessageSquare, facebook: Facebook, instagram: Instagram, live_chat: MessagesSquare, inbound: PhoneIncoming };

function Row({ id, icon: Icon, label, hint, checked, disabled, onChange, strong }) {
  return (
    <div className="flex items-center gap-2.5 py-2" data-dnd={id}>
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
      <label htmlFor={`dnd-${id}`} className={strong ? "min-w-0 flex-1 text-[13px] font-semibold text-ink" : "min-w-0 flex-1 text-[13px] text-ink-2"}>
        {label}
        {hint && <span className="block text-[11.5px] font-normal text-ink-4">{hint}</span>}
      </label>
      <Switch id={`dnd-${id}`} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

export default function DndTab({ record }) {
  const { t } = useTranslation("conversations");
  const { contact, saveFields } = record;
  const state = dndState(contact);
  const [busy, setBusy] = useState(false);

  const flip = async (key, on) => {
    const next = toggleDnd(state, key, on);
    const patch = dndPatch(state, next);
    if (!Object.keys(patch).length) return;
    setBusy(true);
    const r = await saveFields(patch);
    setBusy(false);
    if (!r.ok) toast.error(t("panel.toasts.dnd_failed"));
  };

  return (
    <div className="space-y-3" data-testid="panel-dnd">
      <div className="rounded-xl border border-line bg-surface-1 px-3">
        <Row id="all" icon={BellOff} strong label={t("panel.dnd.all")} hint={t("panel.dnd.all_hint")} checked={state.all} disabled={busy} onChange={(v) => flip("all", v)} />
      </div>
      <div className="divide-y divide-line rounded-xl border border-line bg-surface-1 px-3">
        {DND_CHANNELS.map((ch) => (
          <Row key={ch} id={ch} icon={ICONS[ch]} label={t(`panel.dnd.${ch}`)} checked={state.all || state[ch]} disabled={busy} onChange={(v) => flip(ch, v)} />
        ))}
      </div>
      <div className="rounded-xl border border-line bg-surface-1 px-3">
        <Row id={DND_INBOUND} icon={ICONS.inbound} label={t("panel.dnd.inbound")} hint={t("panel.dnd.inbound_hint")} checked={state[DND_INBOUND]} disabled={busy} onChange={(v) => flip(DND_INBOUND, v)} />
      </div>
    </div>
  );
}
