import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search, Trash2, Copy, ExternalLink, Pencil, Loader2, MousePointerClick, Link2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { newTriggerLinkKey, normalizeTargetUrl, triggerLinkUrl } from "@/lib/functionsBaseUrl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Page, PageHeader, PageTabs, Section, Toolbar, SearchInput, EmptyState, Pagination, StatGrid, StatCard, Field, FormDialog,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { localDayKey } from "@/lib/localeDefaults";
import { usesPostgresConversations } from "@/lib/conversationsApi";
import { pgRequest } from "@/lib/contactsApi";
import { backendEnv } from "@/lib/backendEnv";

const PAGE_SIZE = 20;
const scoped = (coll, accountId, ...extra) => getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId), ...extra)).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })));

// Sub-accounts whose conversations are on the VPS keep their links there (server/src/conversations/triggerLinks.js).
const pgPath = (accountId, rest = "") => `/v1/accounts/${encodeURIComponent(accountId)}/trigger-links${rest}`;
const linkUrlFor = (accountId, key) => (usesPostgresConversations(accountId)
  ? `${String(backendEnv.VITE_CRM_API_URL || "").replace(/\/+$/, "")}/v1/hooks/links/${encodeURIComponent(key)}`
  : triggerLinkUrl(key));

const copy = async (text, label) => {
  try { await navigator.clipboard.writeText(text); toast.success(`${label} copied`); } catch { toast.error("Could not copy - select it and copy manually."); }
};

const th = "h-9 px-4 text-left text-[12px] font-medium text-ink-3";
const td = "h-11 px-4";

