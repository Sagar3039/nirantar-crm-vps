/**
 * Outbox worker: delivers outbox events to handlers, the VPS replacement for Firestore-triggered Cloud Functions.
 *
 *   createWorker({ pool, handlers, batchSize, maxAttempts }) -> { runOnce(), start(connect), stop() }
 *   handler: { name, topics: ["contact.*", "company.updated", ...], handle(event, tx) }
 *
 * Each batch is claimed with FOR UPDATE SKIP LOCKED (two workers never take the same event). For each event every
 * matching handler runs inside a SAVEPOINT of the batch transaction and is recorded in outbox_deliveries, so after a
 * failure only the handlers that did not run yet run again. Handlers that write to PostgreSQL through `tx` are exactly
 * once; handlers that call out (HTTP to a workflow engine, e-mail) are at least once and must be idempotent on
 * event.id. A failed event is retried with backoff (2^attempts s, at most 15 min); after maxAttempts it is parked
 * (processed_at set, last_error kept) and shows up in /metrics as dead.
 */
const matches = (patterns, topic) => patterns.some((p) => p === "*" || p === topic || (p.endsWith(".*") && topic.startsWith(p.slice(0, -1))));

/**
 * The batch claim. Oldest first by id; the partial index <table>_claim (id) WHERE processed_at IS NULL (migration
 * 999zzp_perf_outbox_claim.sql) lets it read only the undelivered rows: without it a backlog made PostgreSQL walk the
 * primary key past every delivered event (180k on production) on each poll.
 */
export const claimSql = (table) => `SELECT * FROM ${table} WHERE id IN (
           SELECT id FROM ${table} WHERE processed_at IS NULL AND available_at <= now() ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
         ORDER BY id`;

export function createWorker({ pool, handlers = [], batchSize = 100, maxAttempts = 10, log = () => {}, table = "outbox", deliveries = "outbox_deliveries", channel = "crm_outbox" }) {
  // table / deliveries / channel: the same claim-and-deliver loop for another event table (platform_events, src/platformEvents).
  for (const name of [table, deliveries, channel]) if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`createWorker: bad name ${name}`);
  let stopped = false;
  let timer = null;
  let listener = null;
  let running = null;

  async function runOnce() {
    const client = await pool.connect();
    let done = 0;
    try {
      await client.query("BEGIN");
      const { rows: events } = await client.query(claimSql(table), [batchSize]);
      for (const ev of events) {
        const { rows: deliv } = await client.query(`SELECT handler FROM ${deliveries} WHERE event_id = $1`, [ev.id]);
        const delivered = new Set(deliv.map((d) => d.handler));
        let failure = null;
        for (const h of handlers) {
          if (delivered.has(h.name) || !matches(h.topics, ev.topic)) continue;
          await client.query("SAVEPOINT handler");
          try {
            await h.handle(ev, client);
            await client.query(`INSERT INTO ${deliveries} (event_id, handler) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ev.id, h.name]);
            await client.query("RELEASE SAVEPOINT handler");
          } catch (err) {
            await client.query("ROLLBACK TO SAVEPOINT handler");
            failure = `${h.name}: ${err.message}`.slice(0, 2000);
            break;
          }
        }
        if (!failure) {
          await client.query(`UPDATE ${table} SET processed_at = now(), last_error = NULL WHERE id = $1`, [ev.id]);
        } else {
          const attempts = ev.attempts + 1;
          const dead = attempts >= maxAttempts;
          const delay = Math.min(2 ** attempts, 900);
          await client.query(
            `UPDATE ${table} SET attempts = $2, last_error = $3, available_at = now() + make_interval(secs => $4),
                    processed_at = CASE WHEN $5 THEN now() ELSE NULL END WHERE id = $1`,
            [ev.id, attempts, failure, delay, dead],
          );
          log(`event ${ev.id} ${ev.topic} failed (attempt ${attempts}${dead ? ", parked" : ""}): ${failure}`);
        }
        done += 1;
      }
      await client.query("COMMIT");
      return done;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /** Drains until empty. */
  async function drain() {
    if (running) return running;
    running = (async () => {
      try {
        while (!stopped && (await runOnce()) > 0);
      } catch (err) {
        log(`worker batch failed: ${err.message}`);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    runOnce,
    drain,
    /** LISTEN for immediate wake-ups, plus a poll every pollMs (retries that come due, missed notifications). */
    async start({ connect, pollMs = 2000 } = {}) {
      if (connect) {
        try {
          listener = await connect();
          listener.on("notification", () => drain());
          listener.on("error", (err) => log(`worker LISTEN lost: ${err.message}`));
          await listener.query(`LISTEN ${channel}`);
        } catch (err) {
          log(`worker LISTEN failed, polling only: ${err.message}`);
        }
      }
      const tick = async () => {
        await drain();
        if (!stopped) timer = setTimeout(tick, pollMs);
      };
      tick();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      if (running) await running;
      if (listener) await listener.end().catch(() => {});
    },
  };
}
