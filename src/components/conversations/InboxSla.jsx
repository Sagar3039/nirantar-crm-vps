import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Clock, Eye, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { FormDialog, Field, fieldClass } from "@/components/app/kit";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { slaDuration } from "@/lib/inboxSla";
import { createInboxView, deleteInboxView, dismissSla, getConversationSummaries, getSlaSettings, listInboxViews } from "@/lib/inboxApi";
import { useTranslation } from "@/i18n/react";

/**
 * The inbox's SLA and saved views (GoHighLevel parity):
 *   useInboxSummaries  the server's summaries of the listed conversations (SLA clock, last manual message, last
 *                      outbound type), for the badge, the SLA / Manual Messages sorts and the filters checked here.
 *   SlaBadge           "Overdue 2h 5m" / "Due soon" / "On track" on an inbox row, with Dismiss when allowed.
 *   InboxViewsMenu     "Views": All, Followed by me, the person's saved views, Create view, Delete view.
 * Only VPS sub-accounts have them: every read that fails leaves the inbox as it was.
 */
const MAX_KEYS = 400;
const REFRESH_MS = 60_000;

/** Live status from the server's times (the server's status is right when it answered; time moves on). */
export function liveSla(sla, now = Date.now()) {
  if (!sla || sla.status === "none" || !sla.since) return null;
  const over = Date.parse(sla.overdue_at);
  const soon = Date.parse(sla.due_soon_at);
  const status = now >= over ? "overdue" : now >= soon ? "due_soon" : "on_track";
  return { ...sla, status };
}

export function useInboxSummaries(accountId, items, { enabled = true } = {}) {
  const [byId, setById] = useState(() => new Map());
  const [config, setConfig] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const run = useRef(0);
  // What to ask for: the first rows, and their newest message time (a new message changes the clock).
  const sig = useMemo(() => (items || []).slice(0, MAX_KEYS).map((r) => `${r.contact.id}@${r.last?.timestamp || 0}`).join("|"), [items]);

  useEffect(() => {
    if (!enabled || !accountId) { setConfig(null); return undefined; }
    let live = true;
    getSlaSettings(accountId).then((c) => live && setConfig(c)).catch(() => live && setConfig(null));
    return () => { live = false; };
  }, [accountId, enabled]);

  const load = useCallback(async (keys, mine) => {
    try {
      const docs = await getConversationSummaries(accountId, keys);
      if (run.current !== mine) return;
      setById((prev) => {
        const next = new Map(prev);
        for (const d of docs) next.set(d.id, { sla: d.sla || null, last_manual_at: d.last_manual_at || null, last_outbound_kind: d.last_outbound_kind || null });
        return next;
      });
    } catch {
      /* not a VPS sub-account, or offline: no SLA / manual data */
    }
  }, [accountId]);

  useEffect(() => {
    if (!enabled || !accountId || !sig) return undefined;
    const mine = ++run.current;
    const keys = sig.split("|").map((s) => s.slice(0, s.lastIndexOf("@"))).filter((k) => k && !k.startsWith("_"));
    const timer = setTimeout(() => load(keys, mine), 400);
    const every = setInterval(() => { setNow(Date.now()); load(keys, mine); }, REFRESH_MS);
    return () => { clearTimeout(timer); clearInterval(every); };
  }, [accountId, enabled, sig, load]);

  const summaryOf = useCallback((id) => byId.get(id) || null, [byId]);
  const slaOf = useCallback((id) => liveSla(byId.get(id)?.sla, now), [byId, now]);
  const dismiss = useCallback(async (id) => {
    await dismissSla(accountId, id);
    setById((prev) => {
      const next = new Map(prev);
      const cur = next.get(id);
      if (cur) next.set(id, { ...cur, sla: { status: "none", since: null, due_soon_at: null, overdue_at: null } });
      return next;
    });
  }, [accountId]);

  return { summaryOf, slaOf, dismiss, enabled: Boolean(config?.enabled), canDismiss: Boolean(config?.enabled && config?.can_dismiss), now };
}

const TONE = {
  overdue: "border-red-400/40 bg-red-500/15 text-red-300",
  due_soon: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  on_track: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300",
};

export function SlaBadge({ sla, now = Date.now(), onDismiss }) {
  const { t } = useTranslation("conversations");
  if (!sla) return null;
  const waited = slaDuration(now - Date.parse(sla.since));
  const label = sla.status === "overdue"
    ? t("inbox.sla.overdue_by", { time: slaDuration(now - Date.parse(sla.overdue_at)) })
    : sla.status === "due_soon" ? t("inbox.sla.due_soon") : t("inbox.sla.on_track");
  return (
    <span
      data-sla-badge={sla.status}
      title={t("inbox.sla.waiting", { time: waited })}
      className={cn("group/sla inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10.5px] font-medium leading-none", TONE[sla.status])}
    >
      <Clock aria-hidden="true" className="h-2.5 w-2.5" />
      {label}
      {onDismiss && (
        <button
          type="button"
          aria-label={t("inbox.sla.dismiss")}
          title={t("inbox.sla.dismiss")}
          onClick={(e) => { e.stopPropagation(); onDismiss(); }}
          className="-mr-0.5 hidden h-3.5 w-3.5 place-items-center rounded-full hover:bg-black/20 group-hover/sla:grid"
        >
          <X aria-hidden="true" className="h-2.5 w-2.5" />
        </button>
      )}
    </span>
  );
}

