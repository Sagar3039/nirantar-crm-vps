/**
 * withTx(pool, actor, fn): runs fn(client) in one transaction with `crm.actor` set, so the outbox rows the triggers write
 * name who did it. Serialization failures / deadlocks are retried a few times.
 */
const RETRY_CODES = new Set(["40001", "40P01"]);

export async function withTx(pool, actor, fn, { retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('crm.actor', $1, true)", [JSON.stringify(actor || { type: "system" })]);
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (attempt < retries && RETRY_CODES.has(err.code)) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}
