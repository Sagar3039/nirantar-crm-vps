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
import { cn } from "@/lib/utils";
import { searchStock, importStock, driveToken, importFromDrive, listCanvaDesigns, importFromCanva, disconnectSource } from "./mediaApi";
import { connectSource, pickFromDrive } from "./integrations";
import { DriveMark, CanvaMark } from "./MediaParts";
import { confirmAction } from "@/components/app/confirm";

function NotSetUp({ title, body, missing = [] }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-2 px-6 py-14 text-center">
      <Info aria-hidden="true" className="h-6 w-6 text-ink-4" />
      <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
      <p className="text-[13px] text-ink-3">{body}</p>
      {missing.length ? <p className="text-[12px] text-ink-4">Missing on the server: {missing.join(", ")} (DEPLOY.md, "Media Storage").</p> : null}
    </div>
  );
}

const reportImport = (res, what) => {
  const n = res?.files?.length || 0;
  const failed = res?.failed || [];
  if (n) toast.success(`${n} ${what}${n === 1 ? "" : "s"} added to Media Storage.`);
  if (failed.length) toast.error(`${failed.length} could not be imported: ${failed[0].error}`);
};

// ---------------------------------------------------------------------------------------------- stock --

export function StockPanel({ accountId, status, query, folder, folderLabel, canEdit, onImported }) {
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

  if (!status) return <p className="px-5 py-12 text-center text-[13px] text-ink-3">Loading…</p>;
  if (!configured) return <NotSetUp title="Stock images are not set up" body="Free stock photos come from Pexels through our server, which needs a Pexels API key. Ask the platform owner to add it." missing={status.stock?.missing} />;

  const add = async (ids) => {
    setBusy(ids.length === 1 ? ids[0] : "bulk");
    try {
      const res = await importStock(accountId, ids, folder);
      reportImport(res, "photo");
      onImported?.(res.files || []);
      setPicked(new Set());
    } catch (err) {
      toast.error(err?.message || "Could not add the photo.");
    } finally {
      setBusy(null);
    }
  };
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-ink-3">
          {query.trim() ? `Stock photos for “${query.trim()}”` : "Popular stock photos. Search above to find more."} Added photos go to {folderLabel}.
        </p>
        {canEdit && picked.size ? (
          <Button size="sm" onClick={() => add([...picked])} disabled={busy === "bulk"}>
            {busy === "bulk" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
            Add {picked.size} to My Media
          </Button>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-[13px] text-red-300">{error}</p> : null}
      {!items.length && !loading && !error ? <EmptyState compact icon={Info} title="No stock photos found" body="Try other words." /> : null}
      <ul className="columns-2 gap-3 sm:columns-3 xl:columns-4">
        {items.map((p) => {
          const on = picked.has(p.id);
          return (
            <li key={p.id} className="group relative mb-3 break-inside-avoid overflow-hidden rounded-xl border border-line bg-surface-1">
              <img src={p.thumb} alt={p.alt || `Photo by ${p.author}`} loading="lazy" className="w-full" style={{ backgroundColor: p.color || undefined, aspectRatio: p.width && p.height ? `${p.width} / ${p.height}` : undefined }} />
              {canEdit ? (
                <button type="button" aria-pressed={on} aria-label={on ? `Unselect photo by ${p.author}` : `Select photo by ${p.author}`} onClick={() => toggle(p.id)} className={cn("absolute left-2 top-2 grid h-6 w-6 place-items-center rounded-md border", on ? "border-primary bg-primary text-white" : "border-white/70 bg-black/30 text-transparent opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}>
                  <Check aria-hidden="true" className="h-4 w-4" />
                </button>
              ) : null}
              <div className="flex items-center gap-2 px-2.5 py-1.5">
                <a href={p.author_url || p.source_url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-[11.5px] text-ink-3 hover:text-ink">Photo by {p.author} on Pexels</a>
                {canEdit ? (
                  <Button size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={() => add([p.id])} disabled={Boolean(busy)}>
                    {busy === p.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
                    Add to My Media
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {loading ? <p className="flex items-center justify-center gap-2 py-4 text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Searching…</p> : null}
      {hasMore && !loading ? <Button variant="outline" size="sm" className="self-center" onClick={() => load(query, page + 1)}>Load More</Button> : null}
      <p className="text-center text-[11.5px] text-ink-4"><a href="https://www.pexels.com" target="_blank" rel="noreferrer" className="hover:text-ink-3">Photos provided by Pexels</a></p>
    </div>
  );
}

// --------------------------------------------------------------------------------- connection header --

function ConnectionBar({ icon, label, conn, onDisconnect, children }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-1 px-4 py-3">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{label}</p>
        <p className="truncate text-[12px] text-ink-3">
          {conn.status === "needs_reauth" ? "The connection expired. Connect again." : `Connected${conn.email || conn.display_name ? ` as ${conn.email || conn.display_name}` : ""}. Only you can browse it.`}
        </p>
      </div>
      {children}
      <Button variant="ghost" size="sm" onClick={onDisconnect}><Unplug aria-hidden="true" />Disconnect</Button>
    </div>
  );
}

function ConnectPrompt({ icon, title, body, onConnect, busy, canEdit }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-14 text-center">
      {icon}
      <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
      <p className="text-[13px] text-ink-3">{body}</p>
      {canEdit ? (
        <Button onClick={onConnect} disabled={busy}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
          Connect
        </Button>
      ) : <p className="text-[12.5px] text-ink-4">Viewers can't import files.</p>}
    </div>
  );
}

async function runConnect(accountId, provider, refreshStatus, setBusy) {
  setBusy(true);
  try {
    const res = await connectSource(accountId, provider);
    if (!res?.popupClosed && !res?.redirected) toast.success(`${provider === "drive" ? "Google Drive" : "Canva"} connected.`);
  } catch (err) {
    toast.error(err?.message || "The connection failed.");
  } finally {
    setBusy(false);
    await refreshStatus?.();
  }
}

async function runDisconnect(accountId, provider, refreshStatus) {
  const label = provider === "drive" ? "Google Drive" : "Canva";
  const ok = await confirmAction({ title: `Disconnect ${label}?`, description: `Files you already imported stay in Media Storage. You can connect ${label} again any time.`, confirmText: "Disconnect" });
  if (!ok) return;
  try {
    await disconnectSource(accountId, provider);
    toast.success(`${label} disconnected.`);
  } catch (err) {
    toast.error(err?.message || "Could not disconnect.");
  }
  await refreshStatus?.();
}

// ---------------------------------------------------------------------------------------------- drive --

/** Opens the Google Picker for the connected person and imports what they choose. */
export async function importWithDrivePicker({ accountId, folder, accept = "any", onImported }) {
  const tok = await driveToken(accountId);
  const docs = await pickFromDrive({ accessToken: tok.accessToken, apiKey: tok.apiKey, appId: tok.appId, accept });
  if (!docs.length) return null;
  const toastId = toast.loading(`Importing ${docs.length} file${docs.length === 1 ? "" : "s"} from Google Drive…`);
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
  const [busy, setBusy] = useState(false);
  if (!status) return <p className="px-5 py-12 text-center text-[13px] text-ink-3">Loading…</p>;
  const d = status.drive || {};
  if (!d.configured) return <NotSetUp title="Google Drive is not set up" body="Importing from Google Drive needs the Google sign-in app and a Google Picker key. Ask the platform admin to add them (Platform Settings > Media Storage Apps)." missing={d.missing} />;
  const connect = () => runConnect(accountId, "drive", refreshStatus, setBusy);
  if (!d.connected) {
    return <ConnectPrompt icon={<DriveMark className="h-8 w-8" />} title="Connect your Google Drive" body={`Choose files from your Drive and copy them into Media Storage. ${BRAND.name} can only open the files you pick.`} onConnect={connect} busy={busy} canEdit={canEdit} />;
  }
  const choose = async () => {
    setBusy(true);
    try {
      await importWithDrivePicker({ accountId, folder, accept, onImported });
    } catch (err) {
      toast.error(err?.message || "Could not import from Google Drive.");
      await refreshStatus?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 p-5">
      <ConnectionBar icon={<DriveMark className="h-6 w-6" />} label="Google Drive" conn={d} onDisconnect={() => runDisconnect(accountId, "drive", refreshStatus)}>
        {d.status === "needs_reauth" ? <Button size="sm" onClick={connect} disabled={busy}><RefreshCw aria-hidden="true" />Reconnect</Button> : null}
      </ConnectionBar>
      {d.status !== "needs_reauth" ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="max-w-md text-[13px] text-ink-3">Pick up to 20 files at a time. They are copied into {folderLabel}. Google Docs, Sheets and Slides are saved as PDF / Excel files.</p>
          {canEdit ? (
            <Button onClick={choose} disabled={busy}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <DriveMark />}
              Choose Files from Google Drive
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- canva --

export function CanvaPanel({ accountId, status, query, folder, folderLabel, canEdit, refreshStatus, onImported }) {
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

  if (!status) return <p className="px-5 py-12 text-center text-[13px] text-ink-3">Loading…</p>;
  if (!c.configured) return <NotSetUp title="Canva is not set up" body="Importing Canva designs needs a Canva Connect integration. Ask the platform admin to add it (Platform Settings > Media Storage Apps)." missing={c.missing} />;
  const connect = () => runConnect(accountId, "canva", refreshStatus, setBusy);
  if (!c.connected) {
    return <ConnectPrompt icon={<CanvaMark className="h-8 w-8" />} title="Connect your Canva account" body="Bring your Canva designs into Media Storage as PNG, JPG or PDF files." onConnect={connect} busy={busy} canEdit={canEdit} />;
  }
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const doImport = async () => {
    setBusy(true);
    const toastId = toast.loading(`Exporting ${picked.size} design${picked.size === 1 ? "" : "s"} from Canva…`);
    try {
      const res = await importFromCanva(accountId, [...picked], format, folder);
      toast.dismiss(toastId);
      reportImport(res, "design");
      onImported?.(res.files || []);
      setPicked(new Set());
    } catch (err) {
      toast.dismiss(toastId);
      toast.error(err?.message || "Could not import from Canva.");
      await refreshStatus?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 p-5">
      <ConnectionBar icon={<CanvaMark className="h-6 w-6" />} label="Canva" conn={c} onDisconnect={() => runDisconnect(accountId, "canva", refreshStatus)}>
        {c.status === "needs_reauth" ? <Button size="sm" onClick={connect} disabled={busy}><RefreshCw aria-hidden="true" />Reconnect</Button> : null}
        {ready && canEdit ? (
          <>
            <NativeSelect size="sm" aria-label="Import as" value={format} onChange={(e) => setFormat(e.target.value)} className="w-28">
              <option value="png">PNG</option>
              <option value="jpg">JPG</option>
              <option value="pdf">PDF</option>
            </NativeSelect>
            <Button size="sm" onClick={doImport} disabled={busy || !picked.size}>
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
              Import {picked.size || ""} to {folderLabel}
            </Button>
          </>
        ) : null}
      </ConnectionBar>
      {error ? <p role="alert" className="text-[13px] text-red-300">{error}</p> : null}
      {ready ? (
        <>
          {!items.length && !loading && !error ? <EmptyState compact icon={Info} title="No designs found" body={query.trim() ? "Try other words." : "Designs you make in Canva show up here."} /> : null}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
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
          {loading ? <p className="flex items-center justify-center gap-2 py-4 text-[13px] text-ink-3"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Loading designs…</p> : null}
          {next && !loading ? <Button variant="outline" size="sm" className="self-center" onClick={() => load(query, next)}>Load More</Button> : null}
        </>
      ) : null}
    </div>
  );
}
