import { useEffect, useRef, useState } from "react";
import { Bookmark, Check, ChevronDown, Plus, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { addDoc, collection, deleteDoc, doc, onSnapshot, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { FormDialog, Field, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { normalizeFilters, normalizeSort } from "./boardModel";

/**
 * Saved filters ("views") in the OpportunityView collection: { sub_account_id, agency_id, owner_uid, name, shared,
 * filters, sort, created_at }. Everyone sees their own views and the ones shared with the team.
 */
export default function SavedViews({
  accountId,
  agencyId = null,
  uid,
  canManageShared = false,
  filters,
  sort,
  activeViewId = null,
  onApply,
  onReset
}) {
  const [views, setViews] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [saving, setSaving] = useState(false);
  const reloadRef = useRef(null); // VPS: reads the list again after a save / delete

  useEffect(() => {
    if (!accountId || !uid) return undefined;
    if (accountOnVps(accountId)) {
      // the VPS answers the person's own views + the shared ones (GET .../opportunity-views); re-read after changes
      let alive = true;
      const load = () => vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/opportunity-views`)
        .then((r) => { if (alive) { setLoadError(null); setViews([...(r.views || [])].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))); } })
        .catch((err) => { if (alive) { console.warn("Saved views could not be loaded:", err?.code || err); setLoadError(err); } });
      load();
      reloadRef.current = load;
      const t = setInterval(load, 60000);
      return () => { alive = false; reloadRef.current = null; clearInterval(t); };
    }
    const coll = collection(db, "OpportunityView");
    const parts = [new Map(), new Map()];
    const emit = () => {
      const merged = new Map();
      for (const p of parts) for (const [id, v] of p) merged.set(id, v);
      setViews([...merged.values()].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
    };
    const onErr = (err) => {
      console.warn("Saved views could not be loaded:", err?.code || err);
      setLoadError(err);
    };
    const unsubs = [
      query(coll, where("sub_account_id", "==", accountId), where("owner_uid", "==", uid)),
      query(coll, where("sub_account_id", "==", accountId), where("shared", "==", true))
    ].map((q, i) =>
      onSnapshot(q, (snap) => {
        parts[i] = new Map(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
        setLoadError(null);
        emit();
      }, onErr)
    );
    return () => unsubs.forEach((u) => u());
  }, [accountId, uid]);

  const active = views.find((v) => v.id === activeViewId) || null;

  const save = async () => {
    const clean = name.trim().slice(0, 60);
    if (!clean) return;
    if (views.some((v) => v.owner_uid === uid && String(v.name || "").trim().toLowerCase() === clean.toLowerCase())) {
      toast.error(`You already have a view called "${clean}". Pick another name.`);
      return;
    }
    setSaving(true);
    try {
      const ref = accountOnVps(accountId)
        ? (await vpsRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/opportunity-views`, { body: { name: clean, shared: Boolean(shared), filters: normalizeFilters(filters), sort: normalizeSort(sort) } })).view
        : await addDoc(collection(db, "OpportunityView"), {
        sub_account_id: accountId,
        agency_id: agencyId || null,
        owner_uid: uid,
        name: clean,
        shared: Boolean(shared),
        filters: normalizeFilters(filters),
        sort: normalizeSort(sort),
        created_at: new Date().toISOString()
      });
      toast.success(shared ? `Saved "${clean}" and shared it with your team` : `Saved "${clean}"`);
      reloadRef.current?.();
      onApply?.({ id: ref.id, name: clean, filters: normalizeFilters(filters), sort: normalizeSort(sort) });
      setDialogOpen(false);
    } catch (err) {
      console.error("Could not save the view:", err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to save views here." : "Could not save the view. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (view) => {
    const ok = await confirmAction({
      title: `Delete the view "${view.name}"?`,
      description: view.shared ? "It is shared, so it disappears for your whole team. Your opportunities are not affected." : "Your opportunities are not affected.",
      confirmText: "Delete View",
      tone: "danger"
    });
    if (!ok) return;
    try {
      if (accountOnVps(accountId)) { await vpsRequest("DELETE", `/v1/accounts/${encodeURIComponent(accountId)}/opportunity-views/${encodeURIComponent(view.id)}`); reloadRef.current?.(); }
      else await deleteDoc(doc(db, "OpportunityView", view.id));
      if (view.id === activeViewId) onReset?.();
      toast.success("View deleted");
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? "Only the person who saved this view (or an admin) can delete it." : "Could not delete the view.");
    }
  };

  const mine = views.filter((v) => v.owner_uid === uid);
  const team = views.filter((v) => v.owner_uid !== uid);

  const row = (v) => (
    <DropdownMenuItem key={v.id} onClick={() => onApply?.(v)} className="group justify-between gap-2 pr-1">
      <span className="flex min-w-0 items-center gap-2">
        {v.id === activeViewId ? <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-blue-400" /> : <span className="w-3.5 shrink-0" />}
        <span className="truncate">{v.name}</span>
        {v.shared && <Users aria-label="Shared with the team" className="h-3 w-3 shrink-0 text-ink-4" />}
      </span>
      {(v.owner_uid === uid || canManageShared) && (
        <button
          type="button"
          aria-label={`Delete view ${v.name}`}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); remove(v); }}
          className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-4 opacity-60 hover:bg-red-500/10 hover:text-red-300 hover:opacity-100"
        >
          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      )}
    </DropdownMenuItem>
  );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Saved view: ${active?.name || "none"}. Open saved views`}
            className={cn(
              "inline-flex h-8 max-w-[200px] items-center gap-1.5 rounded-lg border bg-surface-1 px-2.5 text-[13px] transition-colors hover:bg-surface-3 data-[state=open]:bg-surface-3",
              active ? "border-primary/40 text-ink" : "border-line-2 text-ink-2"
            )}
          >
            <Bookmark aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
            <span className="truncate">{active?.name || "Views"}</span>
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem onClick={() => onReset?.()} className="gap-2">
            {!activeViewId ? <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" /> : <span className="w-3.5" />}
            Default view (open, newest first)
          </DropdownMenuItem>
          {loadError ? (
            <p className="px-2 py-2 text-[12px] text-ink-4">Saved views could not be loaded.</p>
          ) : (
            <>
              {mine.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <p className="eyebrow px-2 pb-1 pt-1.5">My views</p>
                  {mine.map(row)}
                </>
              )}
              {team.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <p className="eyebrow px-2 pb-1 pt-1.5">Shared with the team</p>
                  {team.map(row)}
                </>
              )}
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => { setName(""); setShared(false); setDialogOpen(true); }}
            className="gap-2"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
            Save current filters as a view…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <FormDialog
        open={dialogOpen}
        onOpenChange={(v) => { if (!saving) setDialogOpen(v); }}
        size="sm"
        title="Save View"
        description="Saves the current filters and sort order so you can come back to them in one click."
        submitText="Save View"
        submitting={saving}
        submitDisabled={!name.trim()}
        onSubmit={save}
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <input
              type="text"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. My hot deals this month"
              className={cn(fieldClass, "h-9")}
              autoFocus
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 accent-primary" />
            <span>
              Share with my team
              <span className="block text-[12px] text-ink-4">Everyone in this sub-account can use it. They still only see the opportunities they are allowed to see.</span>
            </span>
          </label>
        </div>
      </FormDialog>
    </>
  );
}
