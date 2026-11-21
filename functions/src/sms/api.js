/**
 * smsSettings callable - SMS provider choice (Twilio / MSG91) and the DLT registry of one sub-account.
 *
 *   smsSettings({ accountId, action, ...args })
 *
 * Anyone who can open the sub-account (composers, workflow editor, bulk SMS):
 *   status                      -> { provider, msg91: { configured, key_masked, last_test }, dlt: { entity_id, headers,
 *                                    template_count, linked_count }, templates (active, when include_templates),
 *                                    can_manage, webhook_url (admins only), payload_template, queue_waiting (admins) }
 * Sub-account admins (and the agency owner / platform admin), like the Twilio settings:
 *   save_provider { provider, auth_key?, default_country_code? }   switch provider / save the MSG91 auth key
 *   test_connection { auth_key? }                    checks the (new or saved) key with MSG91; nothing is sent
 *   disconnect_msg91                                 forgets the key and goes back to Twilio
 *   rotate_webhook                                   new delivery-report URL (the old one stops working)
 *   save_registry { entity_id, headers[] }
 *   list_templates                                   every template, inactive ones too
 *   save_template { id?, name, template_id, category, content, headers[], msg91_template_id, msg91_vars[], active }
 *   delete_template { id }
 *   import_csv { csv }                               DLT portal export; adds new templates, updates existing ones
 *                                                    (keeping their MSG91 link unless the file has one)
 *
 * Secrets (auth key, webhook token) never leave the server except the webhook URL shown to admins, who paste it into
 * MSG91. Every change is written to the audit log.
 */
