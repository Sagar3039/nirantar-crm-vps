/**
 * Which backend new sub-accounts live on, and the safety net that keeps every sub-account on the VPS
 * (docs/vps/FIRESTORE_LEFTOVERS.md "New sub-accounts are born on the VPS").
 *
 *   backendDefaults(db)              -> { defaultBackend, since, all, pgAccounts, bornAccounts } (backend_config 'default')
 *   putOnVps(db, id, { born })       adds the id to pg_accounts (and born_accounts) in the caller's transaction; a no-op
 *                                    when pg_accounts holds "*"; the row is locked so parallel creates never lose an id
 *   openAlert / resolveAlert         sub_account_backend_alerts rows (status page "N sub-account(s) not on the VPS")
 *   sweepOffVps(pool, { log })       worker sweep (every 10 minutes):
 *                                      - a VPS-born id missing from pg_accounts is put back at once (it never had
 *                                        Firestore data, so nothing can be lost);
 *                                      - any other sub_accounts row (e.g. loaded by a tenancy reload after somebody
 *                                        created it on Firebase) that is not in pg_accounts raises an alert: its data
 *                                        may be in Firestore, so the cutover (deploy/vps/cutover.sh) stays a person's
 *                                        decision; browsers of its agency adopt it automatically when it is empty
 *                                        (POST /v1/callables/adoptSubAccount, which can read Firestore with the
 *                                        person's own token; the server cannot);
 *                                      - alerts of ids that are on the VPS now (or gone) are resolved.
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export async function backendDefaults(db, { lock = false } = {}) {
  const { rows } = await db.query(
    `SELECT pg_accounts, born_accounts, default_backend, default_backend_since FROM backend_config WHERE id = 'default' ${lock ? "FOR UPDATE" : ""}`,
  );
  const r = rows[0] || {};
  const pgAccounts = (r.pg_accounts || []).map(String);
  return {
    defaultBackend: r.default_backend === "firestore" ? "firestore" : "postgres",
    since: r.default_backend_since ? new Date(r.default_backend_since).toISOString() : null,
    all: pgAccounts.includes("*"),
    pgAccounts,
    bornAccounts: (r.born_accounts || []).map(String),
  };
}

/** In the caller's transaction: the sub-account is served from PostgreSQL from now on. -> { added } */
export async function putOnVps(db, id, { born = false, by = "createSubAccount" } = {}) {
  if (!ID.test(String(id))) throw new Error("invalid sub-account id");
  await db.query("INSERT INTO backend_config (id) VALUES ('default') ON CONFLICT (id) DO NOTHING");
  const cfg = await backendDefaults(db, { lock: true });
  const inList = cfg.all || cfg.pgAccounts.includes(id);
  const addBorn = born && !cfg.bornAccounts.includes(id);
  if (inList && !addBorn) return { added: false };
  await db.query(
    `UPDATE backend_config
        SET pg_accounts = CASE WHEN '*' = ANY (pg_accounts) OR $1 = ANY (pg_accounts) THEN pg_accounts ELSE array_append(pg_accounts, $1) END,
            born_accounts = CASE WHEN $2 AND NOT ($1 = ANY (born_accounts)) THEN array_append(born_accounts, $1) ELSE born_accounts END,
            updated_at = now(), updated_by = $3, note = $4
      WHERE id = 'default'`,
    [id, born, by, `${by}: ${id} on the VPS`],
  );
  await resolveAlert(db, id, born ? "on_vps" : "adopted");
  return { added: !inList };
}

export async function openAlert(db, { id, agencyId = null, name = null, reason, detail = {} }) {
  await db.query(
    `INSERT INTO sub_account_backend_alerts (sub_account_id, agency_id, name, reason, detail) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (sub_account_id) DO UPDATE SET agency_id = EXCLUDED.agency_id, name = EXCLUDED.name, reason = EXCLUDED.reason,
       detail = EXCLUDED.detail, last_seen_at = now(), resolved_at = NULL, resolution = NULL`,
    [id, agencyId, name, reason, JSON.stringify(detail || {})],
  );
}

