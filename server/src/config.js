/** Settings from the environment (see server/.env.example). Nothing secret has a default. */
const num = (v, d) => (v === undefined || v === "" ? d : Number(v));
const bool = (v, d = false) => (v === undefined || v === "" ? d : ["1", "true", "yes", "on"].includes(String(v).toLowerCase()));
const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);

export function loadConfig(env = process.env) {
  return {
    port: num(env.PORT, 8080),
    host: env.HOST || "0.0.0.0",
    databaseUrl: env.DATABASE_URL || "",
    pgPoolMax: num(env.PG_POOL_MAX, 20),
    // Browser origins allowed to call the API (the Vite app's hosts).
    corsOrigins: list(env.CORS_ORIGINS),
    // Firebase project whose ID tokens are accepted (identity provider during the migration). Read-only use.
    firebaseProjectId: env.FIREBASE_PROJECT_ID || "",
    // No Google credentials: tokens are checked with Google's public keys, tenancy is read from PostgreSQL (DECISIONS.md #8).
    // How long a profile / sub-account / lock read is reused (a changed role applies after at most this long).
    profileTtlMs: num(env.PROFILE_TTL_MS, 30000),
    // "Only assigned data" also limits contacts (Firebase applies it to opportunities only; see DESIGN.md).
    restrictAssignedContacts: bool(env.RESTRICT_ASSIGNED_CONTACTS, false),
    logLevel: env.LOG_LEVEL || "info",
    // Signs the 60-second SSE stream tickets (any long random string; rotating it only drops open streams).
    streamSecret: env.STREAM_SECRET || "",
    // Optional bearer token for /metrics (Caddy also keeps /metrics off the public site).
    metricsToken: env.METRICS_TOKEN || "",
    // Public origin + prefix of this API (inbound workflow webhook URLs), e.g. https://srv2214325.hstgr.cloud/api
    publicApiUrl: env.PUBLIC_API_URL || "",
    // Conversations / Twilio: AES-256-GCM key for stored Twilio secrets (32 bytes, hex or base64), the previous key
    // during a rotation, and the public base URL Twilio calls (webhook signatures are checked against it).
    credentialsKey: env.CREDENTIALS_KEY || "",
    credentialsKeyOld: env.CREDENTIALS_KEY_OLD || "",
    publicBaseUrl: env.PUBLIC_BASE_URL || "",
    fileOrigins: list(env.FILE_ORIGINS),
    // Phone System: may the API change Twilio (point numbers / TwiML apps at PUBLIC_BASE_URL, buy / release numbers,
    // create API keys and subaccounts)? Off unless TWILIO_WRITES=on, and never in staging (it holds real credentials).
    twilioWrites: bool(env.TWILIO_WRITES, false) && String(env.NODE_ENV || "").toLowerCase() !== "staging",
    // Per-IP limit (per API process) on the anonymous public routes (src/lib/httpSecurity.js).
    publicIpLimitPerMinute: num(env.PUBLIC_IP_LIMIT_PER_MINUTE, 300),
  };
}