/** Built-in views. "followed": the conversations of contacts the person follows. */
export const FOLLOWED_VIEW_FILTERS = { match: "all", conditions: [{ type: "follower", op: "is", value: "me" }] };

export function useInboxViews(accountId, { enabled = true } = {}) {
  const [views, setViews] = useState([]);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!enabled || !accountId) return undefined;
    let live = true;
    listInboxViews(accountId).then((v) => { if (live) { setViews(v); setAvailable(true); } }).catch(() => live && setAvailable(false));
    return () => { live = false; };
  }, [accountId, enabled]);
  const create = useCallback(async (name, config) => {
    const v = await createInboxView(accountId, { name, config });
    setViews((p) => [...p, v]);
    return v;
  }, [accountId]);
  const remove = useCallback(async (id) => {
    await deleteInboxView(accountId, id);
    setViews((p) => p.filter((v) => v.id !== id));
  }, [accountId]);
  return { views, available, create, remove };
}

/**
 * "Views" next to the inbox title. value: "" (all) | "followed" | a saved view id. onSelect(id, view|null).
 * currentConfig(): what "Create view" saves (filters, sort, channel, tab, rail).
 */
export function InboxViewsMenu({ views, value, onSelect, onCreate, onDelete, currentConfig }) {
  const { t } = useTranslation("conversations");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const active = value === "followed" ? { name: t("inbox.views.followed") } : views.find((v) => v.id === value) || null;

  const save = async () => {
    const n = name.trim();
    if (!n) return;
    setSaving(true);
    try {
      const v = await onCreate(n, currentConfig());
      setCreating(false);
      setName("");
      toast.success(t("inbox.views.saved", { name: v.name }));
      onSelect(v.id, v);
    } catch (err) {
      toast.error(err?.message || t("inbox.views.save_failed"));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (v) => {
    try {
      await onDelete(v.id);
      if (value === v.id) onSelect("", null);
      toast.success(t("inbox.views.deleted", { name: v.name }));
    } catch (err) {
      toast.error(err?.message || t("inbox.views.delete_failed"));
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-inbox-views=""
            className={cn("inline-flex h-7 max-w-[9rem] items-center gap-1 rounded-md px-1.5 text-[12px] transition-colors hover:bg-surface-3 hover:text-ink", active ? "text-blue-300" : "text-ink-3")}
            aria-label={active ? t("inbox.views.current", { name: active.name }) : t("inbox.views.title")}
          >
            <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{active ? active.name : t("inbox.views.title")}</span>
            <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel className="text-[11.5px] text-ink-4">{t("inbox.views.title")}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onSelect("", null)}>
            <Check aria-hidden="true" className={cn("h-3.5 w-3.5", value ? "opacity-0" : "")} /> {t("inbox.views.all")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onSelect("followed", null)} data-view="followed">
            <Check aria-hidden="true" className={cn("h-3.5 w-3.5", value === "followed" ? "" : "opacity-0")} /> {t("inbox.views.followed")}
          </DropdownMenuItem>
          {views.length > 0 && <DropdownMenuSeparator />}
          {views.map((v) => (
            <DropdownMenuItem key={v.id} onSelect={() => onSelect(v.id, v)} className="group/view">
              <Check aria-hidden="true" className={cn("h-3.5 w-3.5", value === v.id ? "" : "opacity-0")} />
              <span className="min-w-0 flex-1 truncate">{v.name}</span>
              <button
                type="button"
                aria-label={t("inbox.views.delete", { name: v.name })}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); remove(v); }}
                className="grid h-5 w-5 place-items-center rounded text-ink-4 opacity-0 hover:text-red-300 group-hover/view:opacity-100 focus-visible:opacity-100"
              >
                <Trash2 aria-hidden="true" className="h-3 w-3" />
              </button>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreating(true)} data-create-view="">
            <Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("inbox.views.create")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <FormDialog
        open={creating}
        onOpenChange={setCreating}
        title={t("inbox.views.create")}
        description={t("inbox.views.create_hint")}
        onSubmit={save}
        submitting={saving}
        submitDisabled={!name.trim()}
        submitText={t("inbox.views.save")}
        size="sm"
      >
        <Field label={t("inbox.views.name")} required id="inbox-view-name">
          <input id="inbox-view-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={fieldClass} autoFocus />
        </Field>
      </FormDialog>
    </>
  );
}
