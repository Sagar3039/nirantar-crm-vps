/** VPS stand-in for functions/src/lib/appUrls.js: the app's origins come from the environment (APP_ORIGIN, PUBLIC_BASE_URL, CORS_ORIGINS). */
"use strict";
const list = (v) => String(v || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
const envOf = (env) => env || require("./runtime.cjs").rt.env || process.env;
const projectId = (env) => envOf(env).FIREBASE_PROJECT_ID || "nirantarcrm";
const configuredAppOrigins = (env) => { const e = envOf(env); return [...new Set([...list(e.APP_ORIGIN), ...list(e.PUBLIC_BASE_URL), ...list(e.CORS_ORIGINS)])]; };
const appOrigin = (env) => configuredAppOrigins(env)[0] || "";
/** The app's own web origins (where OAuth callbacks may send the browser back). */
const ownWebOrigins = (env) => configuredAppOrigins(env);
module.exports = { projectId, configuredAppOrigins, appOrigin, ownWebOrigins };
