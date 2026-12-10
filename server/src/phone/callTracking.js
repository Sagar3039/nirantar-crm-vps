/**
 * Call tracking (GoHighLevel "number pools" / tracking numbers): where a phone call came from.
 *
 *   A number of the sub-account can have a name, a source and a campaign: calls to it count under that source in the call
 *   report, and a new contact made by such a call gets that source.
 *   A number pool is a set of numbers for a website: the snippet (call-tracking script) shows each visitor one number of
 *   the pool in place of the number written on the page, so a call to it is matched to that visit (source, campaign,
 *   keyword, landing page).
 *
 * Signed in (admins change, everyone with the phone system sees):
 *   GET    /v1/accounts/:a/phone/tracking                       { numbers, pools }
 *   PATCH  /v1/accounts/:a/phone/tracking/numbers               { phone_number, name, source, campaign }
 *   POST   /v1/accounts/:a/phone/tracking/pools                 { name, swap_number, domains, numbers }
 *   PATCH, DELETE /v1/accounts/:a/phone/tracking/pools/:id
 * Public (the website snippet):
 *   GET  /v1/public/call-tracking/:id/script.js
 *   POST /v1/public/call-tracking/:id { session, visit }        { number } (null = keep the number on the page)
 *
 * A pool number is given to a new visitor when nobody has had it for half an hour; when all are in use the page keeps its
 * own number. Numbers the sub-account no longer owns are never shown. Nothing is bought here.
 */
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { hit, clientIp } from "../lib/rateLimit.js";
import { InputError } from "../lib/contactModel.js";
import { digitsOf, tailOf } from "../conversations/model.js";

const VIEW = { module: "conversations", action: "view" };
const ADMIN = { module: "conversations", action: "edit", admin: true };
const SYSTEM = { type: "system", id: "call_tracking", name: "Call tracking", source: "system" };
const LEASE = "30 minutes"; // a visitor who is still on the site renews it
const MATCH = "24 hours"; // a call counts for the visit that last had the number this long
const MAX_POOLS = 20;
const POOL_ID = /^[a-z0-9]{20}$/;
const SESSION = /^[A-Za-z0-9_-]{8,64}$/;

const text = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

/** "https://www.Example.com/x" -> "example.com". */
export function cleanDomain(v) {
  const s = text(v, 300).toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:?#].*$/, "").replace(/^www\./, "");
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(s) ? s : "";
}

export function originAllowed(origin, domains) {
  let host;
  try { host = new URL(String(origin || "")).hostname.toLowerCase(); } catch { return false; }
  return (domains || []).some((d) => host === d || host.endsWith(`.${d}`));
}

