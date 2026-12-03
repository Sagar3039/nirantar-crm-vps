#!/usr/bin/env node
/**
 * Loads the read-only Firestore export (migration/firestore/export.mjs, NDJSON) into PostgreSQL.
 *
 *   tenancy     Users, Agency, SubAccount, TenantLock, SystemSettings   (server/src/repo/tenancy.js upserts)
 *   companies   Company                                                -> companies
 *   contacts    Contact                                                -> contacts
 *   recyclebin  RecycleBin (Contact_<id>, not expired)                  -> contacts with deleted_at (Recycle Bin)
 *   tags        SubAccount.tags_meta / tags, Tag, tags on contacts     -> account_tags
 *   activities  Activity (all of it: messages, calls, notes, tasks)     -> activities (migration 102: the one Activity table)
 *   conversations  TwilioCredentials, ConversationState, SmsInboundSeen, ScheduledMessage, CallRecording (lib/steps.mjs)
 *   workflows   Automation, AutomationVersion, AutomationRun (active runs)  -> 201_workflows.sql tables
 *   opportunities  Pipeline, Deal (+ legacy Opportunity), OpportunityView  -> 301_opportunities.sql tables
 *   intake      Form, CustomField, MetaConnection, LeadAdsForm, LeadAdsLead -> 302_public_intake.sql tables
 *   sites       Site, SitePage, SiteSlug, SiteDomain, UrlRedirect         -> 701_sites.sql tables (lib/sites.mjs)
 *   memberships Course, CourseModule, Lesson, Offer, Member, MemberAccess, LessonProgress -> 702_memberships.sql tables
 *   calendars   BookingCalendar, CalendarGroup, CalendarSchedule, CalendarPreferences, Appointment (blocked time too),
 *               CalendarConnections (metadata, no tokens), CalendarSecrets  -> calendar tables (lib/calendars.mjs)
 *   marketing   EmailTemplate, Campaign, CampaignRecipient, MediaFolder, MediaFile, storage manifest, suppressions (lib/marketing.mjs)
 *   apps        Document, DocumentTemplate, DocumentEvent, Review*, ReputationSettings, ChatWidget, ChatSession, AIAgent, AISuggestion, AIUsage (lib/apps.mjs)
 *   meta        WhatsAppConnection / Template / Thread, MetaThread, Social* (lib/meta.mjs; tokens not copied, nothing that would publish)
 *   records     SmartList, SmsTemplate, Snippet, SnippetFolder, Folder (workflow folders), Task, CountdownTimer, AdCampaign,
 *               Affiliate, VersionSnapshot -> account_records (lib/records.mjs, server/migrations/998_account_records.sql)
 *   support     SupportRequest, SupportMessage, Idea, IdeaVote, IdeaTag, IdeaComment, IdeaNote (platform-wide, always whole;
 *               lib/support.mjs, server/migrations/999_support_ideas.sql)
 *   tenancyextras  AccessRequest, AccountSnapshot, BrandSettings, SaasPlan, SaasSubscription, SaasSignup, PushDevice,
 *               System/bootstrap (lib/tenancyExtras.mjs; Firebase-zero: nothing of tenancy stays in Firestore)
 *
 * Idempotent: every row is upserted by its Firestore id and only rewritten when something changed, so a re-run with
 * the same export changes nothing and a re-run with a newer export applies the differences. The session runs with
 * `crm.suppress_outbox = on`, so no outbox events (audit, workflows, live updates) fire. Unknown fields stay in the
 * rows' jsonb (`extra` / `data`), rejected documents are counted with their reason, Firebase Storage links are
 * rewritten to the VPS files route (docs/vps/AUTH_STORAGE.md section 4).
 *
 * Usage (see migration/importer/README.md):
 *   node migration/importer/load.mjs --export <dir> --dry-run
 *   node migration/importer/load.mjs --export <dir> --local-pg C:\nirantar-migration-data\pg-local --migrate
 *   IMPORT_DATABASE_URL=... node migration/importer/load.mjs --export <dir> --expect-db nirantar_staging
 * Options: --sub-account <id>  --only tenancy,companies,contacts,recyclebin,tags,activities,conversations,workflows,opportunities,intake
 *   --batch 1000  --allow-partial  --keep-orphans  --files-base /api/v1/files/  --storage-manifest <file>
 *   --keep-scheduled (cutover: pending ScheduledMessage stay scheduled)  --all-runs (finished AutomationRun history too)
 *   Twilio secrets are sealed with CREDENTIALS_KEY from the environment (to-vps.sh reads the target's key from the VPS).
 *   --prune (delete rows of the loaded sub-accounts that are no longer in the export)  --report <file>  --via host:port
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readCollection, collectionState } from "./lib/ndjson.mjs";
import { newContext, mapContact, mapCompany, mapRecycleBin, cleanValue, TagCollector, CONTACT_COLUMNS, COMPANY_COLUMNS } from "./lib/map.mjs";
import { newStats as stepStats, loadActivities, loadConversations, loadWorkflows, loadOpportunities, loadIntake } from "./lib/steps.mjs";
import { openTarget, connectChecked, upsertSql, runUpsert, migrate, pg, assertOutsideGit } from "./lib/db.mjs";
import { upsertUserDoc, upsertAgencyDoc, upsertSubAccountDoc, setTenantLock, upsertPlatformSetting } from "../../server/src/repo/tenancy.js";
import { loadCalendars } from "./lib/calendars.mjs";
import { loadDocs, SITE_COLLECTIONS, MEMBERSHIP_COLLECTIONS } from "./lib/sites.mjs";
import { loadMarketing } from "./lib/marketing.mjs";
import { loadBilling } from "./lib/billing.mjs";
import { loadAdmin } from "./lib/admin.mjs";
import { loadApps } from "./lib/apps.mjs";
import { loadRecords } from "./lib/records.mjs";
import { loadSupport } from "./lib/support.mjs";
import { loadMeta } from "./lib/meta.mjs";
import { loadTenancyExtras } from "./lib/tenancyExtras.mjs";

/**
 * Importer bookkeeping (not an app table, so not a server migration): the Firestore createTime / updateTime of each
 * loaded document. The delta pass before a cutover exports documents changed after these times.
 */
