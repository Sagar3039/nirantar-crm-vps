import { useEffect, useRef, useState } from "react";
import { Bookmark, Check, ChevronDown, Plus, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { vpsRequest } from "@/lib/vpsRecords";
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
import { useTranslation } from "@/i18n/react";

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
  const { t } = useTranslation("pipeline");
  const [views, setViews] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [saving, setSaving] = useState(false);
  const reloadRef = useRef(null); // VPS: reads the list again after a save / delete

  useEffect(() => {
    if (!accountId || !uid) return undefined;
    {
      // the VPS answers the person's own views + the shared ones (GET .../opportunity-views); re-read after changes
      let alive = true;
      const load = () => vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/opportunity-views`)
        .then((r) => { if (alive) { setLoadError(null); setViews([...(r.views || [])].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))); } })
        .catch((err) => { if (alive) { console.warn("Saved views could not be loaded:", err?.code || err); setLoadError(err); } });
      load();
      reloadRef.current = load;
      const timer = setInterval(load, 60000);
      return () => { alive = false; reloadRef.current = null; clearInterval(timer); };
    }
  }, [accountId, uid]);

  const active = views.find((v) => v.id === activeViewId) || null;

  const save = async () => {
    const clean = name.trim().slice(0, 60);
    if (!clean) return;
    if (views.some((v) => v.owner_uid === uid && String(v.name || "").trim().toLowerCase() === clean.toLowerCase())) {
      toast.error(t("board.views.duplicate", { name: clean }));
      return;
    }
    setSaving(true);
    try {
      const ref = (await vpsRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/opportunity-views`, { body: { name: clean, shared: Boolean(shared), filters: normalizeFilters(filters), sort: normalizeSort(sort) } })).view;
      toast.success(shared ? t("board.views.saved_shared", { name: clean }) : t("board.views.saved", { name: clean }));
      reloadRef.current?.();
      onApply?.({ id: ref.id, name: clean, filters: normalizeFilters(filters), sort: normalizeSort(sort) });
      setDialogOpen(false);
    } catch (err) {
      console.error("Could not save the view:", err);
      toast.error(err?.code === "permission-denied" ? t("board.views.no_save_permission") : t("board.views.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (view) => {
    const ok = await confirmAction({
      title: t("board.views.delete_title", { name: view.name }),
      description: view.shared ? t("board.views.delete_body_shared") : t("board.views.delete_body"),
      confirmText: t("board.views.delete_confirm"),
      tone: "danger"
    });
    if (!ok) return;
    try {
      await vpsRequest("DELETE", `/v1/accounts/${encodeURIComponent(accountId)}/opportunity-views/${encodeURIComponent(view.id)}`);
      reloadRef.current?.();
      if (view.id === activeViewId) onReset?.();
      toast.success(t("board.views.deleted"));
    } catch (err) {
      toast.error(err?.code === "permission-denied" ? t("board.views.no_delete_permission") : t("board.views.delete_failed"));
    }
  };

  const mine = views.filter((v) => v.owner_uid === uid);
  const team = views.filter((v) => v.owner_uid !== uid);

  const row = (v) => (
    <DropdownMenuItem key={v.id} onClick={() => onApply?.(v)} className="group justify-between gap-2 pr-1">
      <span className="flex min-w-0 items-center gap-2">
        {v.id === activeViewId ? <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-blue-400" /> : <span className="w-3.5 shrink-0" />}
        <span className="truncate">{v.name}</span>
        {v.shared && <Users aria-label={t("board.views.shared_label")} className="h-3 w-3 shrink-0 text-ink-4" />}
      </span>
      {(v.owner_uid === uid || canManageShared) && (
        <button
          type="button"
          aria-label={t("board.views.delete_label", { name: v.name })}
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
            aria-label={t("board.views.button", { name: active?.name || t("board.views.none") })}
            className={cn(
              "inline-flex h-8 max-w-[200px] items-center gap-1.5 rounded-lg border bg-surface-1 px-2.5 text-[13px] transition-colors hover:bg-surface-3 data-[state=open]:bg-surface-3",
              active ? "border-primary/40 text-ink" : "border-line-2 text-ink-2"
            )}
          >
            <Bookmark aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
            <span className="truncate">{active?.name || t("board.views.views")}</span>
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem onClick={() => onReset?.()} className="gap-2">
            {!activeViewId ? <Check aria-hidden="true" className="h-3.5 w-3.5 text-blue-400" /> : <span className="w-3.5" />}
            {t("board.views.default")}
          </DropdownMenuItem>
          {loadError ? (
            <p className="px-2 py-2 text-[12px] text-ink-4">{t("board.views.load_failed")}</p>
          ) : (
            <>
              {mine.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <p className="eyebrow px-2 pb-1 pt-1.5">{t("board.views.mine")}</p>
                  {mine.map(row)}
                </>
              )}
              {team.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <p className="eyebrow px-2 pb-1 pt-1.5">{t("board.views.team")}</p>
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
            {t("board.views.save_current")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <FormDialog
        open={dialogOpen}
        onOpenChange={(v) => { if (!saving) setDialogOpen(v); }}
        size="sm"
        title={t("board.views.dialog_title")}
        description={t("board.views.dialog_body")}
        submitText={t("board.views.dialog_title")}
        submitting={saving}
        submitDisabled={!name.trim()}
        onSubmit={save}
      >
        <div className="space-y-4">
          <Field label={t("board.views.name")} required>
            <input
              type="text"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("board.views.name_placeholder")}
              className={cn(fieldClass, "h-9")}
              autoFocus
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 accent-primary" />
            <span>
              {t("board.views.share")}
              <span className="block text-[12px] text-ink-4">{t("board.views.share_hint")}</span>
            </span>
          </label>
        </div>
      </FormDialog>
    </>
  );
}
