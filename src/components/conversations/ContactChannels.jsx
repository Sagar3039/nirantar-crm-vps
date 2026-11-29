/**
 * Context panel "Channels" card: how this contact reached you on website chat, Facebook Messenger and Instagram.
 *   - Website chat: the visitor's page and when the chat started, from the ChatSession doc (contact.chat_session_id;
 *     tenant staff may read it - firestore.rules).
 *   - Facebook / Instagram: the page / @username stored on the contact by the Meta integration.
 * Each channel has a "Reply" button that switches the composer to it.
 */
import { useEffect, useState } from "react";
import { MessagesSquare, Facebook, Instagram, ExternalLink, Loader2 } from "lucide-react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { listsOnVps, loadChatSession } from "@/lib/appsLists";
import { watchLive } from "@/lib/liveUpdates";
import { chatSessionDetails, socialIdentity, composerChannelFor } from "@/lib/conversationChannels";

const formatWhen = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

/** "example.com/pricing" for a full URL (the whole URL stays in the link and its title). */
const shortUrl = (url) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
};

const safeHref = (url) => (/^https?:\/\//i.test(String(url || "")) ? url : null);

function Row({ label, children }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
      <span className="shrink-0 text-ink-4">{label}</span>
      <span className="min-w-0 truncate text-right text-ink-2">{children}</span>
    </div>
  );
}

function ChannelBlock({ icon: Icon, iconClass, title, onReply, replyLabel, children }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
          <Icon aria-hidden="true" className={`h-3.5 w-3.5 ${iconClass}`} />
          {title}
        </span>
        {onReply && (
          <button
            type="button"
            onClick={onReply}
            aria-label={replyLabel}
            className="rounded-md px-1.5 py-0.5 text-[12px] font-medium text-blue-300 transition-colors hover:bg-surface-3 hover:text-blue-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            Reply
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

export default function ContactChannels({ contact, chatChannels = [], onReplyOn }) {
  const sessionId = contact?.chat_session_id || null;
  const [session, setSession] = useState({ id: null, loading: false, details: null, error: false });

  useEffect(() => {
    if (!sessionId) {
      setSession({ id: null, loading: false, details: null, error: false });
      return undefined;
    }
    let cancelled = false;
    setSession({ id: sessionId, loading: true, details: null, error: false });
    const accountId = contact?.sub_account_id || null;
    const vps = listsOnVps("livechat", accountId);
    // VPS (VITE_LIVECHAT_BACKEND=postgres): GET /v1/accounts/:a/chat-sessions/:id; else the Firestore document.
    const load = () => (vps
      ? loadChatSession(accountId, String(sessionId))
      : getDoc(doc(db, "ChatSession", String(sessionId))).then((snap) => (snap.exists() ? snap.data() : null)))
      .then((data) => {
        if (!cancelled) setSession({ id: sessionId, loading: false, details: data ? chatSessionDetails(data) : null, error: false });
      })
      .catch((err) => {
        console.warn("ContactChannels: chat session not loaded:", err?.message);
        if (!cancelled) setSession((s) => (s.details ? s : { id: sessionId, loading: false, details: null, error: true }));
      });
    load();
    // On the VPS the visitor details (page, location, status) follow the live-update stream of this chat session.
    const off = vps ? watchLive(accountId, "livechat", load, { match: (ev) => ev.type === "resync" || (ev.entity_type === "chat_session" && ev.entity_id === String(sessionId)) }) : () => {};
    return () => { cancelled = true; off(); };
  }, [sessionId, contact?.sub_account_id]);

  const social = socialIdentity(contact);
  const reply = (type) => (onReplyOn && chatChannels.includes(type) ? () => onReplyOn(composerChannelFor(type)) : null);
  const showChat = Boolean(sessionId) || chatChannels.includes("live_chat");
  const showFacebook = Boolean(social?.facebook) || chatChannels.includes("facebook");
  const showInstagram = Boolean(social?.instagram) || chatChannels.includes("instagram");
  const s = session.details;
  const pageHref = safeHref(s?.pageUrl);

  return (
    <div className="space-y-3" data-contact-channels>
      {showChat && (
        <ChannelBlock icon={MessagesSquare} iconClass="text-violet-300" title="Website chat" onReply={reply("live_chat")} replyLabel="Reply on website chat">
          {session.loading ? (
            <p className="flex items-center gap-1.5 text-[12px] text-ink-4">
              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> Loading visitor details…
            </p>
          ) : s ? (
            <div className="space-y-1">
              {s.pageUrl && (
                <Row label="Page">
                  {pageHref ? (
                    <a href={pageHref} target="_blank" rel="noreferrer noopener" title={s.pageUrl} className="inline-flex max-w-full items-center gap-1 text-blue-300 hover:text-blue-200">
                      <span className="truncate">{s.pageTitle || shortUrl(s.pageUrl)}</span>
                      <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    <span title={s.pageUrl}>{s.pageTitle || s.pageUrl}</span>
                  )}
                </Row>
              )}
              {s.startedAt && <Row label="Started">{formatWhen(s.startedAt)}</Row>}
              {s.lastSeenAt && <Row label="Last active">{formatWhen(s.lastSeenAt)}</Row>}
              {s.visitorName && <Row label="Name given">{s.visitorName}</Row>}
              {s.visitorEmail && <Row label="Email given">{s.visitorEmail}</Row>}
              {s.visitorPhone && <Row label="Phone given">{s.visitorPhone}</Row>}
              {s.referrer && <Row label="Came from"><span title={s.referrer}>{shortUrl(s.referrer)}</span></Row>}
            </div>
          ) : (
            <p className="text-[12px] text-ink-4">
              {session.error ? "Visitor details aren't available right now." : sessionId ? "This chat session has ended." : "Chatted with you through your website."}
            </p>
          )}
        </ChannelBlock>
      )}

      {showFacebook && (
        <ChannelBlock icon={Facebook} iconClass="text-blue-300" title="Facebook Messenger" onReply={reply("facebook")} replyLabel="Reply on Facebook">
          <div className="space-y-1">
            {social?.facebook?.name && <Row label="Name">{social.facebook.name}</Row>}
            <Row label="Page">{social?.facebook?.pageName || "Your connected page"}</Row>
          </div>
        </ChannelBlock>
      )}

      {showInstagram && (
        <ChannelBlock icon={Instagram} iconClass="text-pink-300" title="Instagram" onReply={reply("instagram")} replyLabel="Reply on Instagram">
          <div className="space-y-1">
            <Row label="Username">
              {social?.instagram?.username ? (
                <a href={`https://instagram.com/${encodeURIComponent(social.instagram.username)}`} target="_blank" rel="noreferrer noopener" className="text-blue-300 hover:text-blue-200">
                  @{social.instagram.username}
                </a>
              ) : (
                "Not shared"
              )}
            </Row>
            {social?.instagram?.accountName && <Row label="Account">{social.instagram.accountName}</Row>}
          </div>
        </ChannelBlock>
      )}

      {(showFacebook || showInstagram) && (
        <p className="text-[11.5px] leading-relaxed text-ink-4">
          Facebook and Instagram let you reply for 24 hours after the contact's last message.
        </p>
      )}
    </div>
  );
}
