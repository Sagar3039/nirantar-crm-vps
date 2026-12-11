/**
 * The other sources of the library's source menu: Stock images (Pexels, through the server), Google Drive (Picker)
 * and Canva (designs). Each shows a "not set up" panel when the server has no key for it, a Connect step when the
 * person has not connected their own account yet, and imports into the folder that is open in My Media.
 */
import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Info, Loader2, Plus, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect } from "@/components/app/kit";
import { Skeleton, SkeletonCards, SkeletonGroup } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { searchStock, importStock, driveToken, importFromDrive, listCanvaDesigns, importFromCanva, disconnectSource } from "./mediaApi";
import { connectSource, pickFromDrive } from "./integrations";
import { DriveMark, CanvaMark } from "./MediaParts";
import { confirmAction } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";
import { useAuth } from "@/lib/AuthContext";
import { t as tr } from "@/i18n";

/** Columns of the pictures; their placeholders use the same ones. */
const PHOTOS = "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4";
const DESIGNS = "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5";

function NotSetUp({ which, body, missing = [] }) {
  const { t } = useTranslation("marketing");
  const { user } = useAuth();
  const admin = user?.isPlatformAdmin === true; // the only one who can add what is missing
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-2 px-6 py-14 text-center">
      <Info aria-hidden="true" className="h-6 w-6 text-ink-4" />
      <h3 className="text-[14px] font-semibold text-ink">{admin ? t(`media.setup.${which}.title`) : t("media.setup.notYet.title")}</h3>
      <p className="text-[13px] text-ink-3">{admin ? body : t(`media.setup.notYet.${which}`)}</p>
      {admin && missing.length ? <p className="text-[12px] text-ink-4">{t("media.sourcesUi.missing", { list: missing.join(", ") })}</p> : null}
    </div>
  );
}

const reportImport = (res, what) => {
  const n = res?.files?.length || 0;
  const failed = res?.failed || [];
  if (n) toast.success(tr(`marketing:media.sourcesUi.added.${what}`, { count: n }));
  if (failed.length) toast.error(tr("marketing:media.sourcesUi.someFailed", { count: failed.length, error: failed[0].error }));
};

// ---------------------------------------------------------------------------------------------- stock --