const VERSIONS_DDL = `CREATE TABLE IF NOT EXISTS import_doc_versions (
  collection     text NOT NULL,
  id             text NOT NULL,
  sub_account_id text,
  create_time    timestamptz,
  update_time    timestamptz,
  export_name    text,
  loaded_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, id));
CREATE INDEX IF NOT EXISTS import_doc_versions_sub ON import_doc_versions (collection, sub_account_id, update_time DESC)`;
const VERSIONS_SQL = `INSERT INTO import_doc_versions (collection, id, sub_account_id, create_time, update_time, export_name)
  SELECT x.collection, x.id, x.sub_account_id, x.create_time, x.update_time, x.export_name
    FROM jsonb_to_recordset($1::jsonb) AS x(collection text, id text, sub_account_id text, create_time timestamptz, update_time timestamptz, export_name text)
  ON CONFLICT (collection, id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, create_time = EXCLUDED.create_time,
    update_time = EXCLUDED.update_time, export_name = EXCLUDED.export_name, loaded_at = now()
  WHERE (import_doc_versions.update_time, import_doc_versions.sub_account_id) IS DISTINCT FROM (EXCLUDED.update_time, EXCLUDED.sub_account_id)`;

export const STEPS = ["tenancy", "companies", "contacts", "recyclebin", "tags", "activities", "conversations", "workflows", "opportunities", "intake", "calendars", "marketing", "billing", "sites", "memberships", "admin", "apps", "meta", "records", "support", "tenancyextras"];
const TENANCY = ["Users", "Agency", "SubAccount", "TenantLock", "SystemSettings"];

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) o[k] = true;
    else { o[k] = next; i++; }
  }
  return o;
}

