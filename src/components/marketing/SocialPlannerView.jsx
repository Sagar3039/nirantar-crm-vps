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
import { confirmAction } from "@/components/app/confirm";
import SocialLanding from "./social/SocialLanding";
import SocialCalendar, { PostDetail } from "./social/SocialCalendar";
import SocialComposer from "./social/SocialComposer";
import { BulkCsvDialog, EvergreenDialog, RssDialog, InviteDialog } from "./social/PlannerTools";
import { useConnector, TargetPickerDialog, BlueskyDialog } from "./social/ConnectDialogs";
import { NetworkGlyph } from "./social/NetworkIcon";
import { callPlanner, useLiveSocial, usePlannerStatus } from "./social/socialApi";
import { localToUtcMs, resolveTimeZone } from "./social/socialModel";

export default function SocialPlannerView({ accountId }) {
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
      title: post.status === "recurring" ? "Delete this recurring post?" : "Delete this post?",
      description: published ? "It is removed from the planner only; what was published stays on the networks." : post.status === "recurring" ? "Upcoming occurrences are removed too. Posts already published stay on the networks." : "This can't be undone.",
      confirmText: "Delete Post",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await callPlanner("delete_post", { accountId, id: post.id });
      toast.success("Post deleted.");
      setDetail(null);
    } catch (err) {
      toast.error(err?.message || "Couldn't delete the post.");
    } finally {
      setBusy(false);
    }
  };

  const retry = async (post) => {
    setBusy(true);
    try {
      const r = await callPlanner("retry_post", { accountId, id: post.id });
      toast.success(r.status === "published" ? "Published." : `Retrying ${r.retried} ${r.retried === 1 ? "account" : "accounts"}.`);
    } catch (err) {
      toast.error(err?.message || "Couldn't retry the post.");
    } finally {
      setBusy(false);
    }
  };

  if (status.loading || accountsLive.loading) {
    return <div className="py-16 text-center text-[13px] text-ink-3">Loading social planner…</div>;
  }
  if (status.error) {
    return (
      <section className="panel">
        <EmptyState icon={TriangleAlert} title="The Social Planner couldn't load" body={status.error} action={<Button size="sm" variant="outline" onClick={status.reload}>Try Again</Button>} />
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
            <Button type="button" variant="outline" size="sm" onClick={() => setShowAccounts(true)} aria-label={`Accounts: ${accounts.length} connected`}>
              <Users aria-hidden="true" />
              Accounts
              <span className="flex items-center gap-1" aria-hidden="true">
                {[...new Set(accounts.map((a) => a.network))].map((n) => <NetworkGlyph key={n} network={n} className="h-3.5 w-3.5" />)}
              </span>
              <span className="tabular-nums text-ink-3">{accounts.length}</span>
              {accounts.some((a) => a.status === "needs_reconnect") && <TriangleAlert aria-label="An account needs reconnecting" className="text-amber-300" />}
            </Button>
            {can.edit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm">Tools<ChevronDown aria-hidden="true" /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => setTool("bulk")}><FileSpreadsheet aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Bulk Scheduling with CSV</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTool("evergreen")}><Layers aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Evergreen Queue</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openFeature("recurring")}><Repeat aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Recurring Post</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTool("rss")}><Rss aria-hidden="true" className="mr-2 h-3.5 w-3.5" />RSS Feeds</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setTool("invite")}><Send aria-hidden="true" className="mr-2 h-3.5 w-3.5" />Send social connect invite</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {can.create && (
              <div className="ml-auto">
                <Button type="button" size="sm" onClick={() => openComposer()}><Plus aria-hidden="true" />Create Post</Button>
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