export default function TriggerLinksView({ accountId }) {
  const [links, setLinks] = useState([]);
  const [clicks, setClicks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [tab, setTab] = useState("link");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState(null); // { mode: "add" } | { mode: "edit", link }
  const [form, setForm] = useState({ name: "", target_url: "" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const pg = usesPostgresConversations(accountId);
      const [l, c] = pg
        ? await Promise.all([pgRequest("GET", pgPath(accountId)).then((r) => r.links || []), pgRequest("GET", pgPath(accountId, "/clicks")).then((r) => r.clicks || [])])
        : await Promise.all([scoped("TriggerLink", accountId), scoped("TriggerLinkClick", accountId, limit(1000))]);
      setLinks(l.sort((a, b) => String(b.created_date).localeCompare(String(a.created_date))));
      setClicks(c.sort((a, b) => String(b.clicked_at).localeCompare(String(a.clicked_at))));
      setLoadError(false);
    } catch (err) {
      console.error("Failed to load trigger links:", err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [accountId]);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return links.filter((l) => !q || `${l.name} ${l.target_url} ${l.key}`.toLowerCase().includes(q));
  }, [links, search]);
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const openModal = (mode, link) => {
    setForm(link ? { name: link.name || "", target_url: link.target_url || "" } : { name: "", target_url: "" });
    setModal({ mode, link });
  };

  const save = async () => {
    const name = form.name.trim();
    if (!name) return toast.error("Give the link a name.");
    const { url, error } = normalizeTargetUrl(form.target_url);
    if (error) return toast.error(error);
    setSaving(true);
    try {
      if (usesPostgresConversations(accountId)) {
        if (modal.mode === "edit") await pgRequest("PATCH", pgPath(accountId, `/${encodeURIComponent(modal.link.id)}`), { body: { name, target_url: url } });
        else await pgRequest("POST", pgPath(accountId), { body: { name, target_url: url } });
        toast.success(modal.mode === "edit" ? "Link updated - messages already sent keep working and now go to the new address." : "Link created");
      } else if (modal.mode === "edit") {
        await updateDoc(doc(db, "TriggerLink", modal.link.id), { name, target_url: url });
        toast.success("Link updated - messages already sent keep working and now go to the new address.");
      } else {
        await addDoc(collection(db, "TriggerLink"), {
          name, target_url: url, sub_account_id: accountId, key: newTriggerLinkKey(),
          click_count: 0, unique_click_count: 0, created_date: new Date().toISOString(),
        });
        toast.success("Link created");
      }
      setModal(null);
      await load();
    } catch (err) {
      console.error(err);
      toast.error(err?.code === "permission-denied" ? "You don't have permission to change trigger links." : "Could not save the link.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (link) => {
    const ok = await confirmAction({
      title: `Delete “${link.name}”?`,
      description: "Messages that already contain this link will show a “link not found” page, and workflows using it stop triggering.",
      confirmText: "Delete Trigger Link",
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (usesPostgresConversations(accountId)) await pgRequest("DELETE", pgPath(accountId, `/${encodeURIComponent(link.id)}`));
      else await deleteDoc(doc(db, "TriggerLink", link.id));
      setLinks((p) => p.filter((l) => l.id !== link.id));
      toast.success("Link deleted");
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? "You don't have permission to delete trigger links." : "Could not delete the link.");
    }
  };

  return (
    <Page>
      <PageHeader
        as="h2"
        title="Trigger Links"
        description="Put these links in SMS, email and workflow messages. Each click is recorded on the contact, counted here, and can start a workflow (“Trigger link clicked”) or release a contact waiting for a click."
        actions={
          <Button type="button" onClick={() => openModal("add")}>
            <Plus aria-hidden="true" /> Add Trigger Link
          </Button>
        }
      >
        <PageTabs
          size="sm"
          items={[{ key: "link", label: "Links" }, { key: "analyze", label: "Analyze" }]}
          value={tab}
          onChange={setTab}
        />
      </PageHeader>

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13px] text-red-300">
          <span>Couldn't load trigger links. Check your connection and try again.</span>
          <Button type="button" variant="outline" size="sm" onClick={load}>Try Again</Button>
        </div>
      )}

      {tab === "link" ? (
        <Section flush>
          <Toolbar className="px-5 py-3 border-b border-line">
            <SearchInput
              value={search}
              onChange={(v) => { setSearch(v); setPage(1); }}
              placeholder="Search trigger links…"
              className="w-72"
            />
          </Toolbar>

          {loading ? (
            <div role="status" className="flex items-center justify-center gap-2 py-14 text-[13px] text-ink-3">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading trigger links…
            </div>
          ) : paginated.length === 0 ? (
            search ? (
              <EmptyState
                icon={Search}
                title="No trigger links match your search"
                body="Try a different name, address or key, or clear the search."
                action={<Button type="button" variant="outline" onClick={() => { setSearch(""); setPage(1); }}>Clear Search</Button>}
              />
            ) : (
              <EmptyState
                icon={Link2}
                title="No trigger links yet"
                body="Add a trigger link, then paste its merge tag into any SMS, email or workflow message to track clicks."
                action={<Button type="button" onClick={() => openModal("add")}><Plus aria-hidden="true" /> Add Trigger Link</Button>}
              />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-[13px]">
                <thead className="border-b border-line">
                  <tr>
                    <th className={th}>Name</th>
                    <th className={th}>Destination</th>
                    <th className={th}>Merge Tag</th>
                    <th className={cn(th, "text-right")}>Clicks</th>
                    <th className={cn(th, "text-right")}>Unique</th>
                    <th className={th}>Date Added</th>
                    <th className="h-9 px-4"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {paginated.map((l) => (
                    <tr key={l.id} className="transition-colors hover:bg-surface-2">
                      <td className={cn(td, "font-medium text-ink")}>{l.name}</td>
                      <td className={cn(td, "max-w-[240px]")}>
                        <a href={l.target_url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-blue-300 hover:text-blue-400 hover:underline" title={l.target_url}>
                          <span className="truncate">{l.target_url}</span> <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                        </a>
                      </td>
                      <td className={td}>
                        <span className="flex items-center gap-1">
                          <code className="rounded-md border border-line bg-surface-3 px-1.5 py-0.5 font-mono text-[12px] text-ink-2">{`{{trigger_link.${l.key}}}`}</code>
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-ink-3 hover:text-ink" aria-label="Copy merge tag" title="Copy merge tag" onClick={() => copy(`{{trigger_link.${l.key}}}`, "Merge tag")}>
                            <Copy aria-hidden="true" className="!size-3.5" />
                          </Button>
                        </span>
                      </td>
                      <td className={cn(td, "text-right tabular-nums text-ink-2")}>{l.click_count || 0}</td>
                      <td className={cn(td, "text-right tabular-nums text-ink-2")}>{l.unique_click_count || 0}</td>
                      <td className={cn(td, "whitespace-nowrap text-[12.5px] text-ink-3 tabular-nums")}>{l.created_date ? new Date(l.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—"}</td>
                      <td className={cn(td, "text-right whitespace-nowrap")}>
                        <div className="flex items-center justify-end gap-1">
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink" aria-label="Copy tracked URL (clicks are counted but not tied to a contact)" title="Copy tracked URL (clicks are counted but not tied to a contact)" onClick={() => copy(linkUrlFor(accountId, l.key), "Tracked URL")}>
                            <Link2 aria-hidden="true" className="!size-3.5" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-ink" aria-label={`Edit ${l.name}`} title="Edit" onClick={() => openModal("edit", l)}>
                            <Pencil aria-hidden="true" className="!size-3.5" />
                          </Button>
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-ink-3 hover:text-red-400" aria-label={`Delete ${l.name}`} title="Delete" onClick={() => remove(l)}>
                            <Trash2 aria-hidden="true" className="!size-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="border-t border-line px-5 py-2.5 text-[12px] text-ink-3">
            Use the merge tag in any email, SMS or workflow message - it becomes a personalised link for each contact.
          </p>
          <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />
        </Section>
      ) : (
        <Analyze links={links} clicks={clicks} loading={loading} />
      )}

      <FormDialog
        open={!!modal}
        onOpenChange={(o) => { if (!o) setModal(null); }}
        title={modal?.mode === "edit" ? "Edit Trigger Link" : "Add Trigger Link"}
        description="Clicks on this link are recorded on the contact and can start a workflow."
        onSubmit={save}
        submitText={saving ? "Saving…" : modal?.mode === "edit" ? "Save Changes" : "Add Trigger Link"}
        submitting={saving}
        size="sm"
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <Input
              autoFocus
              autoComplete="off"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              placeholder="e.g. Book a call"
            />
          </Field>
          <Field
            label="Destination URL"
            required
            hint={modal?.mode === "edit" ? <>The link key <code className="font-mono text-ink-2">{modal.link.key}</code> never changes, so existing messages keep working.</> : undefined}
          >
            <Input
              type="text"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              value={form.target_url}
              onChange={(e) => setForm((p) => ({ ...p, target_url: e.target.value }))}
              placeholder="https://example.com/offer"
            />
          </Field>
        </div>
      </FormDialog>
    </Page>
  );
}

function Analyze({ links, clicks, loading }) {
  const days = useMemo(() => {
    const out = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      // Local day keys on both sides: the bars were keyed by the UTC day of local midnight (the day before, east of
      // UTC) while clicks used the local day, so in IST every click landed a bar late and today's were dropped.
      out.push({ key: localDayKey(d), label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }), n: 0 });
    }
    const byKey = Object.fromEntries(out.map((d) => [d.key, d]));
    for (const c of clicks) {
      const k = localDayKey(c.clicked_at);
      if (byKey[k]) byKey[k].n += 1;
    }
    return out;
  }, [clicks]);
  const max = Math.max(1, ...days.map((d) => d.n));
  const attributed = clicks.filter((c) => c.contact_id);
  const uniquePeople = new Set(attributed.map((c) => c.contact_id)).size;
  const nameOf = Object.fromEntries(links.map((l) => [l.id, l.name]));
  const perLink = links.map((l) => ({ ...l, total: l.click_count || 0, unique: l.unique_click_count || 0 })).sort((a, b) => b.total - a.total);

  if (loading) {
    return (
      <div role="status" className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-3">
        <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading click data…
      </div>
    );
  }
  if (!links.length) {
    return (
      <Section flush>
        <EmptyState
          icon={MousePointerClick}
          title="No trigger links to analyze"
          body="Create a trigger link first - clicks will be analysed here."
        />
      </Section>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <StatGrid>
        {[["Total Clicks", links.reduce((n, l) => n + (l.click_count || 0), 0)], ["Unique Contacts Who Clicked", uniquePeople], ["Clicks Tied to a Contact", attributed.length], ["Links", links.length]].map(([label, value]) => (
          <StatCard key={label} label={label} value={value} />
        ))}
      </StatGrid>

      <Section title="Clicks per Day" description="Last 30 days. Most recent 1,000 clicks; link scanners and previews are ignored.">
        <div className="flex h-32 items-end gap-1" role="img" aria-label="Bar chart of clicks per day for the last 30 days">
          {days.map((d) => (
            <div key={d.key} className="relative flex h-full flex-1 items-end" title={`${d.label}: ${d.n} click${d.n === 1 ? "" : "s"}`}>
              <div className={cn("w-full rounded-t-sm", d.n ? "bg-primary" : "bg-surface-4")} style={{ height: `${Math.max(4, (d.n / max) * 100)}%` }} />
            </div>
          ))}
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-ink-4 tabular-nums"><span>{days[0].label}</span><span>{days[days.length - 1].label}</span></div>
      </Section>

      <div className="grid gap-3 lg:grid-cols-2">
        <Section title="By Link" flush>
          <table className="w-full text-[13px]">
            <thead className="sr-only"><tr><th>Link</th><th>Clicks</th></tr></thead>
            <tbody className="divide-y divide-line border-t border-line">
              {perLink.map((l) => (
                <tr key={l.id}>
                  <td className="h-11 px-5 text-ink">{l.name}</td>
                  <td className="h-11 px-5 text-right tabular-nums text-ink-2">{l.total} <span className="text-[12px] text-ink-3">({l.unique} unique)</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
        <Section title="Recent Clicks" flush>
          {clicks.length === 0 ? (
            <EmptyState compact icon={MousePointerClick} title="No clicks yet" body="Clicks on your trigger links appear here as they happen." className="border-t border-line" />
          ) : (
            <ul className="max-h-72 divide-y divide-line overflow-y-auto border-t border-line">
              {clicks.slice(0, 30).map((c) => (
                <li key={c.id} className="flex min-h-11 items-center justify-between gap-3 px-5 py-2 text-[13px]">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{c.contact_name || "Unknown visitor"}</span>
                    <span className="block truncate text-[12px] text-ink-3">{nameOf[c.link_id] || c.link_name}</span>
                  </span>
                  <span className="shrink-0 text-[12px] text-ink-3 tabular-nums">{new Date(c.clicked_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}
