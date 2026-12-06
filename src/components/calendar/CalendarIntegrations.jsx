import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Calendar, Check, ChevronDown, Loader2, Link2, RefreshCw, X, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CALENDAR_PROVIDERS,
  SYNC_MODES,
  connectCalendarApiKey,
  connectOAuthCalendar,
  disconnectCalendar,
  listCalendarConnections,
  listProviderCalendars,
  syncCalendarNow,
  updateCalendarSettings
} from "@/lib/calendarSyncApi";
import { confirmAction } from "@/components/app/confirm";

const fmt = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "never");

/**
 * Calendar connections for the CRM Calendars page: Google Calendar (two-way),
 * Cal.com and Calendly (import). Synced events become regular appointments in
 * the CRM calendar, so `onSynced` just asks the page to reload them.
 */
export default function CalendarIntegrations({ accountId, onSynced, onConnections, userId }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connections, setConnections] = useState([]);
  const [configured, setConfigured] = useState({ google: true, outlook: true });
  const [calendars, setCalendars] = useState({}); // provider -> [{id,name,primary,writable}]
  const [calError, setCalError] = useState({});
  const [busy, setBusy] = useState(null); // provider id currently working
  const [keyInput, setKeyInput] = useState({});

  const load = useCallback(async () => {
    try {
      const data = await listCalendarConnections(accountId, userId);
      setConnections(data.connections || []);
      onConnections?.(data.connections || []);
      setConfigured({ google: data.configured?.google !== false, outlook: data.configured?.outlook !== false });
    } catch (err) {
      console.warn("Could not load calendar connections:", err);
    } finally {
      setLoading(false);
    }
  }, [accountId, userId]);

  // Handle the redirect back from Google (?calendar_connected= / ?calendar_error=).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const ok = p.get("calendar_connected");
    const err = p.get("calendar_error");
    if (ok || err) {
      if (ok) {
        toast.success(`Connected ${CALENDAR_PROVIDERS[ok]?.label || "calendar"} (${p.get("calendar_email") || ""})`);
        setOpen(true);
        onSynced?.();
      } else toast.error(err);
      ["calendar_connected", "calendar_email", "calendar_error", "calendar_provider"].forEach((k) => p.delete(k));
      const qs = p.toString();
      window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));
    }
    load();
  }, [load]);

  const byProvider = Object.fromEntries(connections.map((c) => [c.provider, c]));
  const connectedCount = connections.filter((c) => c.status === "connected").length;
  const needsAttention = connections.some((c) => c.status !== "connected");

  const run = async (provider, fn, okMsg) => {
    setBusy(provider);
    try {
      const r = await fn();
      if (okMsg) toast.success(okMsg(r));
      await load();
      onSynced?.();
    } catch (err) {
      toast.error(err.message || "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  const loadCalendars = async (provider) => {
    setBusy(provider);
    try {
      const r = await listProviderCalendars(accountId, provider);
      setCalendars((c) => ({ ...c, [provider]: r.calendars || [] }));
      setCalError((e) => ({ ...e, [provider]: null }));
    } catch (err) {
      setCalError((e) => ({ ...e, [provider]: err.message || "Could not load calendars" }));
    } finally {
      setBusy(null);
    }
  };

  const toggleRead = (conn, calId) => {
    const set = new Set(conn.read_calendar_ids);
    set.has(calId) ? set.delete(calId) : set.add(calId);
    run(conn.provider, () => updateCalendarSettings(accountId, conn.provider, { read_calendar_ids: [...set] }), () => "Calendars updated");
  };

  const summaryText = (r) => {
    const s = r?.results ? Object.values(r.results)[0] : r?.summary;
    if (!s || s.error) return s?.error || "Synced";
    return `Synced: ${s.created || 0} new, ${s.updated || 0} updated, ${s.cancelled || 0} cancelled`;
  };

  return (
    <div className="bg-surface-1 border border-line rounded-xl">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 px-5 py-3.5 cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0 text-left">
          <div className="w-10 h-10 rounded-lg bg-surface-3 flex items-center justify-center text-ink-3 border border-line">
            <Calendar aria-hidden="true" className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-semibold text-ink flex items-center gap-2">
              Calendar Sync
              {connectedCount > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/30">
                  <Check aria-hidden="true" className="w-3 h-3" /> {connectedCount} connected
                </span>
              )}
              {needsAttention && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/30">
                  <AlertTriangle aria-hidden="true" className="w-3 h-3" /> needs attention
                </span>
              )}
            </h4>
            <p className="text-xs text-ink-3 truncate">
              Your CRM calendar, plus Google and Outlook (two-way), Cal.com and Calendly.
            </p>
          </div>
        </div>
        {loading ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <ChevronDown aria-hidden="true" className={cn("w-4 h-4 transition-transform", open && "rotate-180")} />}
      </button>

      {open && (
        <div className="border-t border-line divide-y divide-line">
          {Object.values(CALENDAR_PROVIDERS).map((p) => {
            const conn = byProvider[p.id];
            const working = busy === p.id;
            const bad = conn && conn.status !== "connected";
            return (
              <div key={p.id} className="px-5 py-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-ink">{p.label}</span>
                      <span className="text-[10px] font-semibold text-ink-3 bg-surface-3 px-2 py-0.5 rounded-full">
                        {p.twoWay ? "Two-way" : "Import only"}
                      </span>
                      {conn && !bad && <span className="text-[10px] font-semibold text-emerald-400">Connected</span>}
                      {bad && <span className="text-[10px] font-semibold text-amber-300">{conn.status === "needs_reauth" ? "Reconnect needed" : "Sync error"}</span>}
                    </div>
                    <p className="text-xs text-ink-3 mt-0.5">
                      {conn
                        ? `${conn.email || "Account"} · last synced ${fmt(conn.last_synced_at)}`
                        : p.twoWay
                        ? "Events appear in the CRM calendar; appointments you create or edit here are written back to this calendar."
                        : "Bookings made on your page are imported and matched to contacts by email."}
                    </p>
                    {bad && conn.last_error && <p className="text-xs text-destructive mt-1">{conn.last_error}</p>}
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    {conn && (
                      <button aria-label="Sync now"
                        type="button"
                        disabled={working}
                        onClick={() => run(p.id, () => syncCalendarNow(accountId, p.id), summaryText)}
                        className="p-2 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-xl disabled:opacity-50 cursor-pointer"
                        title="Sync now"
                      >
                        <RefreshCw aria-hidden="true" className={cn("w-4 h-4", working && "animate-spin")} />
                      </button>
                    )}
                    {conn ? (
                      <button
                        type="button"
                        disabled={working}
                        onClick={async () => {
                          if (await confirmAction({ title: `Disconnect ${p.label}?`, description: "Already-synced appointments stay in the CRM but stop syncing.", confirmText: "Disconnect" }))
                            run(p.id, () => disconnectCalendar(accountId, p.id), () => `${p.label} disconnected`);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-line rounded-xl text-ink-3 hover:text-destructive hover:border-destructive/40 cursor-pointer"
                      >
                        <X aria-hidden="true" className="w-3.5 h-3.5" /> Disconnect
                      </button>
                    ) : null}
                    {(!conn || conn.status === "needs_reauth") && p.auth === "oauth" && (
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => run(p.id, () => connectOAuthCalendar(accountId, p.id))}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-primary text-white rounded-lg hover:bg-[#3b76f6] disabled:opacity-60 cursor-pointer active:scale-[0.98]"
                      >
                        {working ? <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Link2 aria-hidden="true" className="w-3.5 h-3.5" />}
                        {conn ? "Reconnect" : "Connect"}
                      </button>
                    )}
                  </div>
                </div>

                {conn?.status === "connected" && (
                  <div className="rounded-xl border border-line bg-surface-2 p-3 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                      <label className="text-[11px] font-semibold text-ink w-28 flex-shrink-0">Sync mode</label>
                      <select
                        value={conn.sync_mode}
                        disabled={working}
                        onChange={(e) => run(p.id, () => updateCalendarSettings(accountId, p.id, { sync_mode: e.target.value }), () => "Sync mode updated")}
                        className="h-8 px-2 text-xs rounded-lg border border-input bg-canvas"
                      >
                        {SYNC_MODES.map((m) => (
                          <option key={m.id} value={m.id}>{m.label}</option>
                        ))}
                      </select>
                      <span className="text-[11px] text-ink-3">{SYNC_MODES.find((m) => m.id === conn.sync_mode)?.hint}</span>
                    </div>

                    {p.twoWay && (
                      <>
                        <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={conn.push_enabled}
                            onChange={(e) => run(p.id, () => updateCalendarSettings(accountId, p.id, { push_enabled: e.target.checked }))}
                            className="rounded h-4 w-4 cursor-pointer"
                          />
                          Write CRM appointments to this calendar
                        </label>
                        <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={conn.all_day_blocks}
                            onChange={(e) => run(p.id, () => updateCalendarSettings(accountId, p.id, { all_day_blocks: e.target.checked }))}
                            className="rounded h-4 w-4 cursor-pointer"
                          />
                          All-day events block availability
                        </label>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-ink">Calendars</span>
                            <button
                              type="button"
                              disabled={working}
                              onClick={() => loadCalendars(p.id)}
                              className="text-[11px] font-semibold text-blue-400 hover:underline cursor-pointer"
                            >
                              {calendars[p.id] ? "Refresh list" : "Choose calendars"}
                            </button>
                          </div>
                          {calError[p.id] && <p className="text-[11px] text-destructive">{calError[p.id]}</p>}
                          {conn.can_list_calendars === false && !calendars[p.id] && (
                            <p className="text-[11px] text-amber-300">Reconnect to allow listing your calendars. Until then only your primary calendar syncs.</p>
                          )}
                          {(calendars[p.id] || []).map((c) => {
                            const isWrite = (conn.write_calendar_id || (c.primary ? c.id : null)) === c.id;
                            const isRead = isWrite || conn.read_calendar_ids.includes(c.id);
                            return (
                              <div key={c.id} className="flex items-center gap-2 text-xs">
                                <input
                                  type="checkbox"
                                  checked={isRead}
                                  disabled={isWrite || working}
                                  onChange={() => toggleRead(conn, c.id)}
                                  className="rounded h-4 w-4 cursor-pointer"
                                  title="Read this calendar for busy time and events"
                                />
                                <span className="truncate flex-1">{c.name}{c.primary ? " (primary)" : ""}</span>
                                {c.writable && (
                                  <label className="flex items-center gap-1 text-[11px] text-ink-3 cursor-pointer">
                                    <input
                                      type="radio"
                                      name={`write-${p.id}`}
                                      checked={isWrite}
                                      disabled={working}
                                      onChange={() => run(p.id, () => updateCalendarSettings(accountId, p.id, { write_calendar_id: c.id }), () => "Booking calendar updated")}
                                    />
                                    Bookings go here
                                  </label>
                                )}
                              </div>
                            );
                          })}
                          <p className="text-[11px] text-ink-3">
                            Checked calendars are read for events and busy time. "Bookings go here" is where new CRM appointments are written.
                          </p>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {p.auth === "key" && (!conn || conn.status === "needs_reauth") && (
                  <form
                    className="flex flex-col sm:flex-row gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(p.id, () => connectCalendarApiKey(accountId, p.id, keyInput[p.id] || ""), (r) => `Connected ${p.label}. ${summaryText(r)}`).then(() =>
                        setKeyInput((k) => ({ ...k, [p.id]: "" }))
                      );
                    }}
                  >
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={keyInput[p.id] || ""}
                      onChange={(e) => setKeyInput((k) => ({ ...k, [p.id]: e.target.value }))}
                      placeholder={p.keyLabel}
                      className="flex-1 h-9 px-3 text-xs rounded-xl border border-input bg-canvas"
                    />
                    <button
                      type="submit"
                      disabled={working || !(keyInput[p.id] || "").trim()}
                      className="h-9 px-4 text-xs font-semibold bg-primary text-white rounded-lg hover:bg-[#3b76f6] disabled:opacity-60 cursor-pointer"
                    >
                      {working ? "Connecting…" : "Connect"}
                    </button>
                    <span className="text-[11px] text-ink-3 self-center">{p.keyHelp}</span>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
