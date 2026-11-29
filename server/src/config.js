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
    // Service-account JSON path for READ-ONLY Firestore reads of Users / SubAccount / TenantLock (role: Cloud Datastore Viewer).
    googleCredentials: env.GOOGLE_APPLICATION_CREDENTIALS || "",
    // How long a Users / SubAccount read is reused (a changed role applies after at most this long).
    profileTtlMs: num(env.PROFILE_TTL_MS, 30000),
    // "Only assigned data" also limits contacts (Firebase applies it to opportunities only; see DESIGN.md).
    restrictAssignedContacts: bool(env.RESTRICT_ASSIGNED_CONTACTS, false),
    logLevel: env.LOG_LEVEL || "info",
    // Signs the 60-second SSE stream tickets (any long random string; rotating it only drops open streams).
    streamSecret: env.STREAM_SECRET || "",
    // Optional bearer token for /metrics (Caddy also keeps /metrics off the public site).
    metricsToken: env.METRICS_TOKEN || "",
  };
}
