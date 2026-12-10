/**
 * Conversations > Team Chat: direct messages and channels between the people of the sub-account, like GoHighLevel's
 * internal chat. Data: src/lib/teamChatApi.js; `team` is useTeamChats() of the page (it also feeds the tab's badge).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Hash, LogOut, MessagesSquare, Pencil, Plus, Trash2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, FormDialog, Segmented, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { subscribeAccount } from "@/lib/contactsApi";
import { mentionedUids } from "@/lib/noteMentions";
import * as Api from "@/lib/teamChatApi";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { Avatar, ChatComposer, ChatLayout, ChatListItem, ChatMessage, MessageScroller, PickList, ThreadHeader } from "./ChatParts";

const toggle = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const iconBtn = "grid h-7 w-7 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink";

export default function TeamChatView({ accountId, myUid, members = [], team, openId = "", onOpen, phone = false }) {
  const { t } = useTranslation("conversations");
  const [adding, setAdding] = useState(false);
  const { chats } = team;
  const open = chats.find((c) => c.id === openId) || null;
  const people = members.map((m) => ({ id: m.uid || m.id, name: m.name || m.email, hint: m.email && m.email !== m.name ? m.email : "" })).filter((p) => p.id && p.id !== myUid);
  const others = (c) => c.members.filter((m) => m.id !== myUid);
  const nameOf = (c) => (c.kind === "channel" ? c.name : others(c).map((m) => m.name).join(", ") || t("teamChat.direct"));
  const previewOf = (c) => {
    const m = c.last_message;
    if (!m) return "";
    const text = m.deleted ? t("teamChat.deleted") : m.body || t("teamChat.files", { count: m.files });
    return m.sender_id === myUid ? t("teamChat.preview_you", { text }) : c.kind === "channel" ? t("teamChat.preview_from", { name: m.sender_name, text }) : text;
  };
  const started = async (chat) => {
    setAdding(false);
    await team.reload();
    onOpen(chat.id);
  };

  const group = (kind, title) => {
    const rows = chats.filter((c) => c.kind === kind);
    if (!rows.length) return null;
    return (
      <div className="mb-2">
        <h3 className="px-2.5 pb-1 pt-2 text-[11.5px] font-medium text-ink-4">{title}</h3>
        {rows.map((c) => (
          <ChatListItem
            key={c.id}
            icon={c.kind === "channel" ? <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-4 text-ink-3"><Hash aria-hidden="true" className="h-4 w-4" /></span> : <Avatar name={nameOf(c)} />}
            name={nameOf(c)}
            preview={previewOf(c)}
            unread={c.unread}
            active={c.id === open?.id}
            onClick={() => onOpen(c.id)}
          />
        ))}
      </div>
    );
  };

  const list = (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        <h2 className="text-[13.5px] font-semibold text-ink">{t("teamChat.title")}</h2>
        <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}><Plus aria-hidden="true" />{t("teamChat.new")}</Button>
      </div>
      <nav aria-label={t("teamChat.title")} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {group("channel", t("teamChat.channels"))}
        {group("dm", t("teamChat.direct_messages"))}
        {team.loaded && !chats.length && (
          <EmptyState compact icon={MessagesSquare} title={team.failed ? t("teamChat.errors.load") : t("teamChat.empty_title")} body={team.failed ? null : t("teamChat.empty_body")}
            action={team.failed ? <Button type="button" size="sm" variant="outline" onClick={team.reload}>{t("teamChat.retry")}</Button> : null} />
        )}
      </nav>
    </>
  );

  return (
    <>
      <ChatLayout
        phone={phone}
        open={Boolean(open)}
        list={list}
        thread={open
          ? <TeamThread key={open.id} accountId={accountId} myUid={myUid} chat={open} title={nameOf(open)} people={people} onChanged={team.reload} onClose={() => onOpen("")} onBack={phone ? () => onOpen("") : null} />
          : <div className="grid flex-1 place-items-center"><EmptyState icon={MessagesSquare} title={t("teamChat.pick_title")} body={t("teamChat.pick_body")} /></div>}
      />
      {adding && <NewChatDialog accountId={accountId} people={people} onClose={() => setAdding(false)} onStarted={started} />}
    </>
  );
}

function TeamThread({ accountId, myUid, chat, title, people, onChanged, onClose, onBack }) {
  const { t } = useTranslation("conversations");
  const [shown, setShown] = useState({ messages: [], hasMore: false, loaded: false, failed: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [editing, setEditing] = useState(null); // { id, text }
  const [details, setDetails] = useState(false);
  const readUpTo = useRef(chat.last_read_seq);

  const load = useCallback(async () => {
    try {
      const page = await Api.listTeamMessages(accountId, chat.id);
      setShown((s) => ({ ...Api.mergeNewest(s, page), loaded: true, failed: false }));
    } catch (err) {
      console.warn("Team chat:", err?.message || err);
      setShown((s) => ({ ...s, loaded: true, failed: !s.messages.length }));
    }
  }, [accountId, chat.id]);
  useEffect(() => {
    load();
    return subscribeAccount(accountId, (ev) => { if (ev?.type === "resync" || (ev?.entity_type === "team_chat" && ev.entity_id === chat.id)) load(); });
  }, [accountId, chat.id, load]);

  // Read: what is on screen while the window is in front.
  const lastSeq = shown.messages[shown.messages.length - 1]?.seq || 0;
  useEffect(() => {
    const mark = () => {
      if (document.visibilityState === "hidden" || lastSeq <= readUpTo.current) return;
      readUpTo.current = lastSeq;
      Api.markTeamChatRead(accountId, chat.id, lastSeq).then(onChanged).catch((err) => console.warn("Team chat read mark:", err?.message || err));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [accountId, chat.id, lastSeq, onChanged]);

  const older = async () => {
    setLoadingMore(true);
    try {
      const page = await Api.listTeamMessages(accountId, chat.id, { before: shown.messages[0]?.seq });
      setShown((s) => ({ ...s, messages: [...page.messages, ...s.messages], hasMore: page.hasMore }));
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.load"));
    } finally {
      setLoadingMore(false);
    }
  };
  const put = (m) => setShown((s) => ({ ...s, messages: s.messages.some((x) => x.id === m.id) ? s.messages.map((x) => (x.id === m.id ? m : x)) : [...s.messages, m].sort((a, b) => a.seq - b.seq) }));
  const send = async (payload) => {
    const m = await Api.sendTeamMessage(accountId, chat.id, payload);
    readUpTo.current = Math.max(readUpTo.current, m.seq);
    put(m);
  };
  const saveEdit = async () => {
    const text = editing.text.trim();
    if (!text) return;
    try {
      put(await Api.editTeamMessage(accountId, chat.id, editing.id, { body: text, mentions: mentionedUids(text, chat.members) }));
      setEditing(null);
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.edit"));
    }
  };
  const remove = async (m) => {
    if (!(await confirmAction({ title: t("teamChat.delete_title"), description: t("teamChat.delete_body"), confirmText: t("teamChat.delete_message"), tone: "danger" }))) return;
    try {
      put(await Api.deleteTeamMessage(accountId, chat.id, m.id));
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.delete"));
    }
  };

  const others = chat.members.filter((m) => m.id !== myUid);
  const lastOwn = [...shown.messages].reverse().find((m) => m.sender_id === myUid && !m.deleted);
  const seenBy = lastOwn ? others.filter((m) => m.last_read_seq >= lastOwn.seq) : [];
  const gone = others.filter((m) => !m.active);

  return (
    <>
      <ThreadHeader
        title={chat.kind === "channel" ? `# ${title}` : title}
        subtitle={chat.kind === "channel" ? t("teamChat.people", { count: chat.members.length }) : gone.length ? t("teamChat.no_access", { name: gone[0].name }) : ""}
        onBack={onBack}
      >
        {chat.kind === "channel" && <Button type="button" variant="outline" size="sm" onClick={() => setDetails(true)}><Users aria-hidden="true" />{t("teamChat.details")}</Button>}
      </ThreadHeader>
      <MessageScroller lastKey={shown.messages[shown.messages.length - 1]?.id} label={t("teamChat.messages_label", { name: title })} hasMore={shown.hasMore} loadingMore={loadingMore} onLoadMore={older}>
        {shown.failed && <EmptyState compact title={t("teamChat.errors.load")} action={<Button type="button" size="sm" variant="outline" onClick={load}>{t("teamChat.retry")}</Button>} />}
        {shown.loaded && !shown.failed && !shown.messages.length && <p className="px-4 py-8 text-center text-[12.5px] text-ink-3">{t("teamChat.no_messages")}</p>}
        {shown.messages.map((m) => {
          const own = m.sender_id === myUid;
          return (
            <ChatMessage
              key={m.id}
              message={m}
              own={own}
              edited={Boolean(m.edited_at) && !m.deleted}
              deletedText={m.deleted ? t("teamChat.deleted") : ""}
              actions={own && !m.deleted ? (
                <>
                  <button type="button" className={iconBtn} aria-label={t("teamChat.edit_message")} title={t("teamChat.edit_message")} onClick={() => setEditing({ id: m.id, text: m.body })}><Pencil aria-hidden="true" className="h-3.5 w-3.5" /></button>
                  <button type="button" className={iconBtn} aria-label={t("teamChat.delete_message")} title={t("teamChat.delete_message")} onClick={() => remove(m)}><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></button>
                </>
              ) : null}
              footer={m.id === lastOwn?.id && seenBy.length ? <p className="mt-0.5 text-[11.5px] text-ink-4">{chat.kind === "dm" ? t("teamChat.seen") : t("teamChat.seen_by", { count: seenBy.length })}</p> : null}
            >
              {editing?.id === m.id ? (
                <div className="mt-1 space-y-2">
                  <textarea
                    autoFocus
                    rows={2}
                    maxLength={5000}
                    aria-label={t("teamChat.edit_message")}
                    value={editing.text}
                    onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") { e.stopPropagation(); setEditing(null); }
                      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); }
                    }}
                    className={cn(fieldClass, "py-2")}
                  />
                  <div className="flex gap-2">
                    <Button type="button" size="sm" disabled={!editing.text.trim()} onClick={saveEdit}>{t("common:actions.save")}</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setEditing(null)}>{t("common:actions.cancel")}</Button>
                  </div>
                </div>
              ) : null}
            </ChatMessage>
          );
        })}
      </MessageScroller>
      <ChatComposer
        label={t("teamChat.message_label")}
        placeholder={t("teamChat.placeholder", { name: title })}
        members={others}
        onSend={send}
        upload={(file) => Api.uploadTeamFile(accountId, chat.id, file)}
        maxFile={Api.MAX_TEAM_FILE}
      />
      {details && <ChannelDialog accountId={accountId} myUid={myUid} chat={chat} people={people} onChanged={onChanged} onClose={() => setDetails(false)} onLeft={() => { onClose(); onChanged(); }} />}
    </>
  );
}

function NewChatDialog({ accountId, people, onClose, onStarted }) {
  const { t } = useTranslation("conversations");
  const [kind, setKind] = useState("dm");
  const [name, setName] = useState("");
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      onStarted(kind === "dm" ? await Api.startDirectChat(accountId, picked[0]) : await Api.createChannel(accountId, { name: name.trim(), memberIds: picked }));
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.create"));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      size="sm"
      title={t("teamChat.new_title")}
      description={t("teamChat.new_description")}
      onSubmit={submit}
      submitting={busy}
      submitDisabled={!picked.length || (kind === "channel" && !name.trim())}
      submitText={kind === "dm" ? t("teamChat.start_chat") : t("teamChat.create_channel")}
    >
      <div className="space-y-4">
        <Segmented aria-label={t("teamChat.kind")} value={kind} onChange={(k) => { setKind(k); setPicked([]); }} items={[{ key: "dm", label: t("teamChat.direct") }, { key: "channel", label: t("teamChat.channel") }]} />
        {kind === "channel" && <Field label={t("teamChat.channel_name")} required><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>}
        <PickList label={t("teamChat.search_people")} items={people} picked={picked} onToggle={(id) => setPicked((p) => (kind === "dm" ? (p.includes(id) ? [] : [id]) : toggle(p, id)))} />
      </div>
    </FormDialog>
  );
}

function ChannelDialog({ accountId, myUid, chat, people, onChanged, onClose, onLeft }) {
  const { t } = useTranslation("conversations");
  const [name, setName] = useState(chat.name);
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const run = async (fn, done) => {
    setBusy(true);
    try {
      await fn();
      await onChanged();
      if (done) toast.success(done);
      return true;
    } catch (err) {
      toast.error(err?.message || t("teamChat.errors.save"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const inChat = new Set(chat.members.map((m) => m.id));
  const outside = people.filter((p) => !inChat.has(p.id));
  const leave = async () => {
    if (!(await confirmAction({ title: t("teamChat.leave_title", { name: chat.name }), description: t("teamChat.leave_body"), confirmText: t("teamChat.leave"), tone: "danger" }))) return;
    if (await run(() => Api.removeChannelMember(accountId, chat.id, myUid))) onLeft();
  };
  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="sm" title={t("teamChat.details_title")} hideFooter>
      <div className="space-y-5">
        <div className="flex items-end gap-2">
          <Field className="flex-1" label={t("teamChat.channel_name")}><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
          <Button type="button" variant="outline" disabled={busy || !name.trim() || name.trim() === chat.name} onClick={() => run(() => Api.renameChannel(accountId, chat.id, name.trim()), t("teamChat.renamed"))}>{t("teamChat.rename")}</Button>
        </div>
        <div>
          <h3 className="mb-1 text-[12.5px] font-medium text-ink-2">{t("teamChat.people", { count: chat.members.length })}</h3>
          <ul className="max-h-48 overflow-y-auto rounded-lg border border-line">
            {chat.members.map((m) => (
              <li key={m.id} className="flex min-h-11 items-center gap-2.5 px-3 py-1.5">
                <Avatar name={m.name} className="h-7 w-7" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{m.id === myUid ? t("teamChat.name_you", { name: m.name }) : m.name}</span>
                {!m.active && <span className="text-[11.5px] text-ink-4">{t("teamChat.left_account")}</span>}
                {chat.can_remove && m.id !== myUid && <button type="button" disabled={busy} className={iconBtn} aria-label={t("teamChat.remove_person", { name: m.name })} onClick={() => run(() => Api.removeChannelMember(accountId, chat.id, m.id))}><X aria-hidden="true" className="h-3.5 w-3.5" /></button>}
              </li>
            ))}
          </ul>
        </div>
        {outside.length > 0 && (
          <div>
            <h3 className="mb-1 text-[12.5px] font-medium text-ink-2">{t("teamChat.add_people")}</h3>
            <PickList label={t("teamChat.search_people")} items={outside} picked={picked} onToggle={(id) => setPicked((p) => toggle(p, id))} />
            <Button type="button" size="sm" className="mt-2" disabled={busy || !picked.length} onClick={async () => { if (await run(() => Api.addChannelMembers(accountId, chat.id, picked), t("teamChat.added"))) setPicked([]); }}>{t("teamChat.add")}</Button>
          </div>
        )}
        <div className="border-t border-line pt-4">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={leave}><LogOut aria-hidden="true" />{t("teamChat.leave")}</Button>
        </div>
      </div>
    </FormDialog>
  );
}