/** Reads the storage mirror manifest (object names only) so links to files that no longer exist can be counted. */
function knownObjects(file) {
  if (!file) return null;
  const set = new Set();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.name) set.add(r.name); } catch { /* skip */ }
  }
  return set;
}

function newStats() {
  return { read: 0, accepted: 0, inserted: 0, updated: 0, unchanged: 0, rejected: {}, skipped: {}, warnings: {}, extraFields: {}, rejectSamples: {} };
}
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
function reject(st, reason, id) {
  bump(st.rejected, reason);
  const s = (st.rejectSamples[reason] ||= []);
  if (s.length < 20 && id) s.push(id);
}
function accept(st, m, extraKey) {
  st.accepted++;
  for (const w of m.warnings || []) bump(st.warnings, w);
  const extra = m.row[extraKey];
  if (extra) for (const k of Object.keys(extra)) bump(st.extraFields, k);
}
function finishStats(st) {
  st.unchanged = st.accepted - st.inserted - st.updated;
  const top = Object.entries(st.extraFields).sort((a, b) => b[1] - a[1]);
  st.extraFieldNames = top.length;
  st.extraFields = Object.fromEntries(top.slice(0, 60));
  return st;
}

/**
 * Runs the load. `opts` as parsed from the command line; `log` gets progress lines (counts only, never values).
 * Returns the report object.
 */
