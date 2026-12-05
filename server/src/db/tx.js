/**
 * withTx(pool, actor, fn): runs fn(client) in one transaction with `crm.actor` set, so the outbox rows the triggers write
 * name who did it. Serialization failures / deadlocks are retried a few times.
 *
 * Row-level security (docs/vps/DB_SAFETY.md): an actor made by the API's guard() carries the sub-account the request
 * was checked for (actor[RLS_ACCOUNT], a symbol: kept by {...spread}, left out of JSON). With RLS_SESSION=on the
 * transaction also gets SET LOCAL app.sub_account_id = that sub-account, and the policies (when switched on) hide every
 * other sub-account's contacts / conversations / messages / opportunities from it.
 */
const RETRY_CODES = new Set(["40001", "40P01"]);
export const RLS_ACCOUNT = Symbol.for("crm.rlsAccount");
const rlsSession = () => String(process.env.RLS_SESSION || "").toLowerCase() === "on";

export async function withTx(pool, actor, fn, { retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('crm.actor', $1, true)", [JSON.stringify(actor || { type: "system" })]);
      if (actor?.[RLS_ACCOUNT] && rlsSession()) await client.query("SELECT set_config('app.sub_account_id', $1, true)", [String(actor[RLS_ACCOUNT])]);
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