export function StockPanel({ accountId, status, query, folder, folderLabel, canEdit, onImported }) {
  const { t } = useTranslation("marketing");
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState(new Set());
  const [busy, setBusy] = useState(null);
  const configured = Boolean(status?.stock?.configured);
  const seq = useRef(0);

  const load = useCallback(async (q, p) => {
    const mine = ++seq.current;
    setLoading(true);
    setError("");
    try {
      const res = await searchStock(accountId, { query: q, page: p });
      if (mine !== seq.current) return;
      setItems((prev) => (p === 1 ? res.items : [...prev, ...res.items]));
      setHasMore(Boolean(res.hasMore));
      setPage(p);
    } catch (err) {
      if (mine === seq.current) setError(err?.message || "Stock search failed.");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (!configured) return undefined;
    const t = setTimeout(() => { setPicked(new Set()); load(query, 1); }, 400);
    return () => clearTimeout(t);
  }, [configured, query, load]);

  if (!status) return <div className="p-5"><SkeletonCards count={8} media lines={1} grid={PHOTOS} label={t("common:status.loading")} /></div>;
  if (!configured) return <NotSetUp which="stock" body={t("media.sourcesUi.stockBody")} missing={status.stock?.missing} />;

  const add = async (ids) => {
    setBusy(ids.length === 1 ? ids[0] : "bulk");
    try {
      const res = await importStock(accountId, ids, folder);
      reportImport(res, "photo");
      onImported?.(res.files || []);
      setPicked(new Set());
    } catch (err) {
      toast.error(err?.message || t("media.sourcesUi.addFailed"));
    } finally {
      setBusy(null);
    }
  };
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-ink-3">
          {query.trim() ? t("media.sourcesUi.stockFor", { q: query.trim(), folder: folderLabel }) : t("media.sourcesUi.stockPopular", { folder: folderLabel })}
        </p>
        {canEdit && picked.size ? (
          <Button size="sm" onClick={() => add([...picked])} disabled={busy === "bulk"}>
            {busy === "bulk" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
            {t("media.sourcesUi.addPicked", { count: picked.size })}
          </Button>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-[13px] text-red-300">{error}</p> : null}
      {!items.length && !loading && !error ? <EmptyState compact icon={Info} title={t("media.sourcesUi.noStock")} body={t("media.sourcesUi.tryOther")} /> : null}
      <ul className="columns-2 gap-3 sm:columns-3 xl:columns-4">
        {items.map((p) => {
          const on = picked.has(p.id);
          return (
            <li key={p.id} className="group relative mb-3 break-inside-avoid overflow-hidden rounded-xl border border-line bg-surface-1">
              <img src={p.thumb} alt={p.alt || t("media.sourcesUi.photoBy", { author: p.author })} loading="lazy" className="w-full" style={{ backgroundColor: p.color || undefined, aspectRatio: p.width && p.height ? `${p.width} / ${p.height}` : undefined }} />
              {canEdit ? (
                <button type="button" aria-pressed={on} aria-label={on ? t("media.sourcesUi.unselectPhoto", { author: p.author }) : t("media.sourcesUi.selectPhoto", { author: p.author })} onClick={() => toggle(p.id)} className={cn("absolute left-2 top-2 grid h-6 w-6 place-items-center rounded-md border", on ? "border-primary bg-primary text-white" : "border-white/70 bg-black/30 text-transparent opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}>
                  <Check aria-hidden="true" className="h-4 w-4" />
                </button>
              ) : null}
              <div className="flex items-center gap-2 px-2.5 py-1.5">
                <a href={p.author_url || p.source_url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-[11.5px] text-ink-3 hover:text-ink">{t("media.details.photoBy", { author: p.author, provider: "Pexels" })}</a>
                {canEdit ? (
                  <Button size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={() => add([p.id])} disabled={Boolean(busy)}>
                    {busy === p.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
                    {t("media.sourcesUi.addOne")}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {loading && !items.length ? <SkeletonCards count={8} media lines={1} grid={PHOTOS} label={t("media.sourcesUi.searching")} /> : null}
      {loading && items.length ? <p className="flex items-center justify-center gap-2 py-4 text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{t("media.sourcesUi.searching")}</p> : null}
      {hasMore && !loading ? <Button variant="outline" size="sm" className="self-center" onClick={() => load(query, page + 1)}>{t("common:actions.load_more")}</Button> : null}
      <p className="text-center text-[11.5px] text-ink-4"><a href="https://www.pexels.com" target="_blank" rel="noreferrer" className="hover:text-ink-3">{t("media.sourcesUi.pexels")}</a></p>
    </div>
  );
}

// --------------------------------------------------------------------------------- connection header --

function ConnectionBar({ icon, label, conn, onDisconnect, children }) {
  const { t } = useTranslation("marketing");
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-1 px-4 py-3">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{label}</p>
        <p className="truncate text-[12px] text-ink-3">
          {conn.status === "needs_reauth" ? t("media.sourcesUi.expired") : conn.email || conn.display_name ? t("media.sourcesUi.connectedAs", { who: conn.email || conn.display_name }) : t("media.sourcesUi.connected")}
        </p>
      </div>
      {children}
      <Button variant="ghost" size="sm" onClick={onDisconnect}><Unplug aria-hidden="true" />{t("media.sourcesUi.disconnect")}</Button>
    </div>
  );
}

function ConnectPrompt({ icon, title, body, onConnect, busy, canEdit }) {
  const { t } = useTranslation("marketing");
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-14 text-center">
      {icon}
      <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
      <p className="text-[13px] text-ink-3">{body}</p>
      {canEdit ? (
        <Button onClick={onConnect} disabled={busy}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
          {t("media.sourcesUi.connect")}
        </Button>
      ) : <p className="text-[12.5px] text-ink-4">{t("media.sourcesUi.viewerImport")}</p>}
    </div>
  );
}

async function runConnect(accountId, provider, refreshStatus, setBusy) {
  setBusy(true);
  try {
    const res = await connectSource(accountId, provider);
    if (!res?.popupClosed && !res?.redirected) toast.success(tr("marketing:media.sourcesUi.connectedToast", { name: provider === "drive" ? "Google Drive" : "Canva" }));
  } catch (err) {
    toast.error(err?.message || tr("marketing:media.toasts.connectFailed"));
  } finally {
    setBusy(false);
    await refreshStatus?.();
  }
}

async function runDisconnect(accountId, provider, refreshStatus) {
  const label = provider === "drive" ? "Google Drive" : "Canva";
  const ok = await confirmAction({ title: tr("marketing:media.sourcesUi.disconnectTitle", { name: label }), description: tr("marketing:media.sourcesUi.disconnectBody", { name: label }), confirmText: tr("marketing:media.sourcesUi.disconnect") });
  if (!ok) return;
  try {
    await disconnectSource(accountId, provider);
    toast.success(tr("marketing:media.sourcesUi.disconnected", { name: label }));
  } catch (err) {
    toast.error(err?.message || tr("marketing:media.sourcesUi.disconnectFailed"));
  }
  await refreshStatus?.();
}

// ---------------------------------------------------------------------------------------------- drive --

/** Opens the Google Picker for the connected person and imports what they choose. */
export async function importWithDrivePicker({ accountId, folder, accept = "any", onImported }) {
  const tok = await driveToken(accountId);
  const docs = await pickFromDrive({ accessToken: tok.accessToken, apiKey: tok.apiKey, appId: tok.appId, accept });
  if (!docs.length) return null;
  const toastId = toast.loading(tr("marketing:media.sourcesUi.importingDrive", { count: docs.length }));
  try {
    const res = await importFromDrive(accountId, docs.map((d) => d.id), folder);
    toast.dismiss(toastId);
    reportImport(res, "file");
    onImported?.(res.files || []);
    return res;
  } catch (err) {
    toast.dismiss(toastId);
    throw err;
  }
}

export function DrivePanel({ accountId, status, folder, folderLabel, accept, canEdit, refreshStatus, onImported }) {
  const { t } = useTranslation("marketing");
  const [busy, setBusy] = useState(false);
  if (!status) {
    return (
      <SkeletonGroup label={t("common:status.loading")} className="flex flex-col items-center gap-3 px-6 py-14">
        <Skeleton className="h-8 w-8 rounded-lg" />
        <Skeleton className="h-3.5 w-48" />
        <Skeleton className="h-2.5 w-72 max-w-full opacity-60" />
        <Skeleton className="mt-1 h-9 w-32 rounded-lg" />
      </SkeletonGroup>
    );
  }
  const d = status.drive || {};
  if (!d.configured) return <NotSetUp which="drive" body={t("media.sourcesUi.driveBody")} missing={d.missing} />;
  const connect = () => runConnect(accountId, "drive", refreshStatus, setBusy);
  if (!d.connected) {
    return <ConnectPrompt icon={<DriveMark className="h-8 w-8" />} title={t("media.sourcesUi.driveConnectTitle")} body={t("media.sourcesUi.driveConnectBody", { brand: BRAND.name })} onConnect={connect} busy={busy} canEdit={canEdit} />;
  }
  const choose = async () => {
    setBusy(true);
    try {
      await importWithDrivePicker({ accountId, folder, accept, onImported });
    } catch (err) {
      toast.error(err?.message || t("media.toasts.driveFailed"));
      await refreshStatus?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 p-5">
      <ConnectionBar icon={<DriveMark className="h-6 w-6" />} label="Google Drive" /* i18n-ignore */ conn={d} onDisconnect={() => runDisconnect(accountId, "drive", refreshStatus)}>
        {d.status === "needs_reauth" ? <Button size="sm" onClick={connect} disabled={busy}><RefreshCw aria-hidden="true" />{t("media.sourcesUi.reconnect")}</Button> : null}
      </ConnectionBar>
      {d.status !== "needs_reauth" ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="max-w-md text-[13px] text-ink-3">{t("media.sourcesUi.drivePick", { folder: folderLabel })}</p>
          {canEdit ? (
            <Button onClick={choose} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <DriveMark />}
              {t("media.sourcesUi.chooseDrive")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- canva --

export function CanvaPanel({ accountId, status, query, folder, folderLabel, canEdit, refreshStatus, onImported }) {
  const { t } = useTranslation("marketing");
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState(new Set());
  const [format, setFormat] = useState("png");
  const c = status?.canva || {};
  const ready = Boolean(c.configured && c.connected && c.status !== "needs_reauth");
  const seq = useRef(0);

  const load = useCallback(async (q, continuation = "") => {
    const mine = ++seq.current;
    setLoading(true);
    setError("");
    try {
      const res = await listCanvaDesigns(accountId, { query: q, continuation });
      if (mine !== seq.current) return;
      setItems((prev) => (continuation ? [...prev, ...res.items] : res.items));
      setNext(res.continuation || null);
    } catch (err) {
      if (mine === seq.current) setError(err?.message || "Could not load your Canva designs.");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (!ready) return undefined;
    const t = setTimeout(() => { setPicked(new Set()); load(query); }, 400);
    return () => clearTimeout(t);
  }, [ready, query, load]);

  if (!status) return <div className="p-5"><SkeletonCards count={10} media lines={1} grid={DESIGNS} label={t("common:status.loading")} /></div>;
  if (!c.configured) return <NotSetUp which="canva" body={t("media.sourcesUi.canvaBody")} missing={c.missing} />;
  const connect = () => runConnect(accountId, "canva", refreshStatus, setBusy);
  if (!c.connected) {
    return <ConnectPrompt icon={<CanvaMark className="h-8 w-8" />} title={t("media.sourcesUi.canvaConnectTitle")} body={t("media.sourcesUi.canvaConnectBody")} onConnect={connect} busy={busy} canEdit={canEdit} />;
  }
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const doImport = async () => {
    setBusy(true);
    const toastId = toast.loading(t("media.sourcesUi.exportingCanva", { count: picked.size }));
    try {
      const res = await importFromCanva(accountId, [...picked], format, folder);
      toast.dismiss(toastId);
      reportImport(res, "design");
      onImported?.(res.files || []);
      setPicked(new Set());
    } catch (err) {
      toast.dismiss(toastId);
      toast.error(err?.message || t("media.sourcesUi.canvaFailed"));
      await refreshStatus?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 p-5">
      <ConnectionBar icon={<CanvaMark className="h-6 w-6" />} label="Canva" /* i18n-ignore */ conn={c} onDisconnect={() => runDisconnect(accountId, "canva", refreshStatus)}>
        {c.status === "needs_reauth" ? <Button size="sm" onClick={connect} disabled={busy}><RefreshCw aria-hidden="true" />{t("media.sourcesUi.reconnect")}</Button> : null}
        {ready && canEdit ? (
          <>
            <NativeSelect size="sm" aria-label={t("media.sourcesUi.importAs")} value={format} onChange={(e) => setFormat(e.target.value)} className="w-28">
              <option value="png">PNG</option>
              <option value="jpg">JPG</option>
              <option value="pdf">PDF</option>
            </NativeSelect>
            <Button size="sm" onClick={doImport} disabled={busy || !picked.size}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
              {picked.size ? t("media.sourcesUi.importPicked", { count: picked.size, folder: folderLabel }) : t("media.sourcesUi.importTo", { folder: folderLabel })}
            </Button>
          </>
        ) : null}
      </ConnectionBar>
      {error ? <p role="alert" className="text-[13px] text-red-300">{error}</p> : null}
      {ready ? (
        <>
          {!items.length && !loading && !error ? <EmptyState compact icon={Info} title={t("media.sourcesUi.noDesigns")} body={query.trim() ? t("media.sourcesUi.tryOther") : t("media.sourcesUi.designsHere")} /> : null}
          <ul className={DESIGNS}>
            {items.map((d) => {
              const on = picked.has(d.id);
              return (
                <li key={d.id}>
                  <button type="button" aria-pressed={on} onClick={() => canEdit && toggle(d.id)} className={cn("block w-full overflow-hidden rounded-xl border text-left transition-colors", on ? "border-primary ring-2 ring-primary/30" : "border-line hover:border-line-2")}>
                    <span className="block aspect-[4/3] overflow-hidden bg-surface-2">{d.thumb ? <img src={d.thumb} alt="" loading="lazy" className="h-full w-full object-cover" /> : null}</span>
                    <span className="block truncate px-2.5 py-2 text-[12.5px] font-medium text-ink">{d.title}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {loading && !items.length ? <SkeletonCards count={10} media lines={1} grid={DESIGNS} label={t("media.sourcesUi.loadingDesigns")} /> : null}
          {loading && items.length ? <p className="flex items-center justify-center gap-2 py-4 text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{t("media.sourcesUi.loadingDesigns")}</p> : null}
          {next && !loading ? <Button variant="outline" size="sm" className="self-center" onClick={() => load(query, next)}>{t("common:actions.load_more")}</Button> : null}
        </>
      ) : null}
    </div>
  );
}
