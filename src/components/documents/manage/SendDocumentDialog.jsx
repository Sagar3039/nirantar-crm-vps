/**
 * Send dialog: a recipient per role (a contact, or a team member e.g. for the Company role), how each is reached
 * (email / SMS / both), signing order (everyone at once, or one after another in a drag-and-drop order), an optional
 * message, expiry, automatic reminders and payment after signing. The choices are written to the draft, then
 * documentSend({ accountId, documentId, origin }) sends it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { GripVertical, ArrowUp, ArrowDown, Trash2, Plus, X, AlertTriangle, Users, User, CreditCard, BellRing, CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { listAssignees } from "@/lib/crmApi";
import { FormDialog, Field, NativeSelect, Segmented } from "@/components/app/kit";
import ContactPicker from "@/components/pipeline/modal/ContactPicker";
import { fieldsForRole } from "../documentModel";
import {
  initialSendForm, sendPatch, sendFormIssues, pricingSummary, moveItem, blankRow, contactLabel, formatMoney, dayKey,
} from "./manageModel";
import { updateDocument, sendDocument, errorMessage, useContactsById, rememberContactName } from "./documentsData";
import { RoleDot, roleLabel } from "./ui";
import { useTranslation, Trans } from "@/i18n/react";

const CHANNELS = ["email", "sms", "both"]; // labels: documents:manage.send.channel.<value>

function useTeam(accountId, enabled) {
  const [team, setTeam] = useState({ list: [], loading: false, loaded: false });
  useEffect(() => {
    if (!enabled || team.loaded || team.loading || !accountId) return;
    setTeam((t) => ({ ...t, loading: true }));
    listAssignees(accountId)
      .then((list) => setTeam({ list: list || [], loading: false, loaded: true }))
      .catch(() => setTeam({ list: [], loading: false, loaded: true }));
  }, [accountId, enabled, team.loaded, team.loading]);
  return team;
}

export default function SendDocumentDialog({ open, onOpenChange, accountId, doc, info, onSent }) {
  const { t } = useTranslation("documents");
  const currency = info?.currency || "USD";
  const contacts = useContactsById(accountId, open && doc?.contact_id ? [doc.contact_id] : []);
  const contact = doc?.contact_id ? contacts[doc.contact_id] || null : null;
  const team = useTeam(accountId, open);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(null); // "save" | "send"
  const [showIssues, setShowIssues] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [armed, setArmed] = useState(null);
  const [drag, setDrag] = useState({ from: -1, over: -1 });
  const issuesRef = useRef(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setRow = (i, patch) => setForm((f) => ({ ...f, recipients: f.recipients.map((r, k) => (k === i ? { ...r, ...patch } : r)) }));

  const roles = useMemo(() => doc?.roles || [], [doc?.roles]);
  const roleById = useMemo(() => Object.fromEntries(roles.map((r) => [r.id, r])), [roles]);
  const pay = useMemo(() => pricingSummary(doc?.blocks, doc?.payment?.currency || currency), [doc?.blocks, doc?.payment?.currency, currency]);

  useEffect(() => {
    if (!open || !doc) return;
    setForm(initialSendForm(doc, { contact, currency }));
    setShowIssues(false);
    setBusy(null);
    setAnnounce("");
  }, [open, doc?.id]);

  // The linked contact loads after the dialog opens: fill an empty Client row with it.
  useEffect(() => {
    if (!contact || !form) return;
    const i = form.recipients.findIndex((r) => r.role_id === "client" && r.source === "contact" && !r.contact_id && !r.name && !r.email);
    if (i < 0) return;
    setRow(i, { contact_id: contact.id, name: contactLabel(contact), email: contact.email || "", phone: contact.phone || "" });
  }, [contact, form]);

  const issues = useMemo(() => (form && doc ? sendFormIssues(doc, form, { currency }) : []), [form, doc, currency]);

  if (!doc) return null;
  const sequential = form?.signing_order === "sequential";
  const unusedRoles = roles.filter((r) => !form?.recipients.some((x) => x.role_id === r.id));

  const move = (from, to) => {
    if (!form || to < 0 || to >= form.recipients.length) return;
    const moved = form.recipients[from];
    set({ recipients: moveItem(form.recipients, from, to) });
    setAnnounce(t("manage.send.moved", { name: moved.name || roleLabel(roleById[moved.role_id], t("manage.send.recipient")), position: to + 1, total: form.recipients.length }));
  };

  const persist = async () => {
    const patch = sendPatch(doc, form, { currency });
    await updateDocument(doc.id, patch, doc.sub_account_id);
    return patch;
  };

  const saveForLater = async () => {
    setBusy("save");
    try {
      await persist();
      toast.success(t("manage.send.saved"));
      onOpenChange?.(false);
    } catch (err) {
      toast.error(errorMessage(err, t("manage.send.saveFailed")));
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (issues.length) {
      setShowIssues(true);
      requestAnimationFrame(() => issuesRef.current?.focus());
      return;
    }
    setBusy("send");
    try {
      const patch = await persist();
      const res = await sendDocument({ accountId, documentId: doc.id });
      const failed = Array.isArray(res?.failed) ? res.failed : [];
      if (failed.length) {
        // The links exist, but the email / text to these people didn't go out: say so (and why) instead of "sent".
        const who = failed.map((f) => f.name || t("manage.send.aRecipient")).join(", ");
        toast.warning(t("manage.send.notDelivered", { who, error: failed[0].error || "" }).replace(/\s+/g, " ").trim(), { duration: 12000 });
      } else {
        const n = Number.isFinite(Number(res?.sent)) ? Number(res.sent) : patch.recipients.filter((r) => fieldsForRole(doc.blocks, r.role_id).length).length || patch.recipients.length;
        toast.success(patch.signing_order === "sequential" ? t("manage.send.sentSequential") : t("manage.send.sentN", { count: n }));
      }
      onSent?.(res);
      onOpenChange?.(false);
    } catch (err) {
      console.error("Send failed:", err);
      toast.error(errorMessage(err, t("manage.send.sendFailed")));
    } finally {
      setBusy(null);
    }
  };

  const tomorrow = dayKey(Date.now() + 86400000);

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!busy) onOpenChange?.(v); }}
      size="xl"
      title={t("manage.send.title", { name: doc.name || t("manage.untitled") })}
      description={t("manage.send.body")}
      onSubmit={send}
      submitting={busy === "send"}
      submitDisabled={Boolean(busy)}
      submitText={t("manage.send.submit")}
      footerStart={<Button type="button" variant="ghost" onClick={saveForLater} disabled={Boolean(busy) || !form}>{busy === "save" ? t("manage.save.saving") : t("manage.send.later")}</Button>}
    >
      {!form ? null : (
        <div className="space-y-6">
          <p className="sr-only" aria-live="polite">{announce}</p>

          {/* recipients */}
          <section aria-labelledby="send-recipients" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 id="send-recipients" className="text-[13.5px] font-semibold text-ink">{t("manage.list.col.recipients")}</h3>
                <p className="text-[12.5px] text-ink-3">{t("manage.send.perRole")}</p>
              </div>
              <Segmented
                aria-label={t("manage.send.order")}
                value={form.signing_order}
                onChange={(v) => set({ signing_order: v })}
                items={[{ key: "parallel", label: t("manage.send.parallel") }, { key: "sequential", label: t("manage.send.sequential") }]}
              />
            </div>
            {sequential && <p className="text-[12.5px] text-ink-3">{t("manage.send.dragHint")}</p>}

            <ol className="space-y-2.5">
              {form.recipients.map((r, i) => {
                const role = roleById[r.role_id];
                const signs = fieldsForRole(doc.blocks, r.role_id).length > 0;
                return (
                  <li
                    key={r.id}
                    draggable={sequential && armed === r.id}
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", r.id); setDrag({ from: i, over: i }); }}
                    onDragOver={(e) => { if (drag.from < 0) return; e.preventDefault(); if (drag.over !== i) setDrag((d) => ({ ...d, over: i })); }}
                    onDrop={(e) => { e.preventDefault(); if (drag.from >= 0) move(drag.from, i); setDrag({ from: -1, over: -1 }); setArmed(null); }}
                    onDragEnd={() => { setDrag({ from: -1, over: -1 }); setArmed(null); }}
                    className={cn(
                      "rounded-xl border bg-surface-1 p-3 transition-colors",
                      drag.from >= 0 && drag.over === i && drag.from !== i ? "border-primary" : "border-line",
                      drag.from === i && "opacity-60"
                    )}
                  >
                    <div className="mb-3 flex items-center gap-2">
                      {sequential && (
                        <button
                          type="button"
                          aria-label={t("manage.send.drag", { name: r.name || roleLabel(role, t("manage.actions.recipient")) })}
                          onMouseDown={() => setArmed(r.id)}
                          onMouseUp={() => setArmed(null)}
                          onTouchStart={() => setArmed(r.id)}
                          className="grid h-7 w-6 cursor-grab place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink-2 active:cursor-grabbing"
                        >
                          <GripVertical aria-hidden="true" className="h-4 w-4" />
                        </button>
                      )}
                      {sequential && (
                        <span className="grid h-5 w-5 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold tabular-nums text-ink-2">
                          <span aria-hidden="true">{i + 1}</span><span className="sr-only">{t("manage.send.position", { n: i + 1 })}</span>
                        </span>
                      )}
                      <RoleDot color={role?.color} />
                      <span className="text-[13px] font-medium text-ink">{roleLabel(role, r.role_id)}</span>
                      <span className="text-[12px] text-ink-3">{signs ? t("manage.send.signs") : t("manage.send.copy")}</span>
                      <div className="ml-auto flex items-center gap-0.5">
                        {sequential && (
                          <>
                            <IconBtn label={t("manage.send.up", { name: r.name || roleLabel(role, t("manage.actions.recipient")) })} disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp aria-hidden="true" className="h-3.5 w-3.5" /></IconBtn>
                            <IconBtn label={t("manage.send.down", { name: r.name || roleLabel(role, t("manage.actions.recipient")) })} disabled={i === form.recipients.length - 1} onClick={() => move(i, i + 1)}><ArrowDown aria-hidden="true" className="h-3.5 w-3.5" /></IconBtn>
                          </>
                        )}
                        {!signs && (
                          <IconBtn label={t("manage.send.remove", { name: r.name || roleLabel(role, t("manage.actions.recipient")) })} onClick={() => set({ recipients: form.recipients.filter((_, k) => k !== i) })}><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></IconBtn>
                        )}
                      </div>
                    </div>
                    <RecipientFields
                      row={r}
                      index={i}
                      accountId={accountId}
                      team={team}
                      onChange={(patch) => setRow(i, patch)}
                    />
                  </li>
                );
              })}
            </ol>
            {unusedRoles.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {unusedRoles.map((role) => (
                  <Button key={role.id} type="button" variant="outline" size="sm" onClick={() => set({ recipients: [...form.recipients, blankRow(role.id)] })}>
                    <Plus aria-hidden="true" /> {t("manage.send.add", { role: roleLabel(role, role.id) })}
                  </Button>
                ))}
              </div>
            )}
          </section>

          {/* message */}
          <Field label={t("manage.send.message")} hint={t("manage.send.messageHint")}>
            <Textarea rows={3} maxLength={2000} value={form.message} onChange={(e) => set({ message: e.target.value })} placeholder={t("manage.send.messagePlaceholder", { name: doc.name || t("manage.send.theDocument") })} />
          </Field>

          <div className="grid gap-4 md:grid-cols-2">
            {/* expiry */}
            <div className="space-y-2 rounded-xl border border-line p-3">
              <div className="flex items-center gap-2 text-[13px] font-medium text-ink"><CalendarClock aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("manage.send.expiry")}</div>
              <Field label={t("manage.send.expiresOn")} hint={form.expires_on ? t("manage.send.expiresHint") : t("manage.send.noExpiry")}>
                <div className="flex items-center gap-2">
                  <Input type="date" min={tomorrow} value={form.expires_on} onChange={(e) => set({ expires_on: e.target.value })} className="max-w-[200px]" />
                  {form.expires_on && <Button type="button" variant="ghost" size="sm" onClick={() => set({ expires_on: "" })}><X aria-hidden="true" /> {t("common:actions.clear")}</Button>}
                </div>
              </Field>
            </div>

            {/* reminders */}
            <div className="space-y-2 rounded-xl border border-line p-3">
              <label className="flex items-center justify-between gap-3 text-[13px] font-medium text-ink">
                <span className="flex items-center gap-2"><BellRing aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("manage.send.autoReminders")}</span>
                <Switch checked={form.reminders.enabled} onCheckedChange={(v) => set({ reminders: { ...form.reminders, enabled: v } })} aria-label={t("manage.send.autoRemindersAria")} />
              </label>
              {form.reminders.enabled ? (
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
                  <span>{t("manage.send.every")}</span>
                  <Input type="number" inputMode="numeric" min={1} max={30} aria-label={t("manage.send.daysBetween")} className="h-8 w-16" value={form.reminders.every_days} onChange={(e) => set({ reminders: { ...form.reminders, every_days: e.target.value === "" ? "" : Number(e.target.value) } })} />
                  <span>{t("manage.send.daysUpTo")}</span>
                  <Input type="number" inputMode="numeric" min={1} max={10} aria-label={t("manage.send.maxReminders")} className="h-8 w-16" value={form.reminders.max} onChange={(e) => set({ reminders: { ...form.reminders, max: e.target.value === "" ? "" : Number(e.target.value) } })} />
                  <span>{t("manage.send.times")}</span>
                </div>
              ) : (
                <p className="text-[12.5px] text-ink-3">{t("manage.send.remindersOff")}</p>
              )}
            </div>
          </div>

          {/* payment */}
          <div className="space-y-2 rounded-xl border border-line p-3">
            <label className="flex items-center justify-between gap-3 text-[13px] font-medium text-ink">
              <span className="flex items-center gap-2"><CreditCard aria-hidden="true" className="h-4 w-4 text-ink-3" /> {t("manage.send.collect")}</span>
              <Switch
                checked={form.payment_enabled}
                disabled={!pay.hasPricing || pay.total <= 0}
                onCheckedChange={(v) => set({ payment_enabled: v })}
                aria-label={t("manage.send.collect")}
              />
            </label>
            {!pay.hasPricing ? (
              <p className="text-[12.5px] text-ink-3">{t("manage.send.noPricing")}</p>
            ) : pay.total <= 0 ? (
              <p className="text-[12.5px] text-ink-3">{t("manage.send.zeroTotal")}</p>
            ) : (
              <p className="text-[12.5px] text-ink-3">
                {form.payment_enabled
                  ? <Trans t={t} i18nKey="manage.send.payOn" values={{ amount: formatMoney(pay.total, pay.currency) }} components={{ b: <span className="font-medium text-ink" /> }} />
                  : <Trans t={t} i18nKey="manage.send.payOff" values={{ amount: formatMoney(pay.total, pay.currency) }} components={{ b: <span className="font-medium text-ink-2" /> }} />}
              </p>
            )}
          </div>

          {showIssues && issues.length > 0 && (
            <div ref={issuesRef} tabIndex={-1} role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[12.5px] text-amber-200 focus:outline-none">
              <p className="mb-1 flex items-center gap-1.5 font-medium"><AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" /> {t("manage.send.fixFirst", { count: issues.length })}</p>
              <ul className="list-disc space-y-0.5 pl-5">{issues.map((m) => <li key={m}>{m}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </FormDialog>
  );
}

function IconBtn({ label, children, ...props }) {
  return (
    <button type="button" aria-label={label} title={label} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent" {...props}>
      {children}
    </button>
  );
}

/** Who the recipient is (contact search or team member) and how to reach them. */
function RecipientFields({ row, index, accountId, team, onChange }) {
  const { t } = useTranslation("documents");
  const [term, setTerm] = useState("");
  const [searching, setSearching] = useState(!row.contact_id && !row.name && row.source === "contact");
  const base = `rcp-${index}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          aria-label={t("manage.send.recipientType")}
          value={row.source}
          onChange={(v) => { if (v !== row.source) { onChange({ source: v, contact_id: null, user_id: null, name: "", email: "", phone: "" }); setSearching(v === "contact"); } }}
          items={[{ key: "contact", label: t("manage.new.contact") }, { key: "team", label: t("manage.send.teamMember") }]}
        />
        {row.source === "contact" && !searching && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setSearching(true)}><User aria-hidden="true" /> {row.contact_id ? t("manage.new.changeContact") : t("manage.send.findContact")}</Button>
        )}
      </div>

      {row.source === "contact" && searching && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor={`${base}-search`} className="sr-only">{t("manage.send.searchContacts")}</label>
            <ContactPicker
              id={`${base}-search`}
              accountId={accountId}
              term={term}
              onTermChange={setTerm}
              onPick={(c) => {
                rememberContactName(accountId, c);
                onChange({ contact_id: c.id, name: contactLabel(c), email: c.email || "", phone: c.phone || "" });
                setTerm("");
                setSearching(false);
              }}
            />
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setSearching(false)}>{t("manage.send.typeDetails")}</Button>
        </div>
      )}

      {row.source === "team" && (
        <Field label={t("manage.send.teamMember")} hint={team.loading ? t("manage.send.teamLoading") : team.list.length ? undefined : t("manage.send.noTeam")}>
          <NativeSelect
            value={row.user_id || ""}
            disabled={team.loading || !team.list.length}
            onChange={(e) => {
              const m = team.list.find((x) => x.id === e.target.value);
              onChange(m ? { user_id: m.id, name: m.name || "", email: m.email || "" } : { user_id: null });
            }}
          >
            <option value="">{t("manage.send.pickMember")}</option>
            {team.list.map((m) => <option key={m.id} value={m.id}>{m.name}{m.email ? ` (${m.email})` : ""}</option>)}
          </NativeSelect>
        </Field>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t("manage.list.col.name")} required>
          <Input autoComplete="off" value={row.name} onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field label={t("manage.send.email")} required={row.channel !== "sms"}>
          <Input type="email" inputMode="email" autoComplete="off" spellCheck={false} value={row.email} onChange={(e) => onChange({ email: e.target.value })} />
        </Field>
        <Field label={t("manage.send.phone")} required={row.channel !== "email"}>
          <Input type="tel" inputMode="tel" autoComplete="off" value={row.phone} onChange={(e) => onChange({ phone: e.target.value })} />
        </Field>
        <Field label={t("manage.send.sendBy")}>
          <NativeSelect value={row.channel} onChange={(e) => onChange({ channel: e.target.value })}>
            {CHANNELS.map((c) => <option key={c} value={c}>{t(`manage.send.channel.${c}`)}</option>)}
          </NativeSelect>
        </Field>
      </div>
      {row.source === "team" && !row.user_id && team.list.length > 0 ? (
        <p className="flex items-center gap-1.5 text-[12px] text-ink-3"><Users aria-hidden="true" className="h-3.5 w-3.5" /> {t("manage.send.teamHint")}</p>
      ) : null}
    </div>
  );
}
