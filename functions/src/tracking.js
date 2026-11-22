/**
 * Marketing tracking - the public endpoints behind links and pixels we put in messages.
 *
 *   trackLink    /trackLink/<linkKey>?c=<contactId>      Trigger Link: records the click, then redirects
 *   trackOpen    /trackOpen/<recipientId>.gif            email open pixel
 *   trackClick   /trackClick/<recipientId>/<n>           click on the n-th link of a campaign email
 *   unsubscribe  /unsubscribe/<token>                    GET shows a confirm page, POST unsubscribes
 *
 * None of them needs a login (recipients are not users), so each is addressed by
 * an unguessable id and only ever *reads* a destination that a team member stored
 * beforehand - there is no "?url=" parameter, so they cannot be used as open redirects.
 */

const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("./lib/admin");
const { directFunctionUrl } = require("./lib/functionUrl");

// 1x1 transparent GIF
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

// Link scanners / previewers fetch every URL in a message. Counting them would show clicks that never happened.
const SCANNER_UA = /bot|crawl|spider|scan|preview|barracuda|proofpoint|mimecast|safelinks|office|facebookexternalhit|slackbot|whatsapp|telegram|curl|wget|python-requests|headless|monitor|check_http/i;

function isScanner(req) {
  return req.method === "HEAD" || SCANNER_UA.test(String(req.get("user-agent") || ""));
}

