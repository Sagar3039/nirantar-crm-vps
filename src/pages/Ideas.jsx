import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronUp, Plus, Lightbulb, Trash2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Page, PageHeader, PageTabs, Section, StatusPill, EmptyState, Toolbar, SearchInput, Segmented,
  NativeSelect, FormDialog, Field,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { ideasApi } from "@/lib/agencyApi";

const STATUS = {
  open: { label: "Open", tone: "neutral" },
  planned: { label: "Planned", tone: "blue" },
  in_progress: { label: "In Progress", tone: "amber" },
  done: { label: "Done", tone: "green" },
  declined: { label: "Declined", tone: "red" },
};
const titleCase = (s) => String(s || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Feature requests: every user can suggest and vote; platform admins set the status. Stored in `Idea` via the `ideas` callable. */
export default function Ideas() {
  const { user } = useAuth();
  const isAdmin = Boolean(user?.isPlatformAdmin);
  const [items, setItems] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState("all");
  const [sort, setSort] = useState("top");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: "", body: "", category: "general" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await ideasApi("list", { sort });
      setItems(res.items || []);
      setCategories(res.categories || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [sort]);

  useEffect(() => { load(); }, [load]);

  const replace = (idea) => setItems((prev) => prev.map((i) => (i.id === idea.id ? idea : i)));

  const toggleVote = async (idea) => {
    setBusyId(idea.id);
    try {
      const res = await ideasApi(idea.voted ? "unvote" : "vote", { ideaId: idea.id });
      replace(res.idea);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const setStatus = async (idea, status) => {
    try {
      const res = await ideasApi("set_status", { ideaId: idea.id, status });
      replace(res.idea);
      toast.success(`Marked "${idea.title}" as ${STATUS[status]?.label || status}.`);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const remove = async (idea) => {
    const ok = await confirmAction({
      title: `Delete "${idea.title}"?`,
      description: "The idea and its votes are removed for everyone. This cannot be undone.",
      confirmText: "Delete Idea",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await ideasApi("delete", { ideaId: idea.id });
      setItems((prev) => prev.filter((i) => i.id !== idea.id));
    } catch (err) {
      toast.error(err.message);
    }
  };

  const submit = async () => {
    setSaving(true);
    try {
      const res = await ideasApi("create", form);
      setItems((prev) => [res.idea, ...prev]);
      setForm({ title: "", body: "", category: "general" });
      setOpen(false);
      toast.success("Idea submitted. Your vote is counted.");
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const counts = useMemo(() => {
    const c = { all: items.length, mine: items.filter((i) => i.mine).length };
    for (const s of Object.keys(STATUS)) c[s] = items.filter((i) => i.status === s).length;
    return c;
  }, [items]);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return items
      .filter((i) => tab === "all" || (tab === "mine" ? i.mine : i.status === tab))
      .filter((i) => !needle || `${i.title} ${i.body}`.toLowerCase().includes(needle));
  }, [items, tab, search]);

  const tabs = [
    { key: "all", label: "All", count: counts.all },
    { key: "open", label: "Open", count: counts.open },
    { key: "planned", label: "Planned", count: counts.planned },
    { key: "in_progress", label: "In Progress", count: counts.in_progress },
    { key: "done", label: "Done", count: counts.done },
    { key: "mine", label: "Mine", count: counts.mine },
  ];

  return (
    <Page width="narrow">
      <PageHeader
        title="Ideas"
        description="Suggest features and vote on what gets built next. One vote per person per idea."
        actions={<Button size="sm" onClick={() => setOpen(true)}><Plus aria-hidden="true" /> Submit Idea</Button>}
      >
        <PageTabs items={tabs} value={tab} onChange={setTab} />
      </PageHeader>

      <Section flush>
        <Toolbar className="border-b border-line px-5 py-3">
          <SearchInput value={search} onChange={setSearch} placeholder="Search ideas…" size="sm" className="w-full sm:w-64" />
          <Segmented
            className="ml-auto"
            aria-label="Sort ideas"
            items={[{ key: "top", label: "Top" }, { key: "new", label: "Newest" }]}
            value={sort}
            onChange={setSort}
          />
        </Toolbar>
        {loading ? (
          <div className="divide-y divide-line" aria-busy="true">
            {[0, 1, 2].map((i) => <div key={i} className="flex h-16 items-center px-5"><div className="h-3 w-64 animate-pulse rounded bg-surface-3" /></div>)}
          </div>
        ) : error ? (
          <EmptyState icon={Lightbulb} title="Could not load ideas" body={`${error} Refresh the page to try again.`} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Lightbulb}
            title={items.length === 0 ? "No ideas yet" : "No ideas match"}
            body={items.length === 0 ? "Be the first to suggest a feature." : "Try another tab or search term."}
            action={items.length === 0 ? <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Plus aria-hidden="true" /> Submit Idea</Button> : null}
          />
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((idea) => {
              const st = STATUS[idea.status] || STATUS.open;
              return (
                <li key={idea.id} className="flex items-start gap-4 px-5 py-3">
                  <button
                    type="button"
                    onClick={() => toggleVote(idea)}
                    disabled={busyId === idea.id}
                    aria-pressed={Boolean(idea.voted)}
                    aria-label={`${idea.voted ? "Remove your vote for" : "Vote for"} ${idea.title}, ${idea.votes} votes`}
                    className={`flex w-12 flex-shrink-0 flex-col items-center rounded-lg border py-1.5 transition-colors ${idea.voted ? "border-primary/60 bg-primary/10 text-blue-300" : "border-line bg-surface-2 text-ink-3 hover:border-line-2 hover:text-ink"}`}
                  >
                    {busyId === idea.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ChevronUp className="h-4 w-4" aria-hidden="true" />}
                    <span className="text-[12px] font-semibold tabular-nums">{idea.votes}</span>
                  </button>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[13.5px] font-medium text-ink">{idea.title}</h3>
                    {idea.body && <p className="mt-0.5 whitespace-pre-line text-[12.5px] text-ink-2">{idea.body}</p>}
                    <p className="mt-1 text-[12px] text-ink-3">
                      {titleCase(idea.category)} · {idea.created_by_name ? `Suggested by ${idea.created_by_name}` : "Suggested"}
                      {idea.created_at ? ` · ${new Date(idea.created_at).toLocaleDateString()}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-shrink-0 items-center gap-1.5">
                    {isAdmin ? (
                      <>
                        <label htmlFor={`idea-status-${idea.id}`} className="sr-only">Status of {idea.title}</label>
                        <NativeSelect id={`idea-status-${idea.id}`} size="sm" value={idea.status} onChange={(e) => setStatus(idea, e.target.value)}>
                          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                        </NativeSelect>
                      </>
                    ) : (
                      <StatusPill tone={st.tone}>{st.label}</StatusPill>
                    )}
                    {(isAdmin || idea.mine) && (
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-ink-4 hover:text-red-300" aria-label={`Delete ${idea.title}`} onClick={() => remove(idea)}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="Submit Idea"
        description="Describe the problem it solves. Others can vote on it."
        submitText="Submit Idea"
        submitting={saving}
        submitDisabled={form.title.trim().length < 4}
        onSubmit={submit}
      >
        <div className="space-y-4">
          <Field label="Title" required hint="4 to 120 characters.">
            <Input value={form.title} maxLength={120} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="e.g. Bulk edit opportunities" />
          </Field>
          <Field label="Category">
            <NativeSelect value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}>
              {(categories.length ? categories : ["general"]).map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Description">
            <Textarea rows={5} maxLength={2000} value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} placeholder="What would you use it for?" />
          </Field>
        </div>
      </FormDialog>
    </Page>
  );
}