export async function runLoad(opts, { log = console.log } = {}) {
  const dir = path.resolve(String(opts.export || ""));
  if (!opts.export || !fs.existsSync(dir)) throw new Error("--export <dir> (a Firestore export folder) is required.");
  const dry = !!opts.dryRun;
  const batchSize = Math.max(1, Number(opts.batch || 1000));
  const allowPartial = !!opts.allowPartial;
  const only = opts.only && opts.only !== true ? String(opts.only).split(",").map((s) => s.trim()) : STEPS;
  for (const s of only) if (!STEPS.includes(s)) throw new Error(`Unknown step ${s}; steps: ${STEPS.join(", ")}`);
  const onlySub = opts.subAccount && opts.subAccount !== true ? String(opts.subAccount) : null;
  if (opts.activityTypes) throw new Error("--activity-types is gone: the whole Activity collection loads into activities (migration 102).");
  if (opts.prune && (allowPartial || dry)) throw new Error("--prune needs finished collections and a real load (not --allow-partial / --dry-run).");

  const ctx = newContext({ onlySub, keepOrphans: !!opts.keepOrphans, files: { base: opts.filesBase && opts.filesBase !== true ? opts.filesBase : "/api/v1/files/", known: knownObjects(opts.storageManifest) } });
  const report = { startedAt: new Date().toISOString(), export: dir, mode: dry ? "dry-run" : "load", subAccount: onlySub, steps: only, collections: {}, notFinished: [] };

  // what is finished in the export
  const usable = (key) => {
    const st = collectionState(dir, key);
    if (!st.exists) return "missing";
    if (!st.done && !allowPartial) { if (!report.notFinished.includes(key)) report.notFinished.push(key); return "unfinished"; }
    return "ok";
  };

  // sub-accounts first: scope checks need them whatever the steps
  if (usable("SubAccount") !== "ok") throw new Error("SubAccount is missing or unfinished in the export.");
  const subDocs = [];
  for await (const r of readCollection(dir, "SubAccount", { allowPartial })) {
    if (r._bad || !r.id || !r.data) continue;
    subDocs.push(r);
    ctx.subAccounts.set(r.id, { agency_id: typeof r.data.agency_id === "string" ? r.data.agency_id : null });
  }
  if (onlySub && !ctx.subAccounts.has(onlySub)) throw new Error(`Sub-account ${onlySub} is not in the SubAccount export.`);

  let client = null;
  let stop = async () => {};
  if (!dry) {
    const t = await openTarget(opts);
    stop = t.stop;
    if (opts.migrate) {
      const pool = new pg.Pool({ connectionString: t.url, max: 1 });
      try { const applied = await migrate(pool); log(`migrations applied: ${applied.length}`); } finally { await pool.end(); }
    }
    const c = await connectChecked(t.url, { expectDb: opts.expectDb && opts.expectDb !== true ? opts.expectDb : null, allowProduction: !!opts.allowProduction, needTables: ["contacts", "companies", "account_tags", "activities", "users", "sub_accounts", "outbox", ...(only.includes("conversations") ? ["twilio_credentials", "conversation_states"] : []), ...(only.includes("workflows") ? ["automations", "automation_runs"] : []), ...(only.includes("opportunities") ? ["pipelines", "deals"] : []), ...(only.includes("intake") ? ["forms", "custom_field_defs"] : [])] });
    client = c.client;
    report.database = c.database;
    const kind = (await client.query("SELECT relkind FROM pg_class WHERE oid = to_regclass('contact_activities')")).rows[0]?.relkind;
    if (kind === "r") throw new Error(`Database "${c.database}" still has the contact_activities TABLE: run the server migrations (102) first.`);
    await client.query("SET crm.suppress_outbox = on");
    await client.query("SET synchronous_commit = off");
    await client.query("SET statement_timeout = 0");
    report.outboxBefore = Number((await client.query("SELECT coalesce(max(id), 0) AS m FROM outbox")).rows[0].m);
    await client.query(VERSIONS_DDL);
  }
  // Firestore createTime / updateTime of every loaded document (import_doc_versions), for the delta pass before cutover
  let versions = [];
  const exportName = path.basename(dir);
  const noteVersion = (collection, r, sub) => { if (client) versions.push({ collection, id: r.id, sub_account_id: sub || null, create_time: r.createTime || null, update_time: r.updateTime || null, export_name: exportName }); };
  const flushVersions = async () => {
    for (let i = 0; i < versions.length; i += 5000) await client.query(VERSIONS_SQL, [JSON.stringify(versions.slice(i, i + 5000))]);
    versions = [];
  };

  const tags = new TagCollector();
  const seen = { contacts: opts.prune ? new Set() : null, companies: opts.prune ? new Set() : null };

  try {
    /* ---- tenancy ---- */
    if (only.includes("tenancy")) {
      const missing = TENANCY.filter((k) => usable(k) !== "ok");
      if (missing.length) throw new Error(`Tenancy collections not usable: ${missing.join(", ")}`);
      if (client) await client.query("BEGIN");
      try {
        for (const key of TENANCY) {
          const st = (report.collections[key] = newStats());
          const lockIds = [];
          const docs = key === "SubAccount" ? subDocs : readCollection(dir, key, { allowPartial });
          for await (const r of docs) {
            st.read++;
            if (r._bad) { reject(st, r._bad); continue; }
            if (!r.id || !r.data || r.path !== `${key}/${r.id}`) { reject(st, `path is not ${key}/{id}`, r.id); continue; }
            const doc = cleanValue(r.data, ctx);
            st.accepted++;
            if (!client) continue;
            noteVersion(key, r, key === "SubAccount" ? r.id : typeof r.data.sub_account_id === "string" ? r.data.sub_account_id : null);
            if (key === "Users") await upsertUserDoc(client, r.id, doc);
            else if (key === "Agency") await upsertAgencyDoc(client, r.id, doc);
            else if (key === "SubAccount") await upsertSubAccountDoc(client, r.id, doc);
            else if (key === "TenantLock") { await setTenantLock(client, r.id, true, typeof doc.reason === "string" ? doc.reason : null); lockIds.push(r.id); }
            else if (key === "SystemSettings") await upsertPlatformSetting(client, r.id, doc);
            st.updated++; // tenancy rows are replaced as a whole ("upserted")
          }
          if (client) await flushVersions();
          if (key === "TenantLock" && client) {
            // a lock lifted in Firebase must not stay on the VPS
            const del = await client.query("DELETE FROM tenant_locks WHERE NOT (id = ANY($1::text[]))", [lockIds]);
            st.removedStale = del.rowCount;
          }
          st.upserted = st.updated; st.updated = 0;
          finishStats(st); st.unchanged = 0;
          log(`${key}: ${st.accepted} ${dry ? "valid" : "upserted"}${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}`);
        }
        if (client) await client.query("COMMIT");
      } catch (e) { if (client) await client.query("ROLLBACK").catch(() => {}); throw e; }
    }
    for (const r of subDocs) if (!onlySub || r.id === onlySub) tags.addSubAccount(r.id, r.data);

    /* ---- companies (also needed for contacts' company_id) ---- */
    const needCompanies = only.includes("companies") || only.includes("contacts") || only.includes("recyclebin");
    if (needCompanies && usable("Company") === "ok") {
      const st = (report.collections.Company = newStats());
      const sql = upsertSql("companies", COMPANY_COLUMNS, { bump: true });
      let batch = [];
      const flush = async () => {
        if (client && only.includes("companies")) { const r = await runUpsert(client, sql, batch); st.inserted += r.inserted; st.updated += r.updated; await flushVersions(); }
        batch = []; versions = [];
      };
      for await (const r of readCollection(dir, "Company", { allowPartial })) {
        st.read++;
        if (r._bad) { reject(st, r._bad); continue; }
        const m = mapCompany(r, ctx);
        if (m.skip) { bump(st.skipped, m.skip); continue; }
        if (m.reject) { reject(st, m.reject, r.id); continue; }
        accept(st, m, "extra");
        ctx.companies.set(m.row.id, m.row.sub_account_id);
        seen.companies?.add(m.row.id);
        noteVersion("Company", r, m.row.sub_account_id);
        batch.push(m.row);
        if (batch.length >= batchSize) await flush();
      }
      await flush();
      if (client && !only.includes("companies")) {
        // companies not loaded in this run: the ones already in the database count for company_id
        for (const x of (await client.query("SELECT id, sub_account_id FROM companies")).rows) ctx.companies.set(x.id, x.sub_account_id);
      }
      finishStats(st);
      if (!only.includes("companies")) report.collections.Company.note = "mapped only (step not selected)";
      log(`Company: read ${st.read}, accepted ${st.accepted}, inserted ${st.inserted}, updated ${st.updated}, rejected ${sum(st.rejected)}`);
    }

    /* ---- contacts and the Recycle Bin ---- */
    const contactPass = async (key, mapper, { binOnly }) => {
      const st = (report.collections[key] = newStats());
      const sql = binOnly
        ? upsertSql("contacts", CONTACT_COLUMNS, { bump: true, onlyWhere: "contacts.deleted_at IS NOT NULL" })
        : upsertSql("contacts", CONTACT_COLUMNS, { bump: true });
      let batch = [];
      let ids = new Set();
      const flush = async () => {
        if (client && batch.length) { const r = await runUpsert(client, sql, batch); st.inserted += r.inserted; st.updated += r.updated; await flushVersions(); }
        batch = []; ids = new Set();
      };
      let lastLog = Date.now();
      for await (const r of readCollection(dir, key, { allowPartial })) {
        st.read++;
        if (r._bad) { reject(st, r._bad); continue; }
        const m = mapper(r, ctx);
        if (m.skip) { bump(st.skipped, m.skip); continue; }
        if (m.reject) { reject(st, m.reject, r.id); continue; }
        if (ids.has(m.row.id)) await flush();
        accept(st, m, "extra");
        ids.add(m.row.id);
        tags.addContactTags(m.row.sub_account_id, m.row.tags); // Recycle Bin contacts too: a restore brings their tags back
        seen.contacts?.add(m.row.id);
        noteVersion(key, r, m.row.sub_account_id);
        batch.push(m.row);
        if (batch.length >= batchSize) await flush();
        if (Date.now() - lastLog > 15000) { lastLog = Date.now(); log(`  ${key}: ${st.read} read, ${st.accepted} accepted`); }
      }
      await flush();
      finishStats(st);
      log(`${key}: read ${st.read}, accepted ${st.accepted}, inserted ${st.inserted}, updated ${st.updated}, unchanged ${dry ? "-" : st.unchanged}, rejected ${sum(st.rejected)}, skipped ${sum(st.skipped)}`);
    };
    if (only.includes("contacts")) {
      if (usable("Contact") === "ok") await contactPass("Contact", (r) => mapContact(r, ctx), { binOnly: false });
      else log(`Contact: not loaded (${usable("Contact")})`);
    }
    if (only.includes("recyclebin")) {
      const u = usable("RecycleBin");
      if (u === "ok") await contactPass("RecycleBin", (r) => mapRecycleBin(r, ctx), { binOnly: true });
      else { report.collections.RecycleBin = { note: u === "missing" ? "not in the export (no deleted contacts kept)" : "export not finished" }; log(`RecycleBin: ${report.collections.RecycleBin.note}`); }
    }

    /* ---- prune: rows of the loaded sub-accounts that are gone from the export ---- */
    if (opts.prune && client) {
      const subs = onlySub ? [onlySub] : [...ctx.subAccounts.keys()];
      report.pruned = {};
      for (const [table, set, step] of [["contacts", seen.contacts, "contacts"], ["companies", seen.companies, "companies"]]) {
        if (!only.includes(step)) continue;
        await client.query(`CREATE TEMP TABLE IF NOT EXISTS import_seen (id text PRIMARY KEY)`);
        await client.query("TRUNCATE import_seen");
        const all = [...set];
        for (let i = 0; i < all.length; i += 10000) await client.query("INSERT INTO import_seen SELECT unnest($1::text[]) ON CONFLICT DO NOTHING", [all.slice(i, i + 10000)]);
        const del = await client.query(`DELETE FROM ${table} t WHERE t.sub_account_id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM import_seen s WHERE s.id = t.id)`, [subs]);
        report.pruned[table] = del.rowCount;
      }
      log(`pruned: ${JSON.stringify(report.pruned)}`);
    }

    /* ---- tags ---- */
    if (only.includes("tags")) {
      if (usable("Tag") === "ok") {
        for await (const r of readCollection(dir, "Tag", { allowPartial })) {
          if (r._bad || !r.data) continue;
          const sub = r.data.sub_account_id;
          if (!ctx.subAccounts.has(sub) || (onlySub && sub !== onlySub)) continue;
          tags.addTagDoc(r.data);
        }
      }
      if (!only.includes("contacts")) report.tagsNote = "tags on contacts were not read (contacts step not selected)";
      const rows = tags.rows();
      const st = (report.collections.account_tags = newStats());
      st.read = rows.length; st.accepted = rows.length; st.sources = tags.counts;
      if (client) {
        // the key is computed by PostgreSQL (crm_tag_key), exactly as the API does; one row per key
        const sql = `INSERT INTO account_tags (sub_account_id, tag_key, name, color, created_at)
          SELECT DISTINCT ON (x.sub_account_id, crm_tag_key(x.name)) x.sub_account_id, crm_tag_key(x.name), x.name, x.color, x.created_at
            FROM jsonb_to_recordset($1::jsonb) AS x(sub_account_id text, tag_key text, name text, color text, created_at timestamptz)
           WHERE crm_tag_key(x.name) <> ''
           ORDER BY x.sub_account_id, crm_tag_key(x.name)
          ON CONFLICT (sub_account_id, tag_key) DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color
           WHERE (account_tags.name, account_tags.color) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.color)
          RETURNING (xmax = 0) AS inserted`;
        for (let i = 0; i < rows.length; i += 5000) { const r = await runUpsert(client, sql, rows.slice(i, i + 5000)); st.inserted += r.inserted; st.updated += r.updated; }
      }
      finishStats(st);
      log(`account_tags: ${rows.length} tags (sources ${JSON.stringify(tags.counts)}), inserted ${st.inserted}, updated ${st.updated}`);
    }

    /* ---- activities: the whole Activity collection -> activities ---- */
    const stepArgs = { dir, client, ctx, report, usable, allowPartial, noteVersion, flushVersions, log, batchSize, keepScheduled: !!opts.keepScheduled, allRuns: !!opts.allRuns, credentialsKey: process.env.CREDENTIALS_KEY || "" };
    if (only.includes("activities")) {
      const u = usable("Activity");
      if (u !== "ok") { report.collections.Activity = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; log(`Activity: ${report.collections.Activity.note}`); }
      else {
        const st = (report.collections.Activity = stepStats());
        await loadActivities({ ...stepArgs, st });
        finishStats(st);
        log(`Activity: read ${st.read}, accepted ${st.accepted}, inserted ${st.inserted}, updated ${st.updated}, unchanged ${dry ? "-" : st.unchanged}, rejected ${sum(st.rejected)}, skipped ${sum(st.skipped)}`);
      }
    }
    /* ---- conversations, workflows, opportunities, intake (lib/steps.mjs), each in one transaction ---- */
    for (const [step, fn] of [["conversations", loadConversations], ["workflows", loadWorkflows], ["opportunities", loadOpportunities], ["intake", loadIntake]]) {
      if (!only.includes(step)) continue;
      if (client) await client.query("BEGIN");
      try {
        await fn(stepArgs);
        if (client) await client.query("COMMIT");
      } catch (e) { if (client) await client.query("ROLLBACK").catch(() => {}); throw e; }
    }

    /* ---- calendars (lib/calendars.mjs) ---- */
    const calendarTablesMissing = client && only.includes("calendars") && (await client.query("SELECT to_regclass('appointments') IS NULL AS missing")).rows[0].missing;
    if (calendarTablesMissing) {
      // asked for by name -> stop; part of a default run -> reported (the server migrations 401/402 are not applied yet)
      if (opts.only && opts.only !== true) throw new Error("The calendar tables are missing (run the server migrations first, or --migrate).");
      report.calendarsNote = "calendar tables missing (server migrations 401/402 not applied): calendars not loaded";
      log(report.calendarsNote);
    } else if (only.includes("calendars")) {
      await loadCalendars({
        client, ctx, report, log, batchSize, usable, newStats, reject, accept, bump, finishStats, noteVersion, flushVersions,
        readCollection: (key) => readCollection(dir, key, { allowPartial }),
      });
      if (client) await client.query("ANALYZE appointments; ANALYZE booking_calendars");
    }

    /* ---- marketing: email templates, campaigns, recipients, media, stored files, suppressions (lib/marketing.mjs) ---- */
    if (only.includes("marketing")) {
      const manifestLines = opts.storageManifest && opts.storageManifest !== true
        ? fs.readFileSync(opts.storageManifest, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } })
        : null;
      await loadMarketing({ dir, ctx, client, usable, readCollection, allowPartial, batchSize, newStats, reject, accept, finishStats, noteVersion, flushVersions, manifestLines, log, report });
    }

    /* ---- billing and payments (lib/billing.mjs) ---- */
    if (only.includes("billing")) await loadBilling({ dir, client, readCollection, usable, report, log, onlySub, cleanValue, ctx, allowPartial });
    /* ---- sites, memberships (lib/sites.mjs), each in one transaction ---- */
    for (const [step, plan] of [["sites", SITE_COLLECTIONS], ["memberships", MEMBERSHIP_COLLECTIONS]]) {
      if (!only.includes(step)) continue;
      if (client && (await client.query("SELECT to_regclass($1) IS NULL AS missing", [step === "sites" ? "sites" : "members"])).rows[0].missing) {
        if (opts.only && opts.only !== true) throw new Error(`The ${step} tables are missing (run the server migrations first, or --migrate).`);
        report[`${step}Note`] = `${step} tables missing (server migrations 701/702 not applied): not loaded`;
        log(report[`${step}Note`]);
        continue;
      }
      if (client) await client.query("BEGIN");
      try {
        await loadDocs({ plan, client, ctx, report, usable, readCollection: (key) => readCollection(dir, key, { allowPartial }), newStats: stepStats, reject, bump, noteVersion, flushVersions, log });
        if (client) await client.query("COMMIT");
      } catch (e) { if (client) await client.query("ROLLBACK").catch(() => {}); throw e; }
    }
    /* ---- admin: AuditLog, Notification, SubAccountInvitations, CustomValue + report roll-ups recomputed (lib/admin.mjs) ---- */
    if (only.includes("admin")) await loadAdmin({ dir, client, readCollection, usable, report, log, onlySub, cleanValue, ctx, allowPartial, batchSize, rollups: !opts.noRollups });
    if (only.includes("tenancyextras")) await loadTenancyExtras({ dir, client, readCollection, usable, report, log, onlySub, cleanValue, ctx, allowPartial });

    /* ---- documents, reputation, live chat, AI agents (lib/apps.mjs, docs/vps/APPS.md) ---- */
    if (only.includes("apps")) await loadApps({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, noteVersion, flushVersions, log, report });

    /* ---- WhatsApp Cloud API, Messenger / Instagram threads, Social Planner (lib/meta.mjs, docs/vps/META.md) ---- */
    if (only.includes("meta")) await loadMeta({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, noteVersion, flushVersions, log, report });

    /* ---- smart lists, SMS templates, snippets, workflow folders, tasks, ... (lib/records.mjs) ---- */
    if (only.includes("records")) {
      if (client && (await client.query("SELECT to_regclass('account_records') IS NULL AS missing")).rows[0].missing) {
        if (opts.only && opts.only !== true) throw new Error("The account_records table is missing (run the server migrations first, or --migrate).");
        report.recordsNote = "account_records missing (server migration 998 not applied): not loaded";
        log(report.recordsNote);
      } else {
        await loadRecords({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, noteVersion, flushVersions, log, report });
      }
    }

    /* ---- customer support + suggestions board (lib/support.mjs): platform-wide, a --sub-account load still loads all ---- */
    if (only.includes("support")) {
      if (client && (await client.query("SELECT to_regclass('app_support_requests') IS NULL AS missing")).rows[0].missing) {
        if (opts.only && opts.only !== true) throw new Error("The support tables are missing (run the server migrations first, or --migrate).");
        report.supportNote = "support tables missing (server migration 999 not applied): not loaded";
        log(report.supportNote);
      } else {
        await loadSupport({ dir, ctx: { ...ctx, onlySub: null }, client, usable, readCollection, allowPartial, newStats, reject, finishStats, log, report });
      }
    }

    if (client) {
      report.outboxAfter = Number((await client.query("SELECT coalesce(max(id), 0) AS m FROM outbox")).rows[0].m);
      report.outboxEventsWritten = report.outboxAfter - report.outboxBefore;
      await client.query("ANALYZE contacts; ANALYZE companies; ANALYZE account_tags; ANALYZE activities; ANALYZE conversations");
    }
  } finally {
    if (client) await client.end().catch(() => {});
    await stop();
  }
  const u = ctx.urls.stats;
  report.storageLinks = { stringsRewritten: u.strings, links: u.links, missingFiles: u.missing };
  report.finishedAt = new Date().toISOString();
  return report;
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

export function writeReport(report, file, dir) {
  const out = file && file !== true ? path.resolve(file) : path.join(path.resolve(dir, "..", "..", "importer-reports"), `load-${report.startedAt.replace(/[:.]/g, "-").slice(0, 19)}${report.mode === "dry-run" ? "-dry" : ""}.json`);
  assertOutsideGit(path.dirname(out));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  return out;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  runLoad(opts)
    .then((report) => {
      const file = writeReport(report, opts.report, opts.export);
      console.log(`\n${report.mode} finished in ${Math.round((Date.now() - t0) / 1000)} s; outbox events written: ${report.outboxEventsWritten ?? "-"}; storage links rewritten: ${report.storageLinks.links} (missing files ${report.storageLinks.missingFiles})`);
      if (report.notFinished.length) console.log(`not finished in the export (skipped): ${report.notFinished.join(", ")}`);
      console.log(`report: ${file}`);
    })
    .catch((e) => { console.error(`load failed: ${e.message}`); process.exitCode = 1; });
}
