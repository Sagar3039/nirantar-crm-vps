/**
 * Conversations > Group Messages: one text thread with several contacts (group MMS over Twilio, United States / Canada).
 * Shown only where the sub-account turned it on. Data: src/lib/groupSmsApi.js; `groups` is useGroupSms() of the page.
 */
import { useCallback, useEffect, useState } from "react";
import { Plus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, FormDialog, NativeSelect, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import useContactSearch from "@/components/conversations/useContactSearch";
import * as Api from "@/lib/groupSmsApi";
import { SkeletonLines, SkeletonList } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { Avatar, ChatComposer, ChatLayout, ChatListItem, ChatMessage, MessageScroller, MessagesSkeleton, PickList, ThreadHeader } from "./ChatParts";
import useThread from "./useThread";

const inGroup = (g) => g.participants.filter((p) => !p.removed);
const nameOf = (g) => g.name || inGroup(g).map((p) => p.name).join(", ");
const contactLabel = (c, fallback) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || fallback;

export default function GroupMessagesView({ accountId, myUid, groups, openId = "", onOpen, phone = false, contacts = [], adding = false, onAdding }) {
  const { t } = useTranslation("conversations");
  const open = groups.threads.find((g) => g.id === openId) || null;
  const previewOf = (g) => {
    const m = g.last_message;
    return m ? t("teamChat.preview_from", { name: m.sender_name, text: m.body || t("teamChat.files", { count: m.files }) }) : "";
  };
  return (
    <>
      <ChatLayout
        phone={phone}
        open={Boolean(open)}
        list={(
          <>
            <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
              <h2 className="text-[13.5px] font-semibold text-ink">{t("groupSms.title")}</h2>
              {groups.enabled && <Button type="button" size="sm" variant="outline" onClick={() => onAdding(true)}><Plus aria-hidden="true" />{t("groupSms.new")}</Button>}
            </div>
            <nav aria-label={t("groupSms.title")} className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {!groups.loaded && !groups.threads.length && <SkeletonList rows={4} dense divided={false} trailing={false} avatar="square" />}
              {groups.threads.map((g) => (
                <ChatListItem
                  key={g.id}
                  icon={<span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-4 text-ink-3"><Users aria-hidden="true" className="h-4 w-4" /></span>}
                  name={nameOf(g)}
                  preview={previewOf(g)}
                  unread={g.unread}
                  active={g.id === open?.id}
                  onClick={() => onOpen(g.id)}
                />
              ))}
              {groups.loaded && !groups.threads.length && (
                <EmptyState compact icon={Users} title={groups.failed ? t("groupSms.load_failed") : t("groupSms.empty_title")} body={groups.failed ? null : t("groupSms.empty_body")}
                  action={groups.failed ? <Button type="button" size="sm" variant="outline" onClick={groups.reload}>{t("teamChat.retry")}</Button> : null} />
              )}
            </nav>
          </>
        )}
        thread={open
          ? <GroupThread key={open.id} accountId={accountId} myUid={myUid} group={open} enabled={groups.enabled} onChanged={groups.reload} onBack={phone ? () => onOpen("") : null} />
          : <div className="grid flex-1 place-items-center"><EmptyState icon={Users} title={t("groupSms.pick_title")} body={t("groupSms.pick_body")} /></div>}
      />
      {adding && <NewGroupDialog accountId={accountId} contacts={contacts} numbers={groups.numbers} onClose={() => onAdding(false)} onMade={async (g) => { onAdding(false); await groups.reload(); onOpen(g.id); }} />}
    </>
  );
}

function GroupThread({ accountId, myUid, group, enabled, onChanged, onBack }) {
  const { t } = useTranslation("conversations");
  const [people, setPeople] = useState(false);
  const title = nameOf(group);
  const { shown, loadingMore, load, older, put, readUpTo } = useThread({
    accountId, id: group.id, entity: "group_sms", lastRead: group.last_read_seq, list: Api.listGroupMessages, markRead: Api.markGroupRead, onRead: onChanged,
  });
  const nameById = Object.fromEntries(group.participants.map((p) => [p.id, p.name]));
  const closed = group.status !== "active";
  const send = async ({ body }) => {
    const m = await Api.sendGroupMessage(accountId, group.id, body);
    readUpTo.current = Math.max(readUpTo.current, m.seq);
    put(m);
  };
  const delivery = (m) => {
    const failed = m.deliveries.filter((d) => ["failed", "undelivered"].includes(d.status));
    if (failed.length) return <p className="mt-0.5 text-[11.5px] text-red-300">{t("groupSms.not_delivered", { names: failed.map((d) => nameById[d.participant_id] || "").join(", ") })}</p>;
    const done = m.deliveries.filter((d) => ["delivered", "read"].includes(d.status)).length;
    return done ? <p className="mt-0.5 text-[11.5px] text-ink-4">{t("groupSms.delivered", { done, total: m.deliveries.length })}</p> : null;
  };
  return (
    <>
      <ThreadHeader title={title} subtitle={t("groupSms.subtitle", { count: inGroup(group).length, number: group.from_number })} onBack={onBack}>
        {closed && <StatusPill tone="neutral">{t("groupSms.closed")}</StatusPill>}
        <Button type="button" variant="outline" size="sm" onClick={() => setPeople(true)}><Users aria-hidden="true" />{t("groupSms.people")}</Button>
      </ThreadHeader>
      <MessageScroller lastKey={shown.messages[shown.messages.length - 1]?.id} label={t("teamChat.messages_label", { name: title })} hasMore={shown.hasMore} loadingMore={loadingMore} onLoadMore={older}>
        {shown.failed && <EmptyState compact title={t("groupSms.load_failed")} action={<Button type="button" size="sm" variant="outline" onClick={load}>{t("teamChat.retry")}</Button>} />}
        {!shown.loaded && <MessagesSkeleton />}
        {shown.loaded && !shown.failed && !shown.messages.length && <p className="px-4 py-8 text-center text-[12.5px] text-ink-3">{t("teamChat.no_messages")}</p>}
        {shown.messages.map((m) => <ChatMessage key={m.id} message={m} own={m.sender_id === myUid} footer={m.direction === "outbound" ? delivery(m) : null} />)}
      </MessageScroller>
      {closed || !enabled
        ? <p className="border-t border-line bg-surface-1 px-4 py-3 text-[12.5px] text-ink-3">{closed ? t("groupSms.closed_hint") : t("groupSms.off_hint")}</p>
        : <ChatComposer label={t("teamChat.message_label")} placeholder={t("groupSms.placeholder", { count: inGroup(group).length })} maxLength={1600} onSend={send} />}
      {people && <PeopleDialog accountId={accountId} group={group} onChanged={onChanged} onClose={() => setPeople(false)} />}
    </>
  );
}

function PeopleDialog({ accountId, group, onChanged, onClose }) {
  const { t } = useTranslation("conversations");
  const [g, setG] = useState(group); // carries `blocked` once read
  const [name, setName] = useState(group.name);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => Api.getGroup(accountId, group.id).then(setG).catch((err) => console.warn("Group:", err?.message || err)), [accountId, group.id]);
  useEffect(() => { read(); }, [read]);
  const run = async (fn) => {
    setBusy(true);
    try {
      setG(await fn());
      await onChanged();
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.save"));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (p) => {
    if (await confirmAction({ title: t("groupSms.remove_title", { name: p.name }), description: t("groupSms.remove_body"), confirmText: t("groupSms.remove"), tone: "danger" })) run(() => Api.removeFromGroup(accountId, g.id, p.id));
  };
  const close = async () => {
    if (await confirmAction({ title: t("groupSms.close_title"), description: t("groupSms.close_body"), confirmText: t("groupSms.close"), tone: "danger" })) run(() => Api.closeGroup(accountId, g.id));
  };
  const members = inGroup(g);
  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="sm" title={t("groupSms.people_title")} hideFooter>
      <div className="space-y-5">
        <div className="flex items-end gap-2">
          <Field className="flex-1" label={t("groupSms.name")}><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
          <Button type="button" variant="outline" disabled={busy || name.trim() === g.name} onClick={() => run(() => Api.renameGroup(accountId, g.id, name.trim()))}>{t("teamChat.rename")}</Button>
        </div>
        <ul className="overflow-hidden rounded-lg border border-line" aria-label={t("groupSms.people_title")}>
          {members.map((p) => (
            <li key={p.id} className="flex min-h-12 items-center gap-2.5 px-3 py-1.5">
              <Avatar name={p.name} className="h-7 w-7" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-ink">{p.name}</span>
                <span className="block text-[12px] text-ink-3 tabular-nums">{p.phone}</span>
              </span>
              {p.blocked && <StatusPill tone="red">{p.blocked === "opted_out" ? t("groupSms.opted_out") : t("groupSms.dnd")}</StatusPill>}
              {g.status === "active" && members.length > 2 && (
                <button type="button" disabled={busy} aria-label={t("teamChat.remove_person", { name: p.name })} onClick={() => remove(p)} className="grid h-7 w-7 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink"><X aria-hidden="true" className="h-3.5 w-3.5" /></button>
              )}
            </li>
          ))}
        </ul>
        {members.some((p) => p.blocked) && <p className="text-[12.5px] text-amber-300">{t("groupSms.blocked_hint")}</p>}
        {g.status === "active" && <div className="border-t border-line pt-4"><Button type="button" variant="outline" size="sm" disabled={busy} onClick={close}>{t("groupSms.close")}</Button></div>}
      </div>
    </FormDialog>
  );
}

function NewGroupDialog({ accountId, contacts, numbers, onClose, onMade }) {
  const { t } = useTranslation("conversations");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState([]); // [{ id, name }]
  const [from, setFrom] = useState(numbers[0] || "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const { results, searching } = useContactSearch(accountId, q, { max: 50 });
  const full = picked.length >= Api.MAX_GROUP_CONTACTS;
  const items = (q.trim() ? results : contacts.slice(0, 50)).map((c) => ({
    id: c.id, name: contactLabel(c, t("inbox.unnamed_contact")), hint: c.phone || t("inbox.new_conversation.no_phone"),
    disabled: !c.phone || (full && !picked.some((p) => p.id === c.id)),
  }));
  const toggle = (id) => setPicked((p) => (p.some((x) => x.id === id) ? p.filter((x) => x.id !== id) : [...p, items.find((x) => x.id === id)]));
  const submit = async () => {
    setBusy(true);
    try {
      await onMade(await Api.createGroup(accountId, { contactIds: picked.map((p) => p.id), from, name: name.trim() }));
    } catch (err) {
      toast.error(err?.message || t("groupSms.create_failed"));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      size="sm"
      title={t("groupSms.new_title")}
      description={t("groupSms.new_description", { max: Api.MAX_GROUP_CONTACTS })}
      onSubmit={submit}
      submitting={busy}
      submitDisabled={picked.length < 2 || !from}
      submitText={t("groupSms.create")}
    >
      <div className="space-y-4">
        <Field label={t("groupSms.from")} hint={numbers.length ? t("groupSms.from_hint") : t("groupSms.no_numbers")}>
          <NativeSelect value={from} onChange={(e) => setFrom(e.target.value)} disabled={!numbers.length}>
            {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        </Field>
        <Field label={t("groupSms.name_optional")}><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
        {picked.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("groupSms.picked")}>
            {picked.map((p) => (
              <li key={p.id} className="flex items-center gap-1 rounded-md border border-line bg-surface-2 py-1 pl-2 pr-1 text-[12px] text-ink-2">
                <span className="max-w-40 truncate">{p.name}</span>
                <button type="button" aria-label={t("teamChat.remove_person", { name: p.name })} onClick={() => toggle(p.id)} className="grid h-6 w-6 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
              </li>
            ))}
          </ul>
        )}
        <PickList label={t("inbox.new_conversation.search_label")} items={items} picked={picked.map((p) => p.id)} onToggle={toggle} search={q} onSearch={setQ} empty={searching ? <SkeletonLines lines={3} label={t("inbox.new_conversation.searching")} /> : t("inbox.new_conversation.no_match_title")} />
      </div>
    </FormDialog>
  );
}
