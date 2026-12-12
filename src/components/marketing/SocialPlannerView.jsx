/**
 * Marketing > Social Planner (GoHighLevel's Social Planner; reference docs/ghl-reference/ghl-social-planner.webp).
 *
 * No account connected yet: the landing (connect grid, client invite, the four tools). Once one is connected, the
 * planner (Month / Week / List, Drafts / Scheduled / Published / Failed) is the main view and the connect grid is one
 * click away ("Accounts"). Posts are published by the server (functions/src/social): from the customer's own social
 * accounts, connected per sub-account with OAuth (Bluesky: app password), tokens kept encrypted server-side.
 */
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Plus, Users, ChevronDown, FileSpreadsheet, Layers, Repeat, Rss, Send, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Toolbar, EmptyState } from "@/components/app/kit";
import { SkeletonCalendar, SkeletonCards } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import SocialLanding from "./social/SocialLanding";
import SocialCalendar, { PostDetail } from "./social/SocialCalendar";
import SocialComposer from "./social/SocialComposer";
import { BulkCsvDialog, EvergreenDialog, RssDialog, InviteDialog } from "./social/PlannerTools";
import { useConnector, TargetPickerDialog, BlueskyDialog } from "./social/ConnectDialogs";
import { NetworkGlyph } from "./social/NetworkIcon";
import { callPlanner, useLiveSocial, usePlannerStatus } from "./social/socialApi";
import { localToUtcMs, resolveTimeZone } from "./social/socialModel";
import { useTranslation } from "@/i18n/react";

