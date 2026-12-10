/**
 * Call-routing webhooks of the Phone System (public, X-Twilio-Signature checked like conversations/webhooks.js;
 * the API sets these URLs itself in the TwiML it answers, never on a number):
 *
 *   POST /webhooks/voice-route-next?accountId&callSid&step   <Dial action> of one ring step (sequential / round robin):
 *                                                           answered -> done; else the next person / number, then voicemail
 *   POST /webhooks/voice-ivr?accountId&callSid&from[&attempt] <Gather action> of the phone menu: the pressed key's option
 *   POST /webhooks/call-answered   ?accountId&callSid         <Client> / <Number> statusCallback "answered": who picked up
 *   POST /webhooks/call-whisper    ?accountId&callSid         <Number url> / <Client url>: what the person who answers hears
 */
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import * as repo from "../conversations/repo.js";
import * as M from "../conversations/model.js";
import { el, response, validTwilioSignature } from "../conversations/twilio.js";
import { parseForm } from "../conversations/webhooks.js";
import { callTakers, ringLegTwiml, ringTwiml } from "./callRouting.js";
import { callSettings, ivrOption } from "./routingModel.js";

const SYSTEM = { type: "system", id: "twilio", name: "Twilio", source: "webhook" };

export function phoneWebhookRoutes(app, { cx, log = () => {} }) {
  app.register(async (hooks) => {
    hooks.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 256 * 1024 }, (req, body, done) => {
      try { done(null, parseForm(body)); } catch (err) { done(err); }
    });
    const xml = (reply, body) => reply.code(200).type("text/xml").send(body);
    const forbidden = (reply, why) => reply.code(403).type("text/plain").send(why || "Invalid Twilio signature");

    /** Signature + scope: ?accountId must use the calling Twilio account and the call must be its own. */
    async function verify(req) {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const sig = req.headers["x-twilio-signature"];
      const accountSid = typeof body.AccountSid === "string" ? body.AccountSid : "";
      if (!cx.publicBase || !sig || !accountSid) return null;
      const creds = await repo.credsByAccountSid(cx.pool, cx.box, accountSid);
      const tokens = [...new Set(creds.map((c) => c.auth_token).filter(Boolean))];
      if (!tokens.some((t) => validTwilioSignature(t, sig, `${cx.publicBase}${req.url}`, body))) {
        log(`[phone-webhooks] signature check failed for ${req.url.split("?")[0]} (AccountSid ${accountSid})`);
        return null;
      }
      const accountId = req.query?.accountId ? String(req.query.accountId) : "";
      const cred = accountId ? await repo.getCredFor(cx.pool, cx.box, accountId) : null;
      if (!accountId || cred?.account_sid !== accountSid) return { scope: false };
      const callSid = String(req.query?.callSid || body.CallSid || "");
      const act = callSid ? await repo.getActivity(cx.pool, accountId, `call_${callSid}`) : null;
      if (callSid) {
        const { rows } = await cx.pool.query("SELECT sub_account_id FROM activities WHERE id = $1", [`call_${callSid}`]);
        if (rows[0] && rows[0].sub_account_id !== accountId) return { scope: false };
      }
      return { scope: true, body, accountId, cred, callSid, act };
    }

    async function callOf(v, req) {
      const sub = await tenancy.getSubAccountDoc(cx.pool, v.accountId);
      const rec = M.recordingSettings(sub?.settings);
      const d = v.act?.data || {};
      return {
        accountId: v.accountId, sub, cred: v.cred, callSid: v.callSid, from: v.act?.from_number || String(req.query?.from || v.body.From || ""),
        to: v.act?.to_number || String(v.body.To || ""), contactId: v.act?.contact_id || null, contactName: d.contact_name || null,
        rec, announce: d.recording_notice === true, autoRecord: M.shouldAutoRecord(rec, "inbound"),
      };
    }

    hooks.post("/webhooks/voice-route-next", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      if (!v.scope) return forbidden(reply, "Invalid account scope");
      const call = await callOf(v, req);
      const settings = callSettings(call.sub?.settings, { timezone: call.sub?.timezone });
      if (v.body.DialCallStatus === "completed") {
        const sec = Number(v.body.DialCallDuration) || 0;
        await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, v.accountId, `call_${v.callSid}`, {
          columns: { status: "completed", body: `Duration: ${M.formatCallDuration(sec)}. Status: completed.` }, data: { duration_seconds: sec },
        })).catch(() => null);
        if (sec > 0 && cx.billing) await cx.billing.recordCall(v.accountId, { callSid: v.callSid, seconds: sec, direction: "inbound", account: v.cred?.platform_managed === true ? "platform" : "customer" });
        return xml(reply, response([]));
      }
      const legs = Array.isArray(v.act?.data?.ring_plan?.legs) ? v.act.data.ring_plan.legs : [];
      const step = Math.max(0, Math.min(Number(req.query?.step) || 0, 50));
      return xml(reply, ringLegTwiml(cx, call, legs, step, settings));
    });

    hooks.post("/webhooks/voice-ivr", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      if (!v.scope) return forbidden(reply, "Invalid account scope");
      const call = await callOf(v, req);
      const settings = callSettings(call.sub?.settings, { timezone: call.sub?.timezone });
      const ivr = settings.routing.ivr;
      const digits = typeof v.body.Digits === "string" ? v.body.Digits : "";
      const opt = ivrOption(ivr, digits);
      const attempt = Number(req.query?.attempt) || 0;
      const voicemail = cx.webhookUrl("/webhooks/voicemail-greeting", { accountId: v.accountId, from: call.from, callSid: v.callSid });
      const notice = call.announce && call.rec?.noticeText ? [el("Say", {}, call.rec.noticeText)] : [];
      if (!opt && digits && attempt < 1) {
        // A key that is not in the menu: say so and ask once more.
        const action = cx.webhookUrl("/webhooks/voice-ivr", { accountId: v.accountId, callSid: v.callSid, from: call.from, attempt: 1 });
        return xml(reply, response([
          el("Gather", { input: "dtmf", numDigits: 1, timeout: ivr.timeout_s, action, method: "POST" }, [el("Say", {}, "Sorry, that is not an option."), el("Say", {}, ivr.greeting)]),
          el("Redirect", {}, action),
        ]));
      }
      if (v.callSid) {
        await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, v.accountId, `call_${v.callSid}`, { data: { ivr_digit: opt?.digit || null, ivr_label: opt?.label || null } })).catch(() => null);
      }
      if (opt?.action === "voicemail") return xml(reply, response([el("Redirect", {}, voicemail)]));
      if (opt?.action === "forward" && opt.number) {
        return xml(reply, response([...notice, el("Dial", { timeout: settings.timeout, action: voicemail }, [el("Number", {}, opt.number)])]));
      }
      // ring (an option's people, or everyone when no key / an unknown key twice)
      return xml(reply, await ringTwiml(cx, { ...call, sayFirst: notice }, settings, opt ? { users: opt.users, numbers: [], routeKey: `ivr_${opt.digit}` } : {}));
    });

    hooks.post("/webhooks/call-answered", async (req, reply) => {
      const v = await verify(req);
      if (!v) return forbidden(reply);
      if (!v.scope) return forbidden(reply, "Invalid account scope");
      const to = String(v.body.To || v.body.Called || "");
      if (v.act && to && !v.act.data?.answered_by && ["in-progress", "answered"].includes(v.body.CallStatus)) {
        const client = /^client:([A-Za-z0-9_-]{1,128})$/.exec(to)?.[1];
        const sub = await tenancy.getSubAccountDoc(cx.pool, v.accountId);
        const person = (await callTakers(cx, v.accountId, sub)).find((p) => (client ? p.uid === client : M.tailOf(p.data?.phone_number || p.data?.phone) === M.tailOf(to)));
        if (person) await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, v.accountId, `call_${v.callSid}`, { data: { answered_by: person.uid } }));
      }
      return reply.code(204).send();
    });

    const whisper = async (req, reply) => {
      let text = null;
      try {
        // Signed requests only (the caller's name is in it); anything else gets an empty answer so the call still connects.
        const v = await verify(req).catch(() => null);
        const id = v?.scope ? v.accountId : "";
        const callSid = String(req.query?.callSid || "");
        if (/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
          const sub = await tenancy.getSubAccountDoc(cx.pool, id);
          const s = callSettings(sub?.settings);
          if (s.routing.whisper.enabled) {
            const act = /^CA[0-9a-fA-F]{32}$/.test(callSid) ? await repo.getActivity(cx.pool, id, `call_${callSid}`) : null;
            const name = act?.data?.contact_name || act?.from_number || "an unknown caller";
            text = M.renderMergeTags(s.routing.whisper.text, { contact: { name }, location: { name: sub?.name || "" } })
              .replace(/\{\{\s*call\.ivr\s*\}\}/gi, act?.data?.ivr_label || "");
          }
        }
      } catch { /* nothing to say */ }
      return xml(reply, response(text ? [el("Say", {}, text)] : []));
    };
    hooks.post("/webhooks/call-whisper", whisper);
  });
}
