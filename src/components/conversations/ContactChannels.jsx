/**
 * Context panel "Channels" card: how this contact reached you on website chat, Facebook Messenger and Instagram.
 *   - Website chat: the visitor's page and when the chat started, from the ChatSession doc (contact.chat_session_id;
 *     tenant staff may read it - firestore.rules).
 *   - Facebook / Instagram: the page / @username stored on the contact by the Meta integration.
 * Each channel has a "Reply" button that switches the composer to it.
 */
import { useEffect, useState } from "react";
import { MessagesSquare, Facebook, Instagram, ExternalLink } from "lucide-react";
import { loadChatSession } from "@/lib/appsLists";
import { watchLive } from "@/lib/liveUpdates";
import { chatSessionDetails, socialIdentity, composerChannelFor } from "@/lib/conversationChannels";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

/** Medium date + short time in the person's interface language ("" for a missing or bad value). */
const formatWhen = (iso) => (iso ? formatDateTime(iso) : "");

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
  const { t } = useTranslation("conversations");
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
            {t("context.channels.reply")}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

export default function ContactChannels({ contact, chatChannels = [], onReplyOn }) {
  const { t } = useTranslation("conversations");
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
    // GET /v1/accounts/:a/chat-sessions/:id
    const load = () => loadChatSession(accountId, String(sessionId))
      .then((data) => {
        if (!cancelled) setSession({ id: sessionId, loading: false, details: data ? chatSessionDetails(data) : null, error: false });
      })
      .catch((err) => {
        console.warn("ContactChannels: chat session not loaded:", err?.message);
        if (!cancelled) setSession((s) => (s.details ? s : { id: sessionId, loading: false, details: null, error: true }));
      });
    load();
    // The visitor details (page, location, status) follow the live-update stream of this chat session.
    const off = watchLive(accountId, "livechat", load, { match: (ev) => ev.type === "resync" || (ev.entity_type === "chat_session" && ev.entity_id === String(sessionId)) });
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
        <ChannelBlock icon={MessagesSquare} iconClass="text-violet-300" title={t("context.channels.website_chat")} onReply={reply("live_chat")} replyLabel={t("context.channels.reply_website_chat")}>
          {session.loading ? (
            <SkeletonGroup label={t("context.channels.loading_visitor")} className="flex flex-col gap-1">
              {["w-32", "w-24", "w-20"].map((w) => (
                <div key={w} className="flex h-[19px] items-center justify-between gap-3">
                  <Skeleton className="h-2.5 w-16 opacity-60" />
                  <Skeleton className={`h-2.5 ${w}`} />
                </div>
              ))}
            </SkeletonGroup>
          ) : s ? (
            <div className="space-y-1">
              {s.pageUrl && (
                <Row label={t("context.channels.page")}>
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
              {s.startedAt && <Row label={t("context.channels.started")}>{formatWhen(s.startedAt)}</Row>}
              {s.lastSeenAt && <Row label={t("context.channels.last_active")}>{formatWhen(s.lastSeenAt)}</Row>}
              {s.visitorName && <Row label={t("context.channels.name_given")}>{s.visitorName}</Row>}
              {s.visitorEmail && <Row label={t("context.channels.email_given")}>{s.visitorEmail}</Row>}
              {s.visitorPhone && <Row label={t("context.channels.phone_given")}>{s.visitorPhone}</Row>}
              {s.referrer && <Row label={t("context.channels.came_from")}><span title={s.referrer}>{shortUrl(s.referrer)}</span></Row>}
            </div>
          ) : (
            <p className="text-[12px] text-ink-4">
              {session.error ? t("context.channels.visitor_unavailable") : sessionId ? t("context.channels.session_ended") : t("context.channels.chatted_via_website")}
            </p>
          )}
        </ChannelBlock>
      )}

      {showFacebook && (
        <ChannelBlock icon={Facebook} iconClass="text-blue-300" title="Facebook Messenger" onReply={reply("facebook")} replyLabel={t("context.channels.reply_facebook")}>
          <div className="space-y-1">
            {social?.facebook?.name && <Row label={t("context.channels.name")}>{social.facebook.name}</Row>}
            <Row label={t("context.channels.page")}>{social?.facebook?.pageName || t("context.channels.your_connected_page")}</Row>
          </div>
        </ChannelBlock>
      )}

      {showInstagram && (
        <ChannelBlock icon={Instagram} iconClass="text-pink-300" title="Instagram" onReply={reply("instagram")} replyLabel={t("context.channels.reply_instagram")}>
          <div className="space-y-1">
            <Row label={t("context.channels.username")}>
              {social?.instagram?.username ? (
                <a href={`https://instagram.com/${encodeURIComponent(social.instagram.username)}`} target="_blank" rel="noreferrer noopener" className="text-blue-300 hover:text-blue-200">
                  @{social.instagram.username}
                </a>
              ) : (
                t("context.channels.not_shared")
              )}
            </Row>
            {social?.instagram?.accountName && <Row label={t("context.channels.account")}>{social.instagram.accountName}</Row>}
          </div>
        </ChannelBlock>
      )}

      {(showFacebook || showInstagram) && (
        <p className="text-[11.5px] leading-relaxed text-ink-4">
          {t("context.channels.meta_window_note")}
        </p>
      )}
    </div>
  );
}