/** What the page says about the visit -> { source, medium, campaign, keyword, landing_page, referrer } (short, no query strings). */
export function cleanVisit(v = {}) {
  const page = text(v?.landing_page, 300).replace(/[?#].*$/, "");
  return {
    source: text(v?.source, 80), medium: text(v?.medium, 80), campaign: text(v?.campaign, 120), keyword: text(v?.keyword, 120),
    landing_page: /^https?:\/\//i.test(page) ? page : "", referrer: cleanDomain(v?.referrer),
  };
}

/** The numbers this sub-account owns: [{ digits (last 10), phone_number }]. */
async function ownNumbers(db, accountId) {
  const { rows } = await db.query("SELECT phone_number, is_default FROM phone_number_assignments WHERE sub_account_id = $1 AND (assigned OR is_default) ORDER BY is_default DESC, phone_number", [accountId]);
  return rows.map((r) => ({ digits: tailOf(r.phone_number), phone_number: r.phone_number, is_default: r.is_default }));
}

/**
 * The tracking of a call to `to`: { source, campaign, keyword, landing_page, referrer, pool_id? } or null when the number
 * has no source. A pool number takes the visit it was last shown to.
 */
export async function trackingFor(db, accountId, to) {
  const digits = tailOf(to);
  if (!accountId || digits.length < 7) return null;
  const { rows: [l] } = await db.query("SELECT source, campaign, pool_id FROM phone_number_labels WHERE sub_account_id = $1 AND digits = $2", [accountId, digits]);
  if (!l) return null;
  const visit = l.pool_id ? (await db.query(`SELECT visit FROM call_pool_leases WHERE pool_id = $1 AND digits = $2 AND sub_account_id = $3 AND seen_at > now() - interval '${MATCH}'`, [l.pool_id, digits, accountId])).rows[0]?.visit : null;
  const out = { source: visit?.source || l.source, campaign: visit?.campaign || l.campaign, medium: visit?.medium || "", keyword: visit?.keyword || "", landing_page: visit?.landing_page || "", referrer: visit?.referrer || "", ...(l.pool_id ? { pool_id: l.pool_id } : {}) };
  return Object.entries(out).some(([k, v]) => v && k !== "pool_id") ? out : null;
}

/** Gives a visitor a number of the pool (or renews theirs) -> the number, or null when none is free. */
export async function leaseNumber(pool, p, session, visit) {
  return withTx(pool, SYSTEM, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`call_pool:${p.id}`]);
    const owned = new Map((await ownNumbers(db, p.sub_account_id)).map((n) => [n.digits, n.phone_number]));
    const { rows } = await db.query(
      `SELECT n.digits, l.session, l.seen_at, (l.seen_at IS NULL OR l.seen_at < now() - interval '${LEASE}') AS free
         FROM phone_number_labels n LEFT JOIN call_pool_leases l ON l.pool_id = n.pool_id AND l.digits = n.digits
        WHERE n.sub_account_id = $1 AND n.pool_id = $2 ORDER BY l.seen_at NULLS FIRST, n.digits`, [p.sub_account_id, p.id]);
    const mine = rows.filter((r) => owned.has(r.digits));
    const pick = mine.find((r) => r.session === session) || mine.find((r) => r.free);
    if (!pick) return null;
    await db.query(
      `INSERT INTO call_pool_leases (pool_id, digits, sub_account_id, session, visit) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (pool_id, digits) DO UPDATE SET session = EXCLUDED.session, visit = EXCLUDED.visit, seen_at = now(),
         leased_at = CASE WHEN call_pool_leases.session = EXCLUDED.session THEN call_pool_leases.leased_at ELSE now() END`,
      [p.id, pick.digits, p.sub_account_id, session, JSON.stringify(visit)]);
    return owned.get(pick.digits);
  });
}

/* ---- settings ------------------------------------------------------------------------------------------------- */

const poolView = (p, numbers) => ({ id: p.id, name: p.name, swap_number: p.swap_number, domains: p.domains, active: p.active, numbers });

