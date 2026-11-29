/**
 * Content Security Policy reports (docs/vps/SECURITY.md finding 7 follow-up). Caddy sends the staff app with a
 * Content-Security-Policy-Report-Only header (deploy/vps/caddy/Caddyfile); browsers POST what the policy WOULD have
 * blocked here. Nothing is blocked yet: the reports show which origins / inline code the app really needs before the
 * policy is enforced.
 *
 *   POST /v1/public/csp-report   (no sign-in; the per-IP limit of /v1/public) legacy `application/csp-report`
 *                                ({ "csp-report": {...} }) and Reporting API `application/reports+json` ([{ type,
 *                                body }]) -> 204. Stored folded: one row per directive + blocked origin + page path +
 *                                script file, with a count (table csp_reports, 994_csp_reports.sql). Query strings,
 *                                fragments and URL paths of blocked resources are dropped (no personal data kept).
 *   GET  /v1/admin/csp-reports   (platform admins) the most frequent ones.
 */
import { createHash } from "node:crypto";
import { checkActiveUser, isPlatformAdmin } from "../auth/permissions.js";

export const CSP_LIMITS = Object.freeze({ bodyBytes: 32 * 1024, perRequest: 20, maxRows: 5000 });

const str = (v, n = 300) => (v === undefined || v === null ? "" : String(v).slice(0, n));

/** A blocked URI as the browser reports it -> its origin, or the keyword ('inline', 'eval', 'data', ...). */
export function blockedOrigin(raw) {
  const v = str(raw, 2000).trim();
  if (!v) return "";
  if (/^(inline|eval|wasm-eval|trusted-types-sink|trusted-types-policy|self)$/i.test(v)) return v.toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(v);
  if (scheme && !/^https?$|^wss?$/i.test(scheme[1])) return `${scheme[1].toLowerCase()}:`;
  try { return new URL(v).origin; } catch { return v.replace(/[?#].*$/, "").slice(0, 200); }
}

/** A page URL -> its path only (no origin, query or fragment); ids in the path are folded to ":id". */
export function pagePath(raw) {
  const v = str(raw, 2000);
  if (!v) return "";
  let path = v;
  try { path = new URL(v).pathname; } catch { path = v.replace(/[?#].*$/, ""); }
  return path.split("/").map((seg) => (/^[A-Za-z0-9_-]{16,}$/.test(seg) || /^\d+$/.test(seg) ? ":id" : seg)).join("/").slice(0, 200);
}

/** One report body (legacy or Reporting API shape) -> a stored row's fields, or null. */
function one(r) {
  if (!r || typeof r !== "object") return null;
  const directive = str(r["effective-directive"] || r.effectiveDirective || r["violated-directive"] || r.violatedDirective, 80).split(" ")[0];
  if (!directive) return null;
  return {
    directive,
    blocked: blockedOrigin(r["blocked-uri"] ?? r.blockedURL ?? r.blockedUri),
    document: pagePath(r["document-uri"] ?? r.documentURL ?? r.documentUri),
    source: blockedOrigin(r["source-file"] ?? r.sourceFile) || "",
    disposition: str(r.disposition, 20) || "report",
    sample: str(r["script-sample"] ?? r.sample, 80),
  };
}

/** The request body -> up to CSP_LIMITS.perRequest reports. Pure. */
export function parseCspReports(body) {
  let b = body;
  if (Buffer.isBuffer(b)) b = b.toString("utf8");
  if (typeof b === "string") {
    try { b = JSON.parse(b); } catch { return []; }
  }
  const list = Array.isArray(b) ? b.filter((x) => !x?.type || x.type === "csp-violation").map((x) => x?.body) : [b?.["csp-report"] ?? b];
  return list.map(one).filter(Boolean).slice(0, CSP_LIMITS.perRequest);
}

const keyOf = (r) => createHash("sha256").update([r.directive, r.blocked, r.document, r.source].join("\n")).digest("hex").slice(0, 40);

/** Folds reports into csp_reports. New kinds stop being added past CSP_LIMITS.maxRows (counts of known ones go on). */
export async function storeCspReports(pool, reports, { maxRows = CSP_LIMITS.maxRows } = {}) {
  if (!reports.length) return 0;
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM csp_reports");
  const full = rows[0].n >= maxRows;
  let n = 0;
  for (const r of reports) {
    const sql = full
      ? "UPDATE csp_reports SET count = count + 1, last_seen = now() WHERE key = $1"
      : `INSERT INTO csp_reports (key, directive, blocked, document_path, source, disposition, sample) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (key) DO UPDATE SET count = csp_reports.count + 1, last_seen = now()`;
    const res = await pool.query(sql, full ? [keyOf(r)] : [keyOf(r), r.directive, r.blocked, r.document, r.source, r.disposition, r.sample || null]);
    n += res.rowCount;
  }
  return n;
}

export function cspPublicRoutes(app, { pool, log = () => {} }) {
  app.register(async (scope) => {
    // Browsers send these types; parse them as text and read the JSON ourselves (one bad report never throws).
    scope.removeContentTypeParser("application/json");
    for (const type of ["application/csp-report", "application/reports+json", "application/json"]) {
      scope.addContentTypeParser(type, { parseAs: "string", bodyLimit: CSP_LIMITS.bodyBytes }, (req, body, done) => done(null, body));
    }
    scope.post("/v1/public/csp-report", { bodyLimit: CSP_LIMITS.bodyBytes }, async (req, reply) => {
      const reports = parseCspReports(req.body);
      if (reports.length) await storeCspReports(pool, reports).catch((err) => log(`csp reports not stored: ${err.message}`));
      return reply.code(204).send();
    });
  });
}

export function cspAdminRoutes(api, { pool, identity, HttpError }) {
  api.get("/admin/csp-reports", async (req) => {
    const { profile } = await identity.loadAccess(req.uid, "-");
    const active = checkActiveUser(req.token, profile);
    if (!active.ok) throw new HttpError(active.status, active.code, active.message);
    if (!isPlatformAdmin(profile)) throw new HttpError(403, "permission-denied", "Only platform admins can see CSP reports.");
    const { rows } = await pool.query("SELECT directive, blocked, document_path, source, disposition, sample, count, first_seen, last_seen FROM csp_reports ORDER BY count DESC, last_seen DESC LIMIT 200");
    return { reports: rows };
  });
}
