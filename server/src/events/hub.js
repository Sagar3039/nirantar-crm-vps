/**
 * Live updates: one LISTEN connection per API process, fanned out to the Server-Sent-Event streams of open browsers.
 *
 *   Postgres trigger --NOTIFY crm_outbox '<sub_account_id>'--> hub --reads new outbox rows--> SSE "change" events
 *
 * NOTIFY carries only the sub-account id (PostgreSQL folds identical payloads in one transaction, so a bulk change of
 * 79,000 contacts is one wake-up); the hub then reads the outbox rows it has not sent yet. Outbox ids are given out
 * before commit, so a lower id can become visible after a higher one: every read looks back WINDOW ids and skips the
 * ones already sent. More than MAX_BATCH new rows at once -> one "resync" event (the page reloads its list).
 * A lost LISTEN connection is re-opened, and every stream gets "resync" (changes may have been missed meanwhile).
 *
 * Events: { id: outbox id, topic, entity_type, entity_id, changed } - ids only, never field values: the browser reads
 * the record through the API, which applies the permissions.
 */
export const MAX_BATCH = 500;
const WINDOW = 1000;

export function createHub({ pool, connect, log = () => {}, debounceMs = 30 }) {
  const accounts = new Map(); // accountId -> { subs: Set, lastId, sent: Set<number>, timer, reading }
  let listener = null;
  let closed = false;
  let retryMs = 500;

  async function startListener() {
    if (closed) return;
    try {
      const client = await connect();
      client.on("notification", (msg) => { if (msg.channel === "crm_outbox") wake(msg.payload); });
      client.on("error", (err) => { log(`LISTEN connection lost: ${err.message}`); restart(client); });
      client.on("end", () => restart(client));
      await client.query("LISTEN crm_outbox");
      listener = client;
      retryMs = 500;
    } catch (err) {
      log(`LISTEN failed: ${err.message}`);
      setTimeout(startListener, retryMs);
      retryMs = Math.min(retryMs * 2, 15000);
    }
  }

  function restart(client) {
    if (listener !== client || closed) return;
    listener = null;
    client.removeAllListeners?.();
    client.end?.().catch?.(() => {});
    for (const [accountId, a] of accounts) for (const s of a.subs) s.send({ type: "resync", accountId });
    setTimeout(startListener, retryMs);
  }

  function wake(accountId) {
    const a = accounts.get(accountId);
    if (!a || a.timer) return;
    a.timer = setTimeout(() => { a.timer = null; read(accountId, a); }, debounceMs);
  }

  async function read(accountId, a) {
    if (a.reading) { a.again = true; return; }
    a.reading = true;
    try {
      const { rows } = await pool.query(
        "SELECT id, topic, entity_type, entity_id, changed FROM outbox WHERE sub_account_id = $1 AND id > $2 ORDER BY id LIMIT $3",
        [accountId, Math.max(0, a.lastId - WINDOW), MAX_BATCH + WINDOW],
      );
      const fresh = rows.filter((r) => Number(r.id) > a.startId && !a.sent.has(Number(r.id)));
      if (fresh.length > MAX_BATCH) {
        for (const s of a.subs) s.send({ type: "resync", accountId });
      } else {
        for (const r of fresh) {
          const ev = { type: "change", id: Number(r.id), topic: r.topic, entity_type: r.entity_type, entity_id: r.entity_id, changed: r.changed };
          for (const s of a.subs) s.send(ev);
        }
      }
      for (const r of rows) a.sent.add(Number(r.id));
      if (rows.length) a.lastId = Math.max(a.lastId, ...rows.map((r) => Number(r.id)));
      for (const id of a.sent) if (id <= a.lastId - WINDOW) a.sent.delete(id);
    } catch (err) {
      log(`outbox read failed: ${err.message}`);
    } finally {
      a.reading = false;
      if (a.again) { a.again = false; wake(accountId); }
    }
  }

  return {
    start: startListener,
    /**
     * Subscribe a stream. `sinceId`: the Last-Event-ID the browser reconnects with (events after it are replayed).
     * -> unsubscribe()
     */
    async subscribe(accountId, send, { sinceId = null } = {}) {
      let a = accounts.get(accountId);
      if (!a) {
        const { rows } = await pool.query("SELECT coalesce(max(id), 0)::bigint AS id FROM outbox WHERE sub_account_id = $1", [accountId]);
        a = accounts.get(accountId) || { subs: new Set(), lastId: Number(rows[0].id), startId: Number(rows[0].id), sent: new Set(), timer: null, reading: false };
        accounts.set(accountId, a);
      }
      const sub = { send };
      if (sinceId !== null && Number.isFinite(Number(sinceId))) {
        const { rows } = await pool.query(
          "SELECT id, topic, entity_type, entity_id, changed FROM outbox WHERE sub_account_id = $1 AND id > $2 AND id <= $3 ORDER BY id LIMIT $4",
          [accountId, Number(sinceId), a.lastId, MAX_BATCH + 1],
        );
        if (rows.length > MAX_BATCH) send({ type: "resync", accountId });
        else for (const r of rows) send({ type: "change", id: Number(r.id), topic: r.topic, entity_type: r.entity_type, entity_id: r.entity_id, changed: r.changed });
      }
      a.subs.add(sub);
      return () => {
        a.subs.delete(sub);
        if (!a.subs.size) {
          clearTimeout(a.timer);
          accounts.delete(accountId);
        }
      };
    },
    stats() {
      let streams = 0;
      for (const a of accounts.values()) streams += a.subs.size;
      return { accounts: accounts.size, streams, listening: Boolean(listener) };
    },
    async close() {
      closed = true;
      for (const a of accounts.values()) clearTimeout(a.timer);
      accounts.clear();
      const l = listener;
      listener = null;
      if (l) await l.end().catch(() => {});
    },
  };
}