export default function SocialPlannerView({ accountId }) {
  const { t } = useTranslation("marketing");
  const status = usePlannerStatus(accountId);
  const accountsLive = useLiveSocial("SocialAccount", accountId);
  const postsLive = useLiveSocial("SocialPost", accountId);
  const categoriesLive = useLiveSocial("SocialCategory", accountId);
  const feedsLive = useLiveSocial("SocialRssFeed", accountId);
  const api = useMemo(() => ({ call: (op, data) => callPlanner(op, { accountId, ...data }) }), [accountId]);
  const connector = useConnector(api);

  const [showAccounts, setShowAccounts] = useState(false);
  const [composer, setComposer] = useState({ open: false, initial: null });
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [tool, setTool] = useState(null); // "bulk" | "evergreen" | "rss" | "invite"

  const data = status.data;
  const tz = resolveTimeZone(data?.timezone);
  const accounts = useMemo(() => [...accountsLive.items].sort((a, b) => String(a.network).localeCompare(b.network) || String(a.name).localeCompare(b.name)), [accountsLive.items]);
  const posts = postsLive.items;
  const can = { edit: Boolean(data?.can_edit), create: Boolean(data?.can_create), delete: Boolean(data?.can_delete) };
  const statusForComposer = data ? { ...data, timezone: tz } : null;
  const liveDetail = detail ? (detail.ghost ? detail : posts.find((p) => p.id === detail.id) || null) : null;

  const openComposer = (initial = null) => setComposer({ open: true, initial });
  const openFeature = (key) => {
    if (key === "recurring") openComposer({ mode: "recurring" });
    else setTool(key);
  };

  const remove = async (post) => {
    const published = Number(post.published_count) > 0;
    const ok = await confirmAction({
      title: post.status === "recurring" ? t("social.planner.deleteRecurringTitle") : t("social.planner.deleteTitle"),
      description: published ? t("social.planner.deletePublished") : post.status === "recurring" ? t("social.planner.deleteRecurring") : t("social.planner.cantUndo"),
      confirmText: t("social.planner.deletePost"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await callPlanner("delete_post", { accountId, id: post.id });
      toast.success(t("social.planner.deleted"));
      setDetail(null);
    } catch (err) {
      toast.error(err?.message || t("social.planner.deleteFailed"));
    } finally {
      setBusy(false);
    }
  };

  const retry = async (post) => {
    setBusy(true);
    try {
      const r = await callPlanner("retry_post", { accountId, id: post.id });
      toast.success(r.status === "published" ? t("social.planner.published") : t("social.planner.retrying", { count: r.retried }));
    } catch (err) {
      toast.error(err?.message || t("social.planner.retryFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (status.loading || accountsLive.loading) {
    // No account yet: the networks to connect are next. Otherwise the month.
    return !accountsLive.loading && !accounts.length
      ? <SkeletonCards count={5} lines={3} grid="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" label={t("social.planner.loading")} />
      : <SkeletonCalendar label={t("social.planner.loading")} className="min-h-[620px]" />;
  }
  if (status.error) {
    return (
      <section className="panel">
        <EmptyState icon={TriangleAlert} title={t("social.planner.loadFailed")} body={status.error} action={<Button size="sm" variant="outline" onClick={status.reload}>{t("common:actions.try_again")}</Button>} />
      </section>
    );
  }

  const landing = (
    <SocialLanding
      networks={data.networks}
      accounts={accounts}
      canEdit={can.edit}
      busyNetwork={connector.busyNetwork}
      onConnect={connector.connect}
      onDisconnect={connector.disconnect}
      onInvite={() => setTool("invite")}
      onFeature={openFeature}
      onOpenPlanner={accounts.length ? () => setShowAccounts(false) : null}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      {accounts.length === 0 || showAccounts ? (
        landing
      ) : (
        <>
          <Toolbar>
            <Button type="button" variant="outline" size="sm" onClick={() => setShowAccounts(true)} aria-label={t("social.planner.accountsLabel", { count: accounts.length })}>
              <Users aria-hidden="true" />
              {t("social.detail.accounts")}
              <span className="flex items-center gap-1" aria-hidden="true">
                {[...new Set(accounts.map((a) => a.network))].map((n) => <NetworkGlyph key={n} network={n} className="h-3.5 w-3.5" />)}
              </span>
              <span className="tabular-nums text-ink-3">{accounts.length}</span>
              {accounts.some((a) => a.status === "needs_reconnect") && <TriangleAlert aria-label={t("social.planner.needsReconnect")} className="text-amber-300" />}
            </Button>
            {can.edit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm">{t("social.planner.tools")}<ChevronDown aria-hidden="true" /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => setTool("bulk")}><FileSpreadsheet aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("social.features.bulk.title")}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTool("evergreen")}><Layers aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("social.planner.evergreen")}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openFeature("recurring")}><Repeat aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("social.features.recurring.title")}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTool("rss")}><Rss aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("social.planner.rss")}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setTool("invite")}><Send aria-hidden="true" className="mr-2 h-3.5 w-3.5" />{t("social.planner.invite")}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {can.create && (
              <div className="ml-auto">
                <Button type="button" size="sm" onClick={() => openComposer()}><Plus aria-hidden="true" />{t("social.planner.create")}</Button>
              </div>
            )}
          </Toolbar>
          {postsLive.error && <p className="text-[12.5px] text-red-300">{postsLive.error}</p>}
          <SocialCalendar
            posts={posts}
            tz={tz}
            canCreate={can.create}
            onOpen={setDetail}
            onCreateAt={(dayKey) => openComposer({ post: { scheduled_ms: localToUtcMs(dayKey, "10:00", tz) } })}
          />
        </>
      )}

      <PostDetail
        post={liveDetail}
        tz={tz}
        accounts={accounts}
        can={can}
        busy={busy}
        onClose={() => setDetail(null)}
        onEdit={(p) => { setDetail(null); openComposer({ post: p }); }}
        onDuplicate={(p) => { setDetail(null); openComposer({ post: { ...p, id: undefined, scheduled_ms: null, status: "draft" }, duplicate: true }); }}
        onDelete={remove}
        onRetry={retry}
      />

      {composer.open && (
        <SocialComposer
          open={composer.open}
          onOpenChange={(o) => setComposer((c) => ({ ...c, open: o }))}
          accountId={accountId}
          accounts={accounts}
          status={statusForComposer}
          categories={categoriesLive.items}
          initial={composer.initial}
          onCreateCategory={() => { setComposer({ open: false, initial: null }); setTool("evergreen"); }}
        />
      )}

      <BulkCsvDialog open={tool === "bulk"} onOpenChange={(o) => setTool(o ? "bulk" : null)} accountId={accountId} accounts={accounts} tz={tz} />
      <EvergreenDialog
        open={tool === "evergreen"}
        onOpenChange={(o) => setTool(o ? "evergreen" : null)}
        accountId={accountId}
        accounts={accounts}
        categories={categoriesLive.items}
        posts={posts}
        tz={tz}
        onAddPost={(categoryId) => { setTool(null); openComposer({ mode: "queue", post: { category_id: categoryId, status: "queued" } }); }}
      />
      <RssDialog open={tool === "rss"} onOpenChange={(o) => setTool(o ? "rss" : null)} accountId={accountId} accounts={accounts} feeds={feedsLive.items} tz={tz} />
      <InviteDialog open={tool === "invite"} onOpenChange={(o) => setTool(o ? "invite" : null)} accountId={accountId} />

      <TargetPickerDialog api={api} nonce={connector.pickerNonce} onClose={() => connector.setPickerNonce(null)} onConnected={() => status.reload()} />
      <BlueskyDialog api={api} open={connector.blueskyOpen} onOpenChange={connector.setBlueskyOpen} onConnected={() => status.reload()} />
    </div>
  );
}
