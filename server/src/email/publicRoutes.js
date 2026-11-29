/**
 * Public email endpoints (no sign-in; Caddy: https://<site>/api/* with the prefix stripped):
 *   GET  /t/o/<recipientId>.gif        open pixel (always the 1x1 GIF, whatever happens)
 *   GET  /t/c/<recipientId>/<n>        click: counts (not for scanners / HEAD), then 302 to the stored destination
 *   GET  /unsubscribe/<token>          asks (mail scanners follow links: GET never unsubscribes)
 *   POST /unsubscribe/<token>          unsubscribes: the page's button, or RFC 8058 one-click (List-Unsubscribe=One-Click)
 *   POST /hooks/ses-events             Amazon SNS -> SES events (Send, Delivery, Bounce, Complaint, Reject, ...)
 *        Order of checks (growth/sesEvents.js): a well-formed SNS message, a topic in SES_SNS_TOPIC_ARNS, SNS's own
 *        signature (certificate only from sns.<region>.amazonaws.com), the event's sending account = the topic's
 *        account; then the event is applied (events.applyEvent). Subscriptions are confirmed by calling the address
 *        built from the topic and token (never the URL as given).
 */
import { PIXEL, isScanner } from "./tracking.js";
import { RETRY_SOON, applyEvent, confirmationUrl, findByToken, normalizeSesEvent, parseTopicArn, recordClick, recordOpen, snsDeps, unsubscribeByToken, verifySnsSignature } from "./events.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function page(reply, status, title, body) {
  return reply.code(status).header("content-type", "text/html; charset=utf-8").header("cache-control", "no-store")
    .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;color:#0f172a}
main{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:32px;max-width:420px;width:calc(100% - 32px);text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#475569;line-height:1.5;margin:8px 0}button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;font-weight:600;cursor:pointer;margin-top:12px}</style>
</head><body><main>${body}</main></body></html>`);
}

/** Settings of the SNS endpoint from the environment. */
export function sesEventsConfig(env = process.env) {
  return {
    topics: new Set(String(env.SES_SNS_TOPIC_ARNS || "").split(",").map((s) => s.trim()).filter(Boolean)),
    // local development only: never in production
    allowUnsigned: env.SES_EVENTS_ALLOW_UNSIGNED === "true" && env.NODE_ENV !== "production",
  };
}

export function emailPublicRoutes(app, { pool, ses = sesEventsConfig(), deps = snsDeps, log = () => {} }) {
  app.get("/t/o/:file", async (req, reply) => {
    const rid = String(req.params.file || "").replace(/\.gif$/i, "");
    if (req.method !== "HEAD") await recordOpen(pool, rid, req.headers["user-agent"]).catch((err) => log(`open not recorded: ${err.message}`));
    return reply.code(200).header("content-type", "image/gif").header("cache-control", "no-store, no-cache, must-revalidate, max-age=0").send(PIXEL);
  });

  app.get("/t/c/:rid/:n", async (req, reply) => {
    try {
      const target = await recordClick(pool, req.params.rid, req.params.n, { count: !isScanner(req.method, req.headers["user-agent"]) });
      if (!target) return page(reply, 404, "Link not found", "<h1>Link not found</h1><p>This link is no longer available.</p>");
      return reply.code(302).header("cache-control", "no-store").header("location", target).send();
    } catch (err) {
      log(`click failed: ${err.message}`);
      return page(reply, 500, "Something went wrong", "<h1>Something went wrong</h1><p>Please try the link again in a moment.</p>");
    }
  });

  app.register(async (s) => {
    s.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => done(null, body));
    s.addContentTypeParser("multipart/form-data", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => done(null, body));

    s.get("/unsubscribe/:token", async (req, reply) => {
      const rec = await findByToken(pool, req.params.token);
      if (!rec) return page(reply, 404, "Link expired", "<h1>This link isn't valid</h1><p>It may have expired. Reply to the email and ask to be removed instead.</p>");
      return page(reply, 200, "Unsubscribe", `<h1>Unsubscribe</h1><p>Stop receiving marketing emails${rec.email ? ` at <strong>${esc(rec.email)}</strong>` : ""}?</p>
       <form method="POST"><button type="submit">Yes, unsubscribe me</button></form>`);
    });

    s.post("/unsubscribe/:token", async (req, reply) => {
      const oneClick = /List-Unsubscribe=One-Click/i.test(String(req.body || ""));
      try {
        const rec = await unsubscribeByToken(pool, req.params.token, oneClick ? "one_click" : "link");
        if (!rec) return page(reply, 404, "Link expired", "<h1>This link isn't valid</h1><p>It may have expired. Reply to the email and ask to be removed instead.</p>");
        return page(reply, 200, "Unsubscribed", "<h1>You're unsubscribed</h1><p>You won't receive marketing emails from us any more.</p>");
      } catch (err) {
        log(`unsubscribe failed: ${err.message}`);
        return page(reply, 500, "Something went wrong", "<h1>Something went wrong</h1><p>Please try again in a moment.</p>");
      }
    });
  });

  app.post("/hooks/ses-events", { bodyLimit: 512 * 1024 }, async (req, reply) => {
    let payload = req.body;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { payload = null; }
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return reply.code(400).send("Invalid message");
    if (!["SubscriptionConfirmation", "Notification", "UnsubscribeConfirmation"].includes(payload.Type)) return reply.code(400).send("Unsupported message type");
    const topic = parseTopicArn(payload.TopicArn);
    if (!topic || !ses.topics.has(topic.arn)) {
      log(`SES events: refused a message from a topic that is not in SES_SNS_TOPIC_ARNS: ${String(payload.TopicArn || "").slice(0, 200)}`);
      return reply.code(403).send("Unknown topic");
    }
    if (!ses.allowUnsigned && !(await verifySnsSignature(payload, deps))) {
      log("SES events: refused a message without a valid SNS signature.");
      return reply.code(403).send("Invalid signature");
    }
    try {
      if (payload.Type === "SubscriptionConfirmation") {
        const url = confirmationUrl(payload);
        if (!url) return reply.code(400).send("Not an SNS confirmation");
        const { status } = await deps.get(url, { timeoutMs: 10000 });
        if (status !== 200) throw new Error(`SNS answered HTTP ${status}`);
        log(`SES events: confirmed the subscription of ${topic.arn}`);
        return { status: "subscribed" };
      }
      if (payload.Type === "UnsubscribeConfirmation") {
        log(`SES events: the SNS subscription was removed; delivery, bounce and complaint reports have stopped for ${topic.arn}`);
        return { status: "unsubscribed" };
      }
      let message;
      try { message = JSON.parse(payload.Message); } catch { return { status: "ignored" }; }
      const sender = message?.mail?.sendingAccountId;
      if (sender && String(sender) !== topic.accountId) {
        log("SES events: ignored an event of another AWS account.");
        return { status: "ignored" };
      }
      const event = normalizeSesEvent(message);
      if (!event) return { status: "ignored" };
      const outcome = await applyEvent(pool, event);
      if (outcome === RETRY_SOON) return reply.code(503).send({ status: "retry" });
      return { status: "ok", outcome, event: event.kind };
    } catch (err) {
      log(`SES events: message not processed: ${err.message}`);
      return reply.code(500).send("Not processed");
    }
  });
}
