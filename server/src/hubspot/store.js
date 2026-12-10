/** The HubSpot connection of a sub-account (hubspot_connections): the token sealed with CREDENTIALS_KEY (lib/secretBox.js). */
import { createSecretBox } from "../lib/secretBox.js";

export const boxOf = (config) => createSecretBox(config.credentialsKey || "", { oldKeys: [config.credentialsKeyOld].filter(Boolean) });

export async function getConnection(db, accountId) {
  const { rows } = await db.query("SELECT * FROM hubspot_connections WHERE sub_account_id = $1", [accountId]);
  return rows[0] || null;
}

/** What the browser may know of it: never the token. */
export const connectionDoc = (row) => (row ? { connected: true, portal_id: row.portal_id, connected_by: row.connected_by_name || null, connected_at: row.connected_at } : { connected: false });

/** The clear token, or null when there is none or it cannot be opened with the key. */
export function openToken(box, row) {
  try {
    return row ? box.open(row.token_enc) : null;
  } catch {
    return null;
  }
}