const crypto = require("node:crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const { requireAccountAccess, requireSubAccountAdmin, isAgencyDefaultKey, loadSubAccount } = require("../lib/guard");
const { maskSecret } = require("../lib/mask");
const { writeAudit } = require("../lib/audit");
const { directFunctionUrl } = require("../lib/functionUrl");
const dlt = require("./dlt");
const msg91 = require("./msg91");
const store = require("./store");

/** Swappable in tests. */
const deps = { fetch: (...a) => globalThis.fetch(...a), now: () => new Date() };

const ADMIN_ACTIONS = new Set([
  "save_provider", "test_connection", "disconnect_msg91", "rotate_webhook", "save_registry", "list_templates",
  "save_template", "delete_template", "import_csv",
]);
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const MAX_HEADERS = 50;

const bad = (msg) => new HttpsError("invalid-argument", msg);
const newToken = () => crypto.randomBytes(24).toString("hex");
const webhookUrl = (accountId, token) => directFunctionUrl("msg91Webhook", { account: accountId, token });

function publicTemplate(t) {
  return {
    id: t.id, name: t.name || "", template_id: t.template_id, category: t.category, content: t.content,
    headers: Array.isArray(t.headers) ? t.headers : [], msg91_template_id: t.msg91_template_id || "",
    msg91_vars: Array.isArray(t.msg91_vars) ? t.msg91_vars : [], active: t.active !== false,
    variables: dlt.countVariables(t.content || ""), source: t.source || "manual", updated_at: t.updated_at || null,
  };
}

async function status({ accountId, isAdmin, includeTemplates }) {
  const [config, registry, templates] = await Promise.all([
    store.getProviderConfig(accountId), store.getRegistry(accountId), store.listTemplates(accountId),
  ]);
  const active = templates.filter((t) => t.active !== false);
  let queueWaiting = null;
  if (isAdmin) {
    const q = await db.collection(store.COLL.queue).where("sub_account_id", "==", accountId).where("status", "==", "queued").limit(500).get().catch(() => null);
    queueWaiting = q ? q.size : null;
  }
  return {
    provider: config?.provider === "msg91" ? "msg91" : "twilio",
    msg91: {
      configured: Boolean(config?.msg91_auth_key),
      key_masked: isAdmin && config?.msg91_auth_key ? maskSecret(config.msg91_auth_key) : null,
      default_country_code: config?.default_country_code || "91",
      last_test: isAdmin ? config?.last_test || null : null,
    },
    dlt: {
      entity_id: registry?.entity_id || "",
      headers: Array.isArray(registry?.headers) ? registry.headers : [],
      template_count: templates.length,
      active_count: active.length,
      linked_count: active.filter((t) => t.msg91_template_id).length,
      updated_at: registry?.updated_at || null,
    },
    ...(includeTemplates ? { templates: active.map(publicTemplate) } : {}),
    can_manage: isAdmin,
    ...(isAdmin && config?.webhook_token ? { webhook_url: webhookUrl(accountId, config.webhook_token) } : {}),
    ...(isAdmin ? { payload_template: msg91.WEBHOOK_PAYLOAD_TEMPLATE, queue_waiting: queueWaiting } : {}),
  };
}

async function testKey(authKey, accountId) {
  const templates = await store.listTemplates(accountId);
  const linked = templates.filter((t) => t.active !== false && t.msg91_template_id);
  try {
    const flows = await msg91.listTemplates({ authKey, fetchImpl: deps.fetch });
    const ids = new Set(flows.map((f) => f.id));
    const missing = linked.filter((t) => !ids.has(t.msg91_template_id));
    return {
      ok: true,
      msg91_templates: flows.length,
      linked: linked.length,
      missing: missing.slice(0, 20).map((t) => ({ name: t.name || t.template_id, msg91_template_id: t.msg91_template_id })),
      message: missing.length
        ? `Connected. MSG91 has ${flows.length} template${flows.length === 1 ? "" : "s"}, but ${missing.length} of your ${linked.length} linked DLT template${linked.length === 1 ? "" : "s"} point${missing.length === 1 ? "s" : ""} to an MSG91 template ID this account does not have.`
        : `Connected. MSG91 has ${flows.length} template${flows.length === 1 ? "" : "s"}${linked.length ? `; all ${linked.length} linked DLT template${linked.length === 1 ? " is" : "s are"} there` : ""}.`,
    };
  } catch (err) {
    return { ok: false, message: err?.message || "Could not check the key with MSG91." };
  }
}

async function handle(request) {
  const data = request.data || {};
  const action = String(data.action || "status");
  const accountId = await requireAccountAccess(request, data.accountId);
  if (isAgencyDefaultKey(accountId) || accountId === "validate") throw bad("SMS provider settings belong to a sub-account. Open the sub-account's settings.");
  let isAdmin = false;
  try {
    await requireSubAccountAdmin(request, accountId);
    isAdmin = true;
  } catch (err) {
    if (ADMIN_ACTIONS.has(action)) throw err;
  }
  const sub = await loadSubAccount(accountId);
  const agencyId = sub?.agency_id || null;
  const nowIso = deps.now().toISOString();
  const actor = { uid: request.auth?.uid, email: request.auth?.token?.email || null };
  const audit = (act, summary, metadata) => writeAudit({ agencyId, subAccountId: accountId, actor, action: act, targetType: "sms_settings", targetId: accountId, summary, metadata });
  const configRef = db.collection(store.COLL.config).doc(accountId);
  const registryRef = db.collection(store.COLL.registry).doc(accountId);
  const done = (result) => { store.invalidate(accountId); return result; };

  switch (action) {
    case "status":
      return status({ accountId, isAdmin, includeTemplates: data.include_templates === true });

    case "save_provider": {
      const provider = String(data.provider || "");
      if (!store.PROVIDERS.includes(provider)) throw bad("Choose Twilio or MSG91.");
      const existing = await store.getProviderConfig(accountId);
      const key = typeof data.auth_key === "string" ? data.auth_key.trim() : "";
      if (key && !/^[A-Za-z0-9]{10,64}$/.test(key)) throw bad("That does not look like an MSG91 auth key (letters and digits, from MSG91 → Authkey).");
      const authKey = key || existing?.msg91_auth_key || "";
      if (provider === "msg91" && !authKey) throw bad("Add your MSG91 auth key first.");
      const cc = String(data.default_country_code ?? existing?.default_country_code ?? "91").replace(/\D/g, "").slice(0, 4) || "91";
      await configRef.set({
        sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}),
        provider, msg91_auth_key: authKey || null, default_country_code: cc,
        webhook_token: existing?.webhook_token || newToken(),
        ...(key ? { msg91_key_saved_at: nowIso } : {}),
        ...(key && existing?.msg91_auth_key !== key ? { last_test: null } : {}),
        updated_at: nowIso, updated_by: actor.uid || null,
      }, { merge: true });
      await audit("settings.sms_provider", `SMS provider set to ${provider === "msg91" ? "MSG91" : "Twilio"}${key ? " (MSG91 auth key saved)" : ""}`, { provider, key_changed: Boolean(key) });
      return done(await status({ accountId, isAdmin, includeTemplates: false }));
    }

    case "test_connection": {
      const existing = await store.getProviderConfig(accountId);
      const typed = typeof data.auth_key === "string" ? data.auth_key.trim() : "";
      const authKey = typed || existing?.msg91_auth_key;
      if (!authKey) throw bad("Enter your MSG91 auth key to test it.");
      const result = await testKey(authKey, accountId);
      if (!typed || typed === existing?.msg91_auth_key) {
        if (existing) await configRef.set({ last_test: { ok: result.ok, at: nowIso, message: result.message }, updated_at: nowIso }, { merge: true });
      }
      return result;
    }

    case "disconnect_msg91": {
      await configRef.set({ provider: "twilio", msg91_auth_key: null, last_test: null, updated_at: nowIso, updated_by: actor.uid || null, sub_account_id: accountId }, { merge: true });
      await audit("settings.sms_provider", "MSG91 disconnected; SMS goes through Twilio again", { provider: "twilio" });
      return done(await status({ accountId, isAdmin, includeTemplates: false }));
    }

    case "rotate_webhook": {
      await configRef.set({ webhook_token: newToken(), sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}), updated_at: nowIso }, { merge: true });
      await audit("settings.sms_webhook_rotated", "MSG91 delivery-report URL replaced (the old URL no longer works)", {});
      return done(await status({ accountId, isAdmin, includeTemplates: false }));
    }

    case "save_registry": {
      const entity = String(data.entity_id ?? "").replace(/[\s-]/g, "");
      const problem = dlt.entityIdProblem(entity);
      if (problem) throw bad(problem);
      const headers = dlt.splitHeaders(data.headers);
      if (headers.length > MAX_HEADERS) throw bad(`At most ${MAX_HEADERS} sender headers.`);
      for (const h of headers) {
        const p = dlt.headerProblem(h);
        if (p) throw bad(p);
      }
      await registryRef.set({ sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}), entity_id: entity, headers, updated_at: nowIso, updated_by: actor.uid || null }, { merge: true });
      await audit("settings.dlt_registry", `DLT entity ID and ${headers.length} sender header${headers.length === 1 ? "" : "s"} saved`, { headers });
      return done({ ok: true, entity_id: entity, headers });
    }

    case "list_templates":
      return { templates: (await store.listTemplates(accountId)).map(publicTemplate) };

    case "save_template": {
      const v = dlt.validateTemplate(data.template || {});
      if (!v.ok) throw bad(Object.values(v.errors)[0]);
      const newId = store.templateDocId(accountId, v.value.template_id);
      const oldId = data.template?.id ? String(data.template.id) : null;
      if (oldId && !oldId.startsWith(`${accountId}_`)) throw bad("That template belongs to another sub-account.");
      const clash = await db.collection(store.COLL.templates).doc(newId).get();
      if (clash.exists && newId !== oldId) throw bad(`DLT template ${v.value.template_id} is already saved here. Edit that one instead.`);
      if (!clash.exists) {
        const count = (await store.listTemplates(accountId)).length;
        if (count >= store.MAX_TEMPLATES) throw bad(`A sub-account can keep at most ${store.MAX_TEMPLATES} templates. Delete unused ones first.`);
      }
      const prevSnap = oldId ? await db.collection(store.COLL.templates).doc(oldId).get() : null;
      const prev = prevSnap?.exists && prevSnap.data().sub_account_id === accountId ? prevSnap : null;
      await db.collection(store.COLL.templates).doc(newId).set({
        ...v.value, sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}),
        source: prev?.exists ? prev.data().source || "manual" : clash.exists ? clash.data().source || "manual" : "manual",
        created_at: prev?.exists ? prev.data().created_at || nowIso : clash.exists ? clash.data().created_at || nowIso : nowIso,
        updated_at: nowIso, updated_by: actor.uid || null,
      });
      if (oldId && oldId !== newId && prev?.exists) await db.collection(store.COLL.templates).doc(oldId).delete();
      await audit("settings.dlt_template_saved", `DLT template ${v.value.template_id} (${v.value.name}) saved`, { template_id: v.value.template_id, category: v.value.category });
      return done({ ok: true, template: publicTemplate({ id: newId, ...v.value }) });
    }

    case "delete_template": {
      const id = String(data.id || "");
      if (!id.startsWith(`${accountId}_`)) throw bad("Template not found.");
      const ref = db.collection(store.COLL.templates).doc(id);
      const snap = await ref.get();
      const gone = snap.exists ? snap.data() : null;
      if (!gone || gone.sub_account_id !== accountId) throw new HttpsError("not-found", "Template not found.");
      await ref.delete();
      await audit("settings.dlt_template_deleted", `DLT template ${gone.template_id} deleted`, { template_id: gone.template_id });
      return done({ ok: true });
    }

    case "import_csv": {
      const csv = typeof data.csv === "string" ? data.csv : "";
      if (!csv.trim()) throw bad("Choose the CSV file exported from your DLT portal.");
      if (Buffer.byteLength(csv, "utf8") > MAX_CSV_BYTES) throw bad("The file is larger than 2 MB. Export only the approved templates.");
      const parsed = dlt.parseDltCsv(csv);
      if (parsed.error) throw bad(parsed.error);
      const existing = new Map((await store.listTemplates(accountId)).map((t) => [t.id, t]));
      let added = 0;
      let updated = 0;
      let unchanged = 0;
      const skipped = parsed.skipped.slice();
      const writes = [];
      for (const t of parsed.templates) {
        const id = store.templateDocId(accountId, t.template_id);
        const prev = existing.get(id);
        if (!prev && existing.size + added >= store.MAX_TEMPLATES) {
          skipped.push({ line: t.line, reason: `The sub-account already has ${store.MAX_TEMPLATES} templates.` });
          continue;
        }
        const next = {
          name: t.name, template_id: t.template_id, content: t.content, category: t.category,
          headers: t.headers.length ? t.headers : prev?.headers || [],
          msg91_template_id: t.msg91_template_id || prev?.msg91_template_id || "",
          msg91_vars: t.msg91_vars.length ? t.msg91_vars : prev && dlt.countVariables(prev.content) === dlt.countVariables(t.content) ? prev.msg91_vars || [] : [],
          active: prev ? prev.active !== false : true,
        };
        if (prev && ["name", "content", "category", "msg91_template_id"].every((k) => String(prev[k] ?? "") === String(next[k] ?? ""))
          && JSON.stringify(prev.headers || []) === JSON.stringify(next.headers) && JSON.stringify(prev.msg91_vars || []) === JSON.stringify(next.msg91_vars)) {
          unchanged += 1;
          continue;
        }
        writes.push({ id, doc: {
          ...next, sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}),
          source: prev ? prev.source || "csv" : "csv", created_at: prev?.created_at || nowIso, updated_at: nowIso, updated_by: actor.uid || null,
        } });
        if (prev) updated += 1;
        else added += 1;
      }
      for (let i = 0; i < writes.length; i += 400) {
        const batch = db.batch();
        for (const w of writes.slice(i, i + 400)) batch.set(db.collection(store.COLL.templates).doc(w.id), w.doc);
        await batch.commit();
      }
      const registry = await store.getRegistry(accountId);
      const entityMismatch = parsed.entityIds.length && registry?.entity_id && !parsed.entityIds.includes(registry.entity_id) ? parsed.entityIds[0] : null;
      await audit("settings.dlt_templates_imported", `DLT templates imported from CSV: ${added} added, ${updated} updated, ${skipped.length} skipped`, { added, updated, skipped: skipped.length });
      return done({
        ok: true, added, updated, unchanged, skipped: skipped.slice(0, 200), columns: parsed.columns,
        entity_ids: parsed.entityIds,
        ...(entityMismatch ? { warning: `The file is for entity ID ${entityMismatch}, but this sub-account's entity ID is ${registry.entity_id}.` } : {}),
      });
    }

    default:
      throw bad(`Unknown action "${action}".`);
  }
}

const smsSettings = onCall({ timeoutSeconds: 120, memory: "512MiB" }, handle);

module.exports = { smsSettings, handle, deps, publicTemplate };
