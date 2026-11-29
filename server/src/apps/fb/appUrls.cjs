/** VPS stand-in for functions/src/lib/appUrls.js: the app's origins come from the environment (APP_ORIGIN, PUBLIC_BASE_URL, CORS_ORIGINS). */
"use strict";
const list = (v) => String(v || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
const projectId = (env = process.env) => env.FIREBASE_PROJECT_ID || "nirantarcrm";
const configuredAppOrigins = (env = process.env) => [...new Set([...list(env.APP_ORIGIN), ...list(env.PUBLIC_BASE_URL), ...list(env.CORS_ORIGINS)])];
const appOrigin = (env = process.env) => configuredAppOrigins(env)[0] || "";
module.exports = { projectId, configuredAppOrigins, appOrigin };
