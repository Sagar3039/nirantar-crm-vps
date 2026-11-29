/**
 * Scheduled messages for the open conversation (ScheduledMessage docs, written only by the scheduleMessage callable)
 * and the date/time dialog used by "Schedule Send" and "Edit".
 */
import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Pencil, X, AlertCircle, Paperclip } from "lucide-react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { usesPostgresConversations, watchScheduled } from "@/lib/conversationsApi";
import { FormDialog, Field, StatusPill, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { scheduleConversationMessage } from "@/lib/conversationMessaging";
import { cn } from "@/lib/utils";
import { DateTimePicker } from "@/components/ui/date-time-picker";

const CHANNEL_LABEL = { sms: "SMS", whatsapp: "WhatsApp", email: "Email" };

/** "2026-11-16T09:30" in the person's local time, for <input type="datetime-local">. */
export function toLocalInputValue(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultSendTime() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
  return d;
}

const formatWhen = (iso) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Date/time (and optional text) dialog. onSubmit({ sendAtIso, body, subject }) resolves true to close. */
export function ScheduleDialog({ open, onOpenChange, title = "Schedule Message", description, initial, editText = false, isEmail = false, submitText = "Schedule Send", onSubmit }) {
  const [when, setWhen] = useState("");
  const [body, setBody] = useState("");
  const [subject, setSubject] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setWhen(toLocalInputValue(initial?.send_at || defaultSendTime()));
    setBody(initial?.body || "");
    setSubject(initial?.subject || "");
    setError("");
  }, [open, initial]);

  const submit = async () => {
    const d = new Date(when);
    if (!when || isNaN(d.getTime())) return setError("Pick a date and time.");
    if (d.getTime() < Date.now() + 60 * 1000) return setError("Pick a time at least 1 minute from now.");
    if (editText && !body.trim()) return setError("The message cannot be empty.");
    if (editText && isEmail && !subject.trim()) return setError("Add a subject.");
    setSaving(true);
    try {
      const ok = await onSubmit({ sendAtIso: d.toISOString(), body: body.trim(), subject: subject.trim() });
      if (ok !== false) onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const quick = [
    { label: "In 1 Hour", at: () => new Date(Date.now() + 3600 * 1000) },
    { label: "Tomorrow 9 AM", at: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; } },
    { label: "Monday 9 AM", at: () => { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(9, 0, 0, 0); return d; } },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description || "Sent automatically at this time (your local time zone), even if nobody is signed in."}
      onSubmit={submit}
      submitText={saving ? "Saving…" : submitText}
      submitting={saving}
      size="sm"
    >
      <div className="space-y-4">
        <Field label="Send At" required error={error}>
          <DateTimePicker aria-label="Send At" value={when} min={toLocalInputValue(new Date(Date.now() + 60 * 1000))} minuteStep={1} onChange={(v) => { setWhen(v); setError(""); }} />
        </Field>
        <div className="flex flex-wrap gap-1.5">
          {quick.map((q) => (
            <button key={q.label} type="button" onClick={() => { setWhen(toLocalInputValue(q.at())); setError(""); }}
              className="h-7 rounded-lg border border-line-2 px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">
              {q.label}
            </button>
          ))}
        </div>
        {editText && isEmail && (
          <Field label="Subject" required>
            <input className={fieldClass} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          </Field>
        )}
        {editText && (
          <Field label="Message" required>
            <textarea className={cn(fieldClass, "h-auto min-h-[96px] py-2")} rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
          </Field>
        )}
      </div>
    </FormDialog>
  );
}