export async function resolveAlert(db, id, resolution) {
  await db.query("UPDATE sub_account_backend_alerts SET resolved_at = now(), resolution = $2 WHERE sub_account_id = $1 AND resolved_at IS NULL", [id, resolution]);
}

/** Open alerts, oldest first (status page). */
export async function openAlerts(db, limit = 50) {
  const { rows } = await db.query(
    "SELECT sub_account_id, agency_id, name, reason, first_seen_at, last_seen_at FROM sub_account_backend_alerts WHERE resolved_at IS NULL ORDER BY first_seen_at LIMIT $1",
    [limit],
  );
  return rows.map((r) => ({ id: r.sub_account_id, agencyId: r.agency_id, name: r.name, reason: r.reason, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at }));
}

/** The safety net (see the header). -> { readded: [ids], alerted: [ids], resolved: n } */
export async function sweepOffVps(pool, { log = () => {} } = {}) {
  const client = await pool.connect();
  const out = { readded: [], alerted: [], resolved: 0 };
  try {
    await client.query("BEGIN");
    const cfg = await backendDefaults(client, { lock: true });
    if (cfg.defaultBackend === "firestore") { await client.query("COMMIT"); return out; } // rolled back on purpose: nothing to enforce
    if (!cfg.all) {
      const on = new Set(cfg.pgAccounts);
      const { rows: born } = await client.query("SELECT id FROM sub_accounts WHERE id = ANY ($1::text[]) AND coalesce(lifecycle_status, 'active') NOT IN ('pending_deletion', 'purged')", [cfg.bornAccounts]);
      for (const r of born) {
        if (on.has(r.id)) continue;
        await putOnVps(client, r.id, { born: true, by: "off-vps sweep" });
        out.readded.push(r.id);
        log(`off-vps sweep: ${r.id} was created on the VPS but missing from pg_accounts; put back`);
      }
      const { rows: off } = await client.query(
        `SELECT id, agency_id, name, created_at FROM sub_accounts
          WHERE NOT (id = ANY ($1::text[])) AND coalesce(lifecycle_status, 'active') NOT IN ('pending_deletion', 'purged')
          ORDER BY created_at NULLS LAST LIMIT 500`,
        [cfg.pgAccounts],
      );
      for (const r of off) {
        // legacy = created before new sub-accounts were born on the VPS (left on Firebase on purpose, e.g. test
        // agencies): listed, but not a "problem" on the status page / health check.
        const legacy = Boolean(r.created_at && cfg.since && new Date(r.created_at) < new Date(cfg.since));
        await openAlert(client, { id: r.id, agencyId: r.agency_id, name: r.name, reason: "not_in_pg_accounts", detail: { created_at: r.created_at, legacy } });
        out.alerted.push(r.id);
      }
      if (off.length) log(`off-vps sweep: ${off.length} sub-account(s) not on the VPS: ${off.map((r) => r.id).join(", ")}`);
    }
    const { rows: open } = await client.query(
      `SELECT a.sub_account_id AS id, a.reason, s.id AS sid, s.lifecycle_status
         FROM sub_account_backend_alerts a LEFT JOIN sub_accounts s ON s.id = a.sub_account_id
        WHERE a.resolved_at IS NULL`,
    );
    const on = new Set(cfg.pgAccounts);
    for (const a of open) {
      let resolution = null;
      if (cfg.all || on.has(a.id)) resolution = "on_vps";
      else if (a.sid && ["pending_deletion", "purged"].includes(a.lifecycle_status)) resolution = "gone";
      else if (!a.sid && a.reason === "not_in_pg_accounts") resolution = "gone";
      if (!resolution) continue;
      await resolveAlert(client, a.id, resolution);
      out.resolved += 1;
    }
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
