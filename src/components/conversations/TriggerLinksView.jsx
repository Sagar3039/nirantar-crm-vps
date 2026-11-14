import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search, Trash2, Copy, ExternalLink, Info, X, Pencil, Loader2, MousePointerClick } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { newTriggerLinkKey, normalizeTargetUrl, triggerLinkUrl } from "@/lib/functionsBaseUrl";

const PAGE_SIZE = 20;
const scoped = (coll, accountId, ...extra) => getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId), ...extra)).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })));

const copy = async (text, label) => {
  try { await navigator.clipboard.writeText(text); toast.success(`${label} copied`); } catch { toast.error("Could not copy - select it and copy manually."); }
};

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
      const [l, c] = await Promise.all([scoped("TriggerLink", accountId), scoped("TriggerLinkClick", accountId, limit(1000))]);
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
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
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
      if (modal.mode === "edit") {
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
    if (!window.confirm(`Delete “${link.name}”? Messages that already contain this link will show a “link not found” page, and workflows using it stop triggering.`)) return;
    try {
      await deleteDoc(doc(db, "TriggerLink", link.id));
      setLinks((p) => p.filter((l) => l.id !== link.id));
      toast.success("Link deleted");
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? "You don't have permission to delete trigger links." : "Could not delete the link.");
    }
  };

  return (
    <div className="flex-1 overflow-auto bg-surface-2">
      <div className="max-w-6xl mx-auto p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-foreground">Trigger Links</h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              Put these links in SMS, email and workflow messages. Each click is recorded on the contact, counted here, and can start a workflow (“Trigger link clicked”) or release a contact waiting for a click.
            </p>
          </div>
          <button type="button" onClick={() => openModal("add")} className="flex items-center gap-1.5 px-3.5 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary/90 transition-colors">
            <Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Link
          </button>
        </div>

        <div className="flex items-center gap-1 border-b border-border">
          {[{ key: "link", label: "Link" }, { key: "analyze", label: "Analyze" }].map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} className={cn("px-3 py-2 text-sm font-medium border-b-2 transition-colors", tab === t.key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>{t.label}</button>
          ))}
        </div>

        {loadError && <p className="rounded-lg bg-red-500/10 p-3 text-sm text-red-300">Couldn't load trigger links. <button type="button" className="font-semibold underline" onClick={load}>Try again</button></p>}

        {tab === "link" ? (
          <>
            <div className="flex items-center gap-2 border border-border rounded-lg px-3 py-2 bg-surface-1 w-72 focus-within:ring-2 focus-within:ring-ring">
              <Search aria-hidden="true" className="w-3.5 h-3.5 text-muted-foreground" />
              <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search" aria-label="Search trigger links" className="flex-1 text-sm outline-none bg-transparent" />
              {search && <button type="button" aria-label="Clear search" onClick={() => setSearch("")}><X aria-hidden="true" className="w-3 h-3 text-muted-foreground" /></button>}
            </div>

            <div className="border border-border rounded-xl bg-surface-1 overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-surface-1 text-xs font-semibold text-muted-foreground border-b border-border">
                  <tr>
                    <th className="text-left px-4 py-3">Name</th>
                    <th className="text-left px-4 py-3">Destination</th>
                    <th className="text-left px-4 py-3">Merge tag</th>
                    <th className="text-right px-4 py-3">Clicks</th>
                    <th className="text-right px-4 py-3">Unique</th>
                    <th className="text-left px-4 py-3">Date added</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {loading ? (
                    <tr><td colSpan={7} className="text-center py-10 text-xs text-muted-foreground"><Loader2 aria-hidden="true" className="mx-auto h-4 w-4 animate-spin" /></td></tr>
                  ) : paginated.length === 0 ? (
                    <tr><td colSpan={7} className="py-20">
                      <div className="flex flex-col items-center text-center gap-3">
                        <div className="w-12 h-12 rounded-full bg-blue-500/10 flex items-center justify-center"><Info aria-hidden="true" className="w-6 h-6 text-primary" /></div>
                        <p className="text-sm font-semibold text-foreground">{search ? "No links match your search" : "No links available"}</p>
                        {!search && <button type="button" onClick={() => openModal("add")} className="flex items-center gap-1.5 px-4 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary/90"><Plus aria-hidden="true" className="w-3.5 h-3.5" /> Add Link</button>}
                      </div>
                    </td></tr>
                  ) : paginated.map((l) => (
                    <tr key={l.id} className="hover:bg-surface-2/60">
                      <td className="px-4 py-3 font-medium text-foreground">{l.name}</td>
                      <td className="px-4 py-3 text-primary max-w-[240px] truncate">
                        <a href={l.target_url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 hover:underline" title={l.target_url}>
                          <span className="truncate">{l.target_url}</span> <ExternalLink aria-hidden="true" className="w-3 h-3 flex-shrink-0" />
                        </a>
                      </td>
                      <td className="px-4 py-3">
                        <span className="flex items-center gap-1.5">
                          <code className="text-xs bg-muted px-1.5 py-0.5 rounded">{`{{trigger_link.${l.key}}}`}</code>
                          <button type="button" aria-label="Copy merge tag" onClick={() => copy(`{{trigger_link.${l.key}}}`, "Merge tag")} className="text-muted-foreground hover:text-primary"><Copy aria-hidden="true" className="w-3.5 h-3.5" /></button>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{l.click_count || 0}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{l.unique_click_count || 0}</td>
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">{l.created_date ? new Date(l.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—"}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button aria-label="Copy tracked URL (clicks are counted but not tied to a contact)" type="button" onClick={() => copy(triggerLinkUrl(l.key), "Tracked URL")} className="p-1.5 text-muted-foreground hover:text-primary rounded-lg" title="Copy tracked URL (clicks are counted but not tied to a contact)"><Copy aria-hidden="true" className="w-3.5 h-3.5" /></button>
                        <button type="button" onClick={() => openModal("edit", l)} className="p-1.5 text-muted-foreground hover:text-primary rounded-lg" title="Edit" aria-label="Edit"><Pencil aria-hidden="true" className="w-3.5 h-3.5" /></button>
                        <button type="button" onClick={() => remove(l)} className="p-1.5 text-muted-foreground hover:text-red-400 rounded-lg" title="Delete" aria-label="Delete"><Trash2 aria-hidden="true" className="w-3.5 h-3.5" /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-border text-xs text-muted-foreground">
                <span>Use the merge tag in any email, SMS or workflow message - it becomes a personalised link for each contact.</span>
                <div className="flex items-center gap-3">
                  <span>{filtered.length === 0 ? "0 - 0 of 0" : `${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filtered.length)} of ${filtered.length}`}</span>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="px-2 py-1 border border-border rounded disabled:opacity-40 hover:bg-muted">Prev</button>
                    <span className="px-2 py-1 border border-primary/40 bg-primary/10 text-primary rounded font-semibold">{page}</span>
                    <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="px-2 py-1 border border-border rounded disabled:opacity-40 hover:bg-muted">Next</button>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          <Analyze links={links} clicks={clicks} loading={loading} />
        )}
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40]" role="dialog" aria-modal="true">
          <div className="bg-surface-1 rounded-xl w-[440px] max-w-[calc(100%-2rem)] shadow-2xl border border-border">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <h3 className="text-sm font-semibold text-foreground">{modal.mode === "edit" ? "Edit Trigger Link" : "Add Trigger Link"}</h3>
              <button type="button" aria-label="Close" onClick={() => setModal(null)}><X aria-hidden="true" className="w-4 h-4 text-muted-foreground" /></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); save(); }}>
              <div className="px-5 py-4 space-y-3">
                <div>
                  <label className="text-xs font-semibold mb-1 block" htmlFor="tl-name">Name</label>
                  <input id="tl-name" autoFocus value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. Book a call" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary" />
                </div>
                <div>
                  <label className="text-xs font-semibold mb-1 block" htmlFor="tl-url">Destination URL</label>
                  <input id="tl-url" value={form.target_url} onChange={(e) => setForm((p) => ({ ...p, target_url: e.target.value }))} placeholder="https://example.com/offer" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-primary" />
                </div>
                {modal.mode === "edit" && <p className="text-xs text-muted-foreground">The link key <code>{modal.link.key}</code> never changes, so existing messages keep working.</p>}
              </div>
              <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
                <button type="button" onClick={() => setModal(null)} className="px-3.5 py-1.5 text-sm font-medium border border-border rounded-lg hover:bg-muted">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90 disabled:opacity-50">{saving ? "Saving…" : modal.mode === "edit" ? "Save" : "Add Link"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function Analyze({ links, clicks, loading }) {
  const days = useMemo(() => {
    const out = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      out.push({ key: d.toISOString().slice(0, 10), label: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }), n: 0 });
    }
    const byKey = Object.fromEntries(out.map((d) => [d.key, d]));
    for (const c of clicks) {
      const k = new Date(c.clicked_at).toLocaleDateString("en-CA"); // local yyyy-mm-dd
      if (byKey[k]) byKey[k].n += 1;
    }
    return out;
  }, [clicks]);
  const max = Math.max(1, ...days.map((d) => d.n));
  const attributed = clicks.filter((c) => c.contact_id);
  const uniquePeople = new Set(attributed.map((c) => c.contact_id)).size;
  const nameOf = Object.fromEntries(links.map((l) => [l.id, l.name]));
  const perLink = links.map((l) => ({ ...l, total: l.click_count || 0, unique: l.unique_click_count || 0 })).sort((a, b) => b.total - a.total);

  if (loading) return <div className="py-16 text-center"><Loader2 aria-hidden="true" className="mx-auto h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (!links.length) return <div className="border border-border rounded-xl bg-surface-1 p-10 text-center text-sm text-muted-foreground">Create a trigger link first - clicks will be analysed here.</div>;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[["Total clicks", links.reduce((n, l) => n + (l.click_count || 0), 0)], ["Unique contacts who clicked", uniquePeople], ["Clicks tied to a contact", attributed.length], ["Links", links.length]].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-surface-1 p-4"><p className="text-[26px] font-semibold tabular-nums text-ink">{value}</p><p className="mt-1 text-xs text-muted-foreground">{label}</p></div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-surface-1 p-4">
        <p className="mb-3 text-sm font-semibold text-foreground">Clicks per day, last 30 days</p>
        <div className="flex h-32 items-end gap-1" role="img" aria-label="Bar chart of clicks per day for the last 30 days">
          {days.map((d) => (
            <div key={d.key} className="group relative flex-1" title={`${d.label}: ${d.n} click${d.n === 1 ? "" : "s"}`}>
              <div className={cn("w-full rounded-t", d.n ? "bg-primary" : "bg-surface-4")} style={{ height: `${Math.max(4, (d.n / max) * 100)}%` }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground"><span>{days[0].label}</span><span>{days[days.length - 1].label}</span></div>
        <p className="mt-2 text-[11px] text-muted-foreground">Most recent 1,000 clicks. Link scanners and previews are ignored.</p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-surface-1">
          <p className="border-b border-border px-4 py-3 text-sm font-semibold text-foreground">By link</p>
          <table className="w-full text-sm"><tbody className="divide-y divide-border/60">
            {perLink.map((l) => <tr key={l.id}><td className="px-4 py-2.5">{l.name}</td><td className="px-4 py-2.5 text-right tabular-nums">{l.total} <span className="text-xs text-muted-foreground">({l.unique} unique)</span></td></tr>)}
          </tbody></table>
        </div>
        <div className="rounded-xl border border-border bg-surface-1">
          <p className="border-b border-border px-4 py-3 text-sm font-semibold text-foreground">Recent clicks</p>
          {clicks.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground"><MousePointerClick aria-hidden="true" className="mx-auto mb-2 h-5 w-5 opacity-40" />No clicks yet.</p> : (
            <ul className="max-h-72 divide-y divide-border/60 overflow-y-auto">
              {clicks.slice(0, 30).map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0"><span className="block truncate font-medium">{c.contact_name || "Unknown visitor"}</span><span className="block truncate text-xs text-muted-foreground">{nameOf[c.link_id] || c.link_name}</span></span>
                  <span className="shrink-0 text-xs text-muted-foreground">{new Date(c.clicked_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