/** Live list of this contact's scheduled (and failed) messages, shown under the thread with Edit / Cancel. */
export default function ScheduledMessages({ accountId, contactId }) {
  const [items, setItems] = useState([]);
  const [editing, setEditing] = useState(null);

  useEffect(() => {
    setItems([]);
    if (!accountId || !contactId) return undefined;
    if (usesPostgresConversations(accountId)) return watchScheduled(accountId, contactId, setItems); // VPS API
    const q = query(collection(db, "ScheduledMessage"), where("sub_account_id", "==", accountId), where("contact_id", "==", contactId));
    return onSnapshot(
      q,
      (snap) => setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => console.warn("ScheduledMessage listener error:", err?.message || err)
    );
  }, [accountId, contactId]);

  const visible = useMemo(
    () => items.filter((m) => ["scheduled", "sending", "failed"].includes(m.status)).sort((a, b) => String(a.send_at).localeCompare(String(b.send_at))),
    [items]
  );

  const cancel = async (m) => {
    const ok = await confirmAction({
      title: "Cancel this scheduled message?",
      description: `The ${CHANNEL_LABEL[m.channel] || "message"} set for ${formatWhen(m.send_at)} will not be sent. This cannot be undone.`,
      confirmText: "Cancel Message",
      cancelText: "Keep It",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await scheduleConversationMessage({ accountId, op: "cancel", id: m.id });
      toast.success("Scheduled message canceled");
    } catch (err) {
      toast.error(err.message || "Could not cancel the message");
    }
  };

  const saveEdit = async ({ sendAtIso, body, subject }) => {
    try {
      await scheduleConversationMessage({ accountId, op: "update", id: editing.id, send_at: sendAtIso, body, ...(editing.channel === "email" ? { subject } : {}) });
      toast.success("Scheduled message updated");
      return true;
    } catch (err) {
      toast.error(err.message || "Could not update the message");
      return false;
    }
  };

  if (!visible.length) return null;

  return (
    <div className="space-y-2" data-scheduled-messages>
      {visible.map((m) => (
        <div key={m.id} className="ml-auto flex max-w-[85%] flex-col items-end gap-1 sm:max-w-[68%]">
          <div className="flex items-center gap-2 text-[12px] text-ink-3">
            {m.status === "failed" ? (
              <StatusPill tone="red"><AlertCircle aria-hidden="true" className="h-3 w-3" /> Not Sent</StatusPill>
            ) : (
              <StatusPill tone="amber" dot={false}><CalendarClock aria-hidden="true" className="h-3 w-3" /> {m.status === "sending" ? "Sending…" : `Scheduled · ${formatWhen(m.send_at)}`}</StatusPill>
            )}
            <span>{CHANNEL_LABEL[m.channel] || m.channel}</span>
            {m.status === "scheduled" && (
              <button type="button" aria-label="Edit scheduled message" onClick={() => setEditing(m)} className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink">
                <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
            {["scheduled", "failed"].includes(m.status) && (
              <button type="button" aria-label={m.status === "failed" ? "Dismiss failed message" : "Cancel scheduled message"} onClick={() => cancel(m)} className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-red-500/10 hover:text-red-300">
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="w-full rounded-xl rounded-tr-md border border-dashed border-line-2 bg-surface-1 px-3.5 py-2 text-[13.5px] leading-relaxed text-ink-2">
            {m.channel === "email" && m.subject && <p className="mb-1 border-b border-line pb-1 text-[12.5px] font-medium text-ink">{m.subject}</p>}
            <p className="whitespace-pre-wrap break-words">{m.body}</p>
            {m.attachments?.length > 0 && (
              <p className="mt-1.5 flex items-center gap-1 text-[12px] text-ink-3"><Paperclip aria-hidden="true" className="h-3 w-3" /> {m.attachments.length} attachment{m.attachments.length === 1 ? "" : "s"}</p>
            )}
            {m.status === "failed" && m.error && <p role="alert" className="mt-1.5 text-[12px] text-red-300">{m.error}</p>}
          </div>
        </div>
      ))}
      <ScheduleDialog
        open={Boolean(editing)}
        onOpenChange={(o) => { if (!o) setEditing(null); }}
        title="Edit Scheduled Message"
        initial={editing}
        editText
        isEmail={editing?.channel === "email"}
        submitText="Save Changes"
        onSubmit={saveEdit}
      />
    </div>
  );
}