export function callTrackingRoutes(api, { pool, HttpError, guard, publicBase = "" }) {
  async function view(accountId) {
    const [own, labels, pools] = await Promise.all([
      ownNumbers(pool, accountId),
      pool.query("SELECT * FROM phone_number_labels WHERE sub_account_id = $1", [accountId]).then((r) => new Map(r.rows.map((x) => [x.digits, x]))),
      pool.query("SELECT * FROM call_number_pools WHERE sub_account_id = $1 ORDER BY created_at, id", [accountId]).then((r) => r.rows),
    ]);
    const numbers = own.map((n) => ({ phone_number: n.phone_number, is_default: n.is_default, name: labels.get(n.digits)?.name || "", source: labels.get(n.digits)?.source || "", campaign: labels.get(n.digits)?.campaign || "", pool_id: labels.get(n.digits)?.pool_id || null }));
    return { numbers, pools: pools.map((p) => poolView(p, numbers.filter((n) => n.pool_id === p.id).map((n) => n.phone_number))), script_base: publicBase ? `${publicBase}/api/v1/public/call-tracking` : "" };
  }

  api.get("/accounts/:accountId/phone/tracking", async (req) => view((await guard(req, req.params.accountId, VIEW)).accountId));

  api.patch("/accounts/:accountId/phone/tracking/numbers", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const b = req.body || {};
    const n = (await ownNumbers(pool, ctx.accountId)).find((x) => x.digits === tailOf(b.phone_number));
    if (!n) throw new HttpError(404, "not-found", "That number is not one of this sub-account's numbers.");
    await pool.query(
      `INSERT INTO phone_number_labels (sub_account_id, digits, phone_number, name, source, campaign, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (sub_account_id, digits) DO UPDATE SET phone_number = EXCLUDED.phone_number, name = EXCLUDED.name, source = EXCLUDED.source, campaign = EXCLUDED.campaign, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ctx.accountId, n.digits, n.phone_number, text(b.name, 80), text(b.source, 80), text(b.campaign, 120), ctx.uid]);
    return view(ctx.accountId);
  });

  function parsePool(b) {
    const name = text(b.name, 80);
    const swap = text(b.swap_number, 40);
    const domains = [...new Set((Array.isArray(b.domains) ? b.domains : []).map(cleanDomain).filter(Boolean))].slice(0, 20);
    if (!name) throw new InputError("Give the number pool a name.");
    if (digitsOf(swap).length < 7) throw new InputError("Type the phone number that is written on your website.");
    if (!domains.length) throw new InputError("Add at least one website, for example example.com.");
    return { name, swap, domains, active: b.active !== false, numbers: [...new Set((Array.isArray(b.numbers) ? b.numbers : []).map(tailOf).filter(Boolean))].slice(0, 200) };
  }

  async function savePool(ctx, id, b) {
    const v = parsePool(b);
    await withTx(pool, { type: "user", id: ctx.uid, source: "web" }, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`call_pools:${ctx.accountId}`]);
      const own = await ownNumbers(db, ctx.accountId);
      const picked = v.numbers.map((d) => own.find((n) => n.digits === d));
      if (picked.some((n) => !n)) throw new InputError("A number pool can only use this sub-account's own numbers.");
      if (v.numbers.includes(tailOf(v.swap))) throw new InputError("The number on your website can't also be in the pool.");
      const { rows: taken } = await db.query("SELECT phone_number FROM phone_number_labels WHERE sub_account_id = $1 AND pool_id IS NOT NULL AND pool_id <> $2 AND digits = ANY ($3::text[])", [ctx.accountId, id || "", v.numbers]);
      if (taken.length) throw new InputError("One of these numbers is already in another pool.");
      if (id) {
        const r = await db.query("UPDATE call_number_pools SET name = $3, swap_number = $4, domains = $5, active = $6, updated_at = now() WHERE id = $1 AND sub_account_id = $2", [id, ctx.accountId, v.name, v.swap, v.domains, v.active]);
        if (!r.rowCount) throw new HttpError(404, "not-found", "That number pool no longer exists.");
      } else {
        const { rows: [c] } = await db.query("SELECT count(*)::int AS n FROM call_number_pools WHERE sub_account_id = $1", [ctx.accountId]);
        if (c.n >= MAX_POOLS) throw new InputError(`A sub-account can have up to ${MAX_POOLS} number pools.`);
        id = randomBytes(10).toString("hex");
        await db.query("INSERT INTO call_number_pools (id, sub_account_id, name, swap_number, domains, active, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [id, ctx.accountId, v.name, v.swap, v.domains, v.active, ctx.uid]);
      }
      await db.query("UPDATE phone_number_labels SET pool_id = NULL WHERE sub_account_id = $1 AND pool_id = $2 AND NOT (digits = ANY ($3::text[]))", [ctx.accountId, id, v.numbers]);
      await db.query("DELETE FROM call_pool_leases WHERE pool_id = $1 AND NOT (digits = ANY ($2::text[]))", [id, v.numbers]);
      for (const n of picked) {
        await db.query(`INSERT INTO phone_number_labels (sub_account_id, digits, phone_number, pool_id, updated_by) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (sub_account_id, digits) DO UPDATE SET pool_id = EXCLUDED.pool_id, updated_by = EXCLUDED.updated_by, updated_at = now()`, [ctx.accountId, n.digits, n.phone_number, id, ctx.uid]);
      }
    });
    return { id, ...(await view(ctx.accountId)) };
  }

  api.post("/accounts/:accountId/phone/tracking/pools", async (req, reply) => reply.code(201).send(await savePool(await guard(req, req.params.accountId, ADMIN), null, req.body || {})));
  api.patch("/accounts/:accountId/phone/tracking/pools/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    if (!POOL_ID.test(req.params.id)) throw new HttpError(404, "not-found", "That number pool no longer exists.");
    return savePool(ctx, req.params.id, req.body || {});
  });
  api.delete("/accounts/:accountId/phone/tracking/pools/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    await withTx(pool, { type: "user", id: ctx.uid, source: "web" }, async (db) => {
      const r = await db.query("DELETE FROM call_number_pools WHERE id = $1 AND sub_account_id = $2", [String(req.params.id), ctx.accountId]);
      if (!r.rowCount) throw new HttpError(404, "not-found", "That number pool no longer exists.");
      await db.query("UPDATE phone_number_labels SET pool_id = NULL WHERE sub_account_id = $1 AND pool_id = $2", [ctx.accountId, String(req.params.id)]);
    });
    return view(ctx.accountId);
  });
}

/* ---- the website snippet -------------------------------------------------------------------------------------- */

/** The browser script (kept tiny and dependency-free). Its two values are JSON, so nothing can break out of them. */
export function snippetScript({ url, swap }) {
  const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  return `(function(){"use strict";
var URL_=${json(url)},SWAP=${json(tailOf(swap))},KEY="call_tracking_"+URL_.slice(-20),now="";
function load(){try{return JSON.parse(localStorage.getItem(KEY)||"null")}catch(e){return null}}
function host(u){try{return new URL(u).hostname.replace(/^www\\./,"")}catch(e){return""}}
var s=load(),q=new URLSearchParams(location.search),ref=host(document.referrer);
if(ref===host(location.href))ref="";
var tagged=q.get("utm_source")||q.get("gclid")||q.get("fbclid");
if(!s||!s.id||!s.at||Date.now()-s.at>2592e6||tagged){
  var src=q.get("utm_source")||(q.get("gclid")?"Google Ads":q.get("fbclid")?"Facebook":ref||"Direct");
  s={id:(s&&s.id)||(Date.now().toString(36)+Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2)).slice(0,32),at:Date.now(),visit:{source:src,medium:q.get("utm_medium")||"",campaign:q.get("utm_campaign")||"",keyword:q.get("utm_term")||"",landing_page:location.origin+location.pathname,referrer:ref}};
  try{localStorage.setItem(KEY,JSON.stringify(s))}catch(e){}
}
var d=SWAP.split(""),re=new RegExp("(?:\\\\+?\\\\d{1,3}[\\\\s.\\\\-]?)?\\\\(?"+d.map(function(c,i){return c+(i<d.length-1?"[\\\\s().\\\\-\\\\u00a0]{0,3}":"")}).join("")+"(?!\\\\d)","g");
function show(n){var t=n.replace(/\\D/g,"");return t.length===11&&t[0]==="1"?"("+t.slice(1,4)+") "+t.slice(4,7)+"-"+t.slice(7):n}
function swap(root){
  if(!now||!root)return;
  var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null),list=[],n;
  while((n=w.nextNode())){var p=n.parentNode&&n.parentNode.nodeName;if(p!=="SCRIPT"&&p!=="STYLE"&&p!=="TEXTAREA"&&n.nodeValue.replace(/\\D/g,"").indexOf(SWAP)>=0)list.push(n)}
  list.forEach(function(x){var v=x.nodeValue.replace(re,show(now));if(v!==x.nodeValue)x.nodeValue=v});
  var a=root.querySelectorAll?root.querySelectorAll('a[href^="tel:"]'):[];
  for(var i=0;i<a.length;i++)if(a[i].getAttribute("href").replace(/\\D/g,"").slice(-SWAP.length)===SWAP)a[i].setAttribute("href","tel:"+now);
}
function ask(){
  fetch(URL_,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({session:s.id,visit:s.visit})})
    .then(function(r){return r.ok?r.json():{}}).then(function(r){if(r.number&&!now){now=r.number;swap(document.body);
      new MutationObserver(function(m){m.forEach(function(x){x.addedNodes.forEach(function(y){if(y.nodeType===1)swap(y)})})}).observe(document.body,{childList:true,subtree:true})}}).catch(function(){});
}
function start(){ask();setInterval(function(){if(now&&document.visibilityState==="visible")ask()},300000)}
if(document.body)start();else document.addEventListener("DOMContentLoaded",start);
})();
`;
}

export function callTrackingPublic(app, { pool, publicBase = "" }) {
  const find = async (id) => (POOL_ID.test(String(id)) ? (await pool.query("SELECT * FROM call_number_pools WHERE id = $1 AND active", [String(id)])).rows[0] || null : null);

  app.get("/v1/public/call-tracking/:id/script.js", async (req, reply) => {
    const p = await find(req.params.id);
    reply.header("content-type", "application/javascript; charset=utf-8").header("cache-control", "public, max-age=300").header("cross-origin-resource-policy", "cross-origin");
    return reply.send(p ? snippetScript({ url: `${publicBase}/api/v1/public/call-tracking/${p.id}`, swap: p.swap_number }) : "/* This call tracking snippet is switched off. */\n");
  });

  app.post("/v1/public/call-tracking/:id", { bodyLimit: 8 * 1024 }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const p = await find(req.params.id);
    const b = req.body && typeof req.body === "object" ? req.body : {};
    if (!p || !originAllowed(req.headers.origin, p.domains) || !SESSION.test(String(b.session || ""))) return { number: null };
    // One address can't empty the pool: a few visits a minute are enough for a home or an office.
    if (!(await hit(pool, "call_tracking", `${p.id}:${clientIp(req)}`, 20)).ok) return reply.code(429).send({ number: null });
    return { number: await leaseNumber(pool, p, String(b.session), cleanVisit(b.visit)) };
  });
}
