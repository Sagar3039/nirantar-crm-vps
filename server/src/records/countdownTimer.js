/**
 * Public countdown timer embed on the VPS (functions/src/tracking.js countdownTimer): the same small page for an
 * <iframe>, reading the CountdownTimer record from account_records instead of Firestore.
 *
 *   GET /v1/public/countdown-timers/:id      text/html (no sign-in; per-IP limited as every /v1/public/ route)
 *
 * "fixed" timers count down to one shared deadline; "evergreen" timers start when a visitor first sees them and last
 * `duration_minutes` (remembered in the visitor's browser, same storage key as the Cloud Function). Only the title,
 * the deadline and the expiry link are shown. The page may be framed by any site (it is made to be embedded); its
 * one inline script runs under a per-response nonce.
 */
import { randomBytes } from "node:crypto";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** The normalized http(s) URL, or "" (javascript:, data:, junk). */
export function safeHttpUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}

/** The client config of a timer record (also what the tests check). */
export function timerConfig(timer) {
  return {
    type: timer.type === "evergreen" ? "evergreen" : "fixed",
    end: Number.isFinite(Date.parse(timer.endDate)) ? new Date(Date.parse(timer.endDate)).toISOString() : null,
    minutes: Math.min(Math.max(Number(timer.duration_minutes) || 60, 1), 60 * 24 * 90),
    redirect: safeHttpUrl(timer.redirectUrl),
    id: String(timer.id),
  };
}

export function timerPage(timer, nonce) {
  const cfg = JSON.stringify(timerConfig(timer)).replace(/</g, "\\u003c");
  const dark = timer.theme !== "light";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(timer.title)}</title>
<style>html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:${dark ? "#0f172a" : "#ffffff"};color:${dark ? "#f8fafc" : "#0f172a"}}
.w{text-align:center;padding:8px}.t{font-size:13px;opacity:.8;margin-bottom:6px}.r{display:flex;gap:10px;justify-content:center}
.c{min-width:56px}.n{font-size:32px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1}.l{font-size:10px;text-transform:uppercase;letter-spacing:.08em;opacity:.7;margin-top:4px}
a{color:inherit;font-weight:600}</style></head>
<body><div class="w"><div class="t">${esc(timer.title)}</div><div class="r" id="r" aria-live="off"></div></div>
<script nonce="${nonce}">(function(){var C=${cfg};var end;
if(C.type==="evergreen"){var k="nrt_"+C.id;var s=null;try{s=localStorage.getItem(k)}catch(e){}
if(!s){s=String(Date.now()+C.minutes*60000);try{localStorage.setItem(k,s)}catch(e){}}end=Number(s)}else{end=C.end?Date.parse(C.end):NaN}
var r=document.getElementById("r");
function cell(n,l){return '<div class="c"><div class="n">'+String(n).padStart(2,"0")+'</div><div class="l">'+l+'</div></div>'}
function ended(){r.innerHTML="";var d=document.createElement("div");d.appendChild(document.createTextNode("Offer ended"));
if(C.redirect){d.appendChild(document.createTextNode(" - "));var a=document.createElement("a");a.href=C.redirect;a.target="_top";a.textContent="continue";d.appendChild(a)}r.appendChild(d)}
function tick(){if(!isFinite(end)){r.textContent="Timer is not configured.";return}
var ms=end-Date.now();if(ms<=0){clearInterval(h);ended();
if(C.redirect){try{window.top.location.href=C.redirect}catch(e){}}return}
var d=Math.floor(ms/864e5),hh=Math.floor(ms%864e5/36e5),m=Math.floor(ms%36e5/6e4),sec=Math.floor(ms%6e4/1e3);
r.innerHTML=cell(d,"days")+cell(hh,"hrs")+cell(m,"min")+cell(sec,"sec")}
var h=setInterval(tick,1000);tick()})();</script></body></html>`;
}

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;color:#0f172a}
main{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:32px;max-width:420px;width:calc(100% - 32px);text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#475569;line-height:1.5;margin:8px 0}</style></head><body><main>${body}</main></body></html>`;
}

const csp = (nonce) => `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors *`;

export function countdownTimerPublicRoutes(app, { pool, log = () => {} }) {
  app.get("/v1/public/countdown-timers/:id", async (req, reply) => {
    const id = String(req.params.id || "");
    const nonce = randomBytes(16).toString("base64");
    reply.header("content-security-policy", csp(nonce)).header("x-content-type-options", "nosniff").type("text/html; charset=utf-8");
    try {
      const row = ID_RE.test(id) ? (await pool.query("SELECT id, doc FROM account_records WHERE collection = 'CountdownTimer' AND id = $1", [id])).rows[0] : null;
      const doc = row?.doc || null;
      if (!doc || (doc.status && doc.status !== "active")) {
        return reply.code(404).header("cache-control", "no-store").send(page("Timer not found", "<h1>Timer not found</h1><p>This countdown timer is not available.</p>"));
      }
      return reply.code(200).header("cache-control", "public, max-age=60").send(timerPage({ ...doc, id: row.id }, nonce));
    } catch (err) {
      log(`[countdown-timer] ${id}: ${err.message}`);
      return reply.code(500).header("cache-control", "no-store").send(page("Something went wrong", "<h1>Something went wrong</h1>"));
    }
  });
}
