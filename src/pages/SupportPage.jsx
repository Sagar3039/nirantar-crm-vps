import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { Inbox, LifeBuoy, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, Page, PageHeader, PageTabs, Section } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { appendPage } from "@/lib/suggestionModel";
import { contactGroups, topicLabel } from "@/lib/supportModel";
import { getSupportConfig, listRequests } from "@/lib/supportApi";
import ContactCard from "@/components/support/ContactCard";
import RequestThread from "@/components/support/RequestThread";
import SupportForm from "@/components/support/SupportForm";
import AssistantPanel from "@/components/support/kb/AssistantPanel";
import { RequestStatus, SkeletonRows, UnreadDot, When } from "@/components/support/parts";
import LegalLinks from "@/components/app/LegalLinks";
import { useTranslation } from "@/i18n/react";

/** My own requests, newest activity first. Read again every time the list is shown. */
function useRequests(shown) {
  const [state, setState] = useState({ items: [], cursor: null, unread: 0, loading: true, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const requestNo = useRef(0);
  const load = useCallback(async () => {
    const n = ++requestNo.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await listRequests();
      if (n === requestNo.current) setState({ items: res.items || [], cursor: res.nextCursor || null, unread: res.unread || 0, loading: false, error: null });
    } catch (err) {
      if (n === requestNo.current) setState((s) => ({ ...s, items: [], cursor: null, loading: false, error: err }));
    }
  }, []);
  useEffect(() => { if (shown) load(); }, [shown, load]);
  const loadMore = async () => {
    const n = requestNo.current;
    setLoadingMore(true);
    try {
      const res = await listRequests(state.cursor);
      if (n === requestNo.current) setState((s) => ({ ...s, items: appendPage(s.items, res.items || []), cursor: res.nextCursor || null }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };
  return { ...state, load, loadMore, loadingMore };
}

function RequestList({ list, onOpen, onNew }) {
  const { t } = useTranslation("pages");
  return (
    <Section title={t("misc.support.mine")} description={t("misc.support.mine_desc", { brand: BRAND.name })} flush>
      <div className="border-t border-line" aria-busy={list.loading}>
        {list.loading && list.items.length === 0 ? (
          <SkeletonRows label={t("misc.support.loading")} />
        ) : list.error ? (
          <EmptyState icon={LifeBuoy} title={t("misc.support.load_failed")} body={list.error.message} action={<Button size="sm" variant="outline" onClick={list.load}><RotateCcw aria-hidden="true" /> {t("misc.support.try_again")}</Button>} />
        ) : list.items.length === 0 ? (
          <EmptyState icon={Inbox} title={t("misc.support.none")} body={t("misc.support.none_body")} action={<Button size="sm" variant="outline" onClick={onNew}>{t("misc.support.send")}</Button>} />
        ) : (
          <ul className={cn("divide-y divide-line transition-opacity", list.loading && "opacity-60")} aria-label={t("misc.support.mine")}>
            {list.items.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onOpen(r.id)} className="flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-surface-2 focus-visible:bg-surface-2">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      {r.unread && <UnreadDot />}
                      <span className={cn("truncate text-[13.5px] text-ink", r.unread ? "font-semibold" : "font-medium")}>{r.subject}</span>
                    </span>
                    <span className="mt-0.5 block text-[12px] text-ink-3">{topicLabel(r.topic)} · {t("misc.support.request_ref", { ref: r.ref })} · {t("misc.support.messages", { count: r.message_count })} · <When at={r.updated_at} /></span>
                  </span>
                  <RequestStatus status={r.status} className="flex-shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {list.cursor && !list.error && (
        <div className="border-t border-line px-5 py-3 text-center">
          <Button size="sm" variant="outline" onClick={list.loadMore} disabled={list.loadingMore || list.loading}>{list.loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("misc.support.load_more")}</Button>
        </div>
      )}
    </Section>
  );
}

/**
 * Customer Support (agency /support, sub-account /account/:accountId/support): who to contact, send a message, my own
 * requests and their answers. The tab and the opened request live in the address bar (?tab= &r=), so Back works.
 * `state.from` of the link that led here is the page somebody needs help with.
 */
export default function SupportPage() {
  const { t } = useTranslation("pages");
  const { accountId } = useParams();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const openId = params.get("r") || null;
  const tab = params.get("tab") === "requests" ? "requests" : "new";
  const from = useRef(location.pathname);
  if (location.state?.from) from.current = location.state.from;
  const [config, setConfig] = useState({ data: null, error: null });
  const list = useRequests(!openId);

  const loadConfig = useCallback(() => {
    setConfig({ data: null, error: null });
    getSupportConfig(accountId).then((data) => setConfig({ data, error: null }), (error) => setConfig({ data: null, error }));
  }, [accountId]);
  useEffect(() => { loadConfig(); }, [loadConfig]);
  const groups = useMemo(() => contactGroups(config.data), [config.data]);

  const go = useCallback((changes) => setParams((p) => {
    const next = new URLSearchParams(p);
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
    return next;
  }), [setParams]);
  const open = (id) => go({ r: id });
  const back = () => go({ r: "", tab: "requests" });

  return (
    <Page>
      <PageHeader title={t("misc.support.title")} description={t("misc.support.desc")}>
        {!openId && (
          <PageTabs
            items={[{ key: "new", label: t("misc.support.tab_new") }, { key: "requests", label: t("misc.support.tab_mine"), count: list.unread || undefined }]}
            value={tab}
            onChange={(key) => go({ tab: key === "requests" ? key : "" })}
          />
        )}
      </PageHeader>

      <div className={cn("grid gap-6", (groups.length > 0 || config.error) && "lg:grid-cols-[minmax(0,1fr)_300px]")}>
        <div className="min-w-0 max-w-[880px]">
          {openId && <RequestThread key={openId} requestId={openId} onBack={back} />}
          {/* The form stays mounted: what was typed is still there after a look at My Requests. */}
          <div hidden={Boolean(openId) || tab !== "new"} className="space-y-6">
            <AssistantPanel accountId={accountId || ""} onCase={() => list.load()} />
            <SupportForm accountId={accountId || ""} fromPath={from.current} onSent={(r) => open(r.id)} onOpen={open} />
          </div>
          {!openId && tab === "requests" && <RequestList list={list} onOpen={open} onNew={() => go({ tab: "" })} />}
        </div>
        {groups.length > 0 && <aside className={cn("min-w-0 lg:order-none", !openId && tab === "new" && "order-first")} aria-label={t("misc.support.contact_details")}><ContactCard groups={groups} /></aside>}
        {config.error && (
          <aside className="min-w-0" aria-label={t("misc.support.contact_details")}>
            <Section>
              <p className="text-[12.5px] text-ink-3">{t("misc.support.contact_failed")}</p>
              <Button size="sm" variant="outline" className="mt-3" onClick={loadConfig}><RotateCcw aria-hidden="true" /> {t("misc.support.try_again")}</Button>
            </Section>
          </aside>
        )}
      </div>
      <LegalLinks className="border-t border-line pt-4" />
    </Page>
  );
}