function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function segments(req) {
  return String(req.path || "").split("/").filter(Boolean).map(decodeURIComponent);
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function page(res, status, title, body) {
  res
    .status(status)
    .set("Content-Type", "text/html; charset=utf-8")
    .set("Cache-Control", "no-store")
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;color:#0f172a}
main{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:32px;max-width:420px;width:calc(100% - 32px);text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#475569;line-height:1.5;margin:8px 0}button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;font-weight:600;cursor:pointer;margin-top:12px}</style>
</head><body><main>${body}</main></body></html>`);
}

// ---- Trigger links ---------------------------------------------------------

async function trackLinkHandler(req, res) {
  const [key] = segments(req);
  if (!key) return page(res, 404, "Link not found", "<h1>Link not found</h1><p>This link is no longer available.</p>");
  try {
    const snap = await db.collection("TriggerLink").where("key", "==", String(key).toLowerCase()).limit(1).get();
    if (snap.empty) return page(res, 404, "Link not found", "<h1>Link not found</h1><p>This link is no longer available.</p>");
    const linkDoc = snap.docs[0];
    const link = { id: linkDoc.id, ...linkDoc.data() };
    if (!isHttpUrl(link.target_url)) return page(res, 404, "Link not found", "<h1>Link not found</h1><p>This link is misconfigured.</p>");

    if (!isScanner(req)) {
      // Attribute the click only to a contact of the link's own sub-account.
      let contact = null;
      const cid = String(req.query.c || "");
      if (cid) {
        const cs = await db.collection("Contact").doc(cid).get();
        if (cs.exists && cs.data().sub_account_id === link.sub_account_id) contact = { id: cs.id, ...cs.data() };
      }
      let unique = false;
      if (contact) {
        const prior = await db.collection("TriggerLinkClick").where("link_id", "==", link.id).where("contact_id", "==", contact.id).limit(1).get();
        unique = prior.empty;
      }
      const now = new Date().toISOString();
      await db.collection("TriggerLinkClick").add({
        link_id: link.id,
        link_key: link.key,
        link_name: link.name || "",
        sub_account_id: link.sub_account_id,
        contact_id: contact?.id || null,
        contact_name: contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || contact.phone || "" : "",
        unique,
        clicked_at: now,
      });
      await linkDoc.ref.update({
        click_count: FieldValue.increment(1),
        ...(unique ? { unique_click_count: FieldValue.increment(1) } : {}),
        last_clicked_at: now,
      });
      if (contact) {
        await db.collection("Activity").add({
          type: "note", title: "Clicked trigger link", description: `Clicked “${link.name || link.key}”`,
          contact_id: contact.id, contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim(),
          sub_account_id: link.sub_account_id, owner_email: "", owner_name: "Trigger link", visibility: "internal",
          direction: "internal", status: "completed", created_date: now,
        }).catch(() => null);
      }
    }
    res.set("Cache-Control", "no-store").redirect(302, link.target_url);
  } catch (err) {
    console.error("[trackLink] failed:", err);
    // never strand the visitor: send them on even if bookkeeping failed
    return page(res, 500, "Something went wrong", "<h1>Something went wrong</h1><p>Please try the link again in a moment.</p>");
  }
}
const trackLink = onRequest({ cors: false }, trackLinkHandler);

// ---- Email opens / clicks --------------------------------------------------

const BULK_FIELD = {
  open_count: "stats.opened", click_count: "stats.clicked", unsubscribe_count: "stats.unsubscribed",
  delivered_count: "stats.delivered", bounce_count: "stats.bounced", spam_count: "stats.spam", // from sendgridEvents
};

/**
 * Campaign recipients bump the Campaign's counters; Bulk Action recipients bump the BulkAction's stats, and a drip
 * recipient (batch > 0) its batch's too (BulkActionBatch/<actionId>_b<n>).
 */
async function bumpCampaign(campaignId, field, recipient) {
  if (!campaignId) return;
  const bulk = recipient?.parent_collection === "BulkAction";
  await db.collection(bulk ? "BulkAction" : "Campaign").doc(campaignId).update({ [bulk ? BULK_FIELD[field] : field]: FieldValue.increment(1) }).catch(() => null);
  if (bulk && Number(recipient?.batch) > 0 && BULK_FIELD[field]) {
    await db.collection("BulkActionBatch").doc(`${campaignId}_b${Number(recipient.batch)}`).update({ [BULK_FIELD[field].replace("stats.", "")]: FieldValue.increment(1) }).catch(() => null);
  }
}

async function trackOpenHandler(req, res) {
  const [file] = segments(req);
  const recipientId = String(file || "").replace(/\.gif$/i, "");
  try {
    if (recipientId && req.method !== "HEAD") {
      const ref = db.collection("CampaignRecipient").doc(recipientId);
      const snap = await ref.get();
      if (snap.exists) {
        const r = snap.data();
        const now = new Date().toISOString();
        await ref.update({ opened: true, open_count: FieldValue.increment(1), last_opened_at: now, ...(r.opened ? {} : { opened_at: now }) });
        if (!r.opened) await bumpCampaign(r.campaign_id, "open_count", r);
      }
    }
  } catch (err) {
    console.warn("[trackOpen] failed:", err?.message);
  }
  res.status(200).set({ "Content-Type": "image/gif", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", "Content-Length": PIXEL.length }).end(PIXEL);
}
const trackOpen = onRequest({ cors: false }, trackOpenHandler);

async function trackClickHandler(req, res) {
  const [recipientId, indexRaw] = segments(req);
  try {
    if (!recipientId) return page(res, 404, "Link not found", "<h1>Link not found</h1>");
    const ref = db.collection("CampaignRecipient").doc(recipientId);
    const snap = await ref.get();
    const links = snap.exists ? snap.data().links : null;
    const index = Number(indexRaw);
    const target = Array.isArray(links) && Number.isInteger(index) ? links[index] : null;
    if (!snap.exists || !isHttpUrl(target)) return page(res, 404, "Link not found", "<h1>Link not found</h1><p>This link is no longer available.</p>");

    if (!isScanner(req)) {
      const r = snap.data();
      const now = new Date().toISOString();
      await ref.update({
        clicked: true, click_count: FieldValue.increment(1), last_clicked_at: now,
        ...(r.clicked ? {} : { clicked_at: now }),
        ...(r.opened ? {} : { opened: true, opened_at: now, open_count: FieldValue.increment(1) }), // a click proves it was opened
      });
      if (!r.clicked) await bumpCampaign(r.campaign_id, "click_count", r);
      if (!r.opened) await bumpCampaign(r.campaign_id, "open_count", r);
    }
    res.set("Cache-Control", "no-store").redirect(302, target);
  } catch (err) {
    console.error("[trackClick] failed:", err);
    return page(res, 500, "Something went wrong", "<h1>Something went wrong</h1><p>Please try the link again in a moment.</p>");
  }
}
const trackClick = onRequest({ cors: false }, trackClickHandler);

// ---- Unsubscribe -----------------------------------------------------------

async function findRecipientByToken(token) {
  if (!token || token.length < 20) return null;
  const snap = await db.collection("CampaignRecipient").where("unsub_token", "==", token).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

async function unsubscribeHandler(req, res) {
  const [token] = segments(req);
  try {
    const recDoc = await findRecipientByToken(token);
    if (!recDoc) return page(res, 404, "Link expired", "<h1>This link isn't valid</h1><p>It may have expired. Reply to the email and ask to be removed instead.</p>");
    const rec = recDoc.data();

    if (req.method === "POST") {
      const cref = db.collection("Contact").doc(rec.contact_id);
      const cs = await cref.get();
      if (cs.exists && cs.data().sub_account_id === rec.sub_account_id) {
        const dnd = { ...(cs.data().dnd_settings || {}), email: true };
        await cref.update({ dnd_settings: dnd, email_unsubscribed_at: new Date().toISOString() });
      }
      if (!rec.unsubscribed) {
        await recDoc.ref.update({ unsubscribed: true, unsubscribed_at: new Date().toISOString() });
        await bumpCampaign(rec.campaign_id, "unsubscribe_count", rec);
      }
      return page(res, 200, "Unsubscribed", "<h1>You're unsubscribed</h1><p>You won't receive marketing emails from us any more.</p>");
    }
    if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).send("Method not allowed");

    // GET only asks for confirmation: mail scanners follow links, and must not unsubscribe people by accident.
    return page(
      res, 200, "Unsubscribe",
      `<h1>Unsubscribe</h1><p>Stop receiving marketing emails${rec.email ? ` at <strong>${esc(rec.email)}</strong>` : ""}?</p>
       <form method="POST"><button type="submit">Yes, unsubscribe me</button></form>`
    );
  } catch (err) {
    console.error("[unsubscribe] failed:", err);
    return page(res, 500, "Something went wrong", "<h1>Something went wrong</h1><p>Please try again in a moment.</p>");
  }
}
const unsubscribe = onRequest({ cors: false }, unsubscribeHandler);

// ---- Countdown timer (iframe embed) ----------------------------------------

/**
 *   GET /countdownTimer/<timerId>
 * A small self-contained page meant for an <iframe>. "fixed" timers count down to one shared
 * deadline; "evergreen" timers start when a visitor first sees them and last `duration_minutes`
 * (remembered in the visitor's browser). It shows only the title, deadline and expiry link of the timer.
 */
function timerPage(timer) {
  const cfg = JSON.stringify({
    type: timer.type === "evergreen" ? "evergreen" : "fixed",
    end: Number.isFinite(Date.parse(timer.endDate)) ? new Date(Date.parse(timer.endDate)).toISOString() : null,
    minutes: Math.min(Math.max(Number(timer.duration_minutes) || 60, 1), 60 * 24 * 90),
    redirect: isHttpUrl(timer.redirectUrl) ? timer.redirectUrl : "",
    id: timer.id,
  }).replace(/</g, "\\u003c");
  const dark = timer.theme !== "light";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(timer.title)}</title>
<style>html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:${dark ? "#0f172a" : "#ffffff"};color:${dark ? "#f8fafc" : "#0f172a"}}
.w{text-align:center;padding:8px}.t{font-size:13px;opacity:.8;margin-bottom:6px}.r{display:flex;gap:10px;justify-content:center}
.c{min-width:56px}.n{font-size:32px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1}.l{font-size:10px;text-transform:uppercase;letter-spacing:.08em;opacity:.7;margin-top:4px}
a{color:inherit;font-weight:600}</style></head>
<body><div class="w"><div class="t">${esc(timer.title)}</div><div class="r" id="r" aria-live="off"></div></div>
<script>(function(){var C=${cfg};var end;
if(C.type==="evergreen"){var k="nrt_"+C.id;var s=null;try{s=localStorage.getItem(k)}catch(e){}
if(!s){s=String(Date.now()+C.minutes*60000);try{localStorage.setItem(k,s)}catch(e){}}end=Number(s)}else{end=C.end?Date.parse(C.end):NaN}
var r=document.getElementById("r");
function cell(n,l){return '<div class="c"><div class="n">'+String(n).padStart(2,"0")+'</div><div class="l">'+l+'</div></div>'}
function tick(){if(!isFinite(end)){r.textContent="Timer is not configured.";return}
var ms=end-Date.now();if(ms<=0){clearInterval(h);r.innerHTML='<div>Offer ended'+(C.redirect?' - <a href="'+C.redirect+'" target="_top">continue</a>':'')+'</div>';
if(C.redirect){try{window.top.location.href=C.redirect}catch(e){}}return}
var d=Math.floor(ms/864e5),hh=Math.floor(ms%864e5/36e5),m=Math.floor(ms%36e5/6e4),sec=Math.floor(ms%6e4/1e3);
r.innerHTML=cell(d,"days")+cell(hh,"hrs")+cell(m,"min")+cell(sec,"sec")}
var h=setInterval(tick,1000);tick()})();</script></body></html>`;
}

async function countdownTimerHandler(req, res) {
  const [id] = segments(req);
  try {
    const snap = id ? await db.collection("CountdownTimer").doc(id).get() : null;
    if (!snap || !snap.exists || (snap.data().status && snap.data().status !== "active")) {
      return page(res, 404, "Timer not found", "<h1>Timer not found</h1><p>This countdown timer is not available.</p>");
    }
    res.status(200).set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" }).send(timerPage({ id: snap.id, ...snap.data() }));
  } catch (err) {
    console.error("[countdownTimer] failed:", err);
    return page(res, 500, "Something went wrong", "<h1>Something went wrong</h1>");
  }
}
const countdownTimer = onRequest({ cors: false }, countdownTimerHandler);

// ---- Used by campaign sending ----------------------------------------------

const newToken = () => crypto.randomBytes(18).toString("hex");

const OWN_PATHS = () => [directFunctionUrl("trackLink"), directFunctionUrl("trackClick"), directFunctionUrl("unsubscribe"), directFunctionUrl("trackOpen")];

/**
 * Prepare one recipient's email: every http(s) link goes through trackClick, an unsubscribe link and an
 * open pixel are added. Returns the new html / text and the list of destination urls (stored on the recipient).
 */
function instrumentEmail({ html, text, recipientId, unsubToken }) {
  const links = [];
  const own = OWN_PATHS();
  const unsubUrl = `${directFunctionUrl("unsubscribe")}/${unsubToken}`;
  let out = String(html || "");

  out = out.replace(/(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gi, (match, pre, quote, url) => {
    const decoded = url.replace(/&amp;/g, "&").trim();
    if (!isHttpUrl(decoded) || own.some((p) => decoded.startsWith(p)) || links.length >= 50) return match;
    links.push(decoded);
    return `${pre}${quote}${directFunctionUrl("trackClick")}/${recipientId}/${links.length - 1}${quote}`;
  });

  const hasTag = /\{\{\s*unsubscribe_link\s*\}\}/i.test(out);
  out = out.replace(/\{\{\s*unsubscribe_link\s*\}\}/gi, unsubUrl);
  const footer = hasTag ? "" : `<p style="margin-top:24px;font-size:12px;color:#64748b">Don't want these emails? <a href="${unsubUrl}">Unsubscribe</a>.</p>`;
  const pixel = `<img src="${directFunctionUrl("trackOpen")}/${recipientId}.gif" width="1" height="1" alt="" style="display:none">`;
  out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${footer}${pixel}</body>`) : `${out}${footer}${pixel}`;

  const plain = `${String(text || "").replace(/\{\{\s*unsubscribe_link\s*\}\}/gi, unsubUrl)}${hasTag ? "" : `\n\nUnsubscribe: ${unsubUrl}`}`;
  return { html: out, text: plain, links };
}

module.exports = {
  trackLink, trackOpen, trackClick, unsubscribe, countdownTimer, timerPage,
  handlers: { countdownTimer: countdownTimerHandler, trackLink: trackLinkHandler, trackOpen: trackOpenHandler, trackClick: trackClickHandler, unsubscribe: unsubscribeHandler },
  instrumentEmail, newToken, isScanner, isHttpUrl, bumpCampaign };
