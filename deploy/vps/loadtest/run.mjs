#!/usr/bin/env node
/**
 * HTTP load test of the STAGING API from a workstation (no dependency: Node 22 fetch).
 *   STAGING_TOKEN=<stg1 token> node deploy/vps/loadtest/run.mjs --base https://<site>/staging/api \
 *     --contacts <big sub-account> --inbox <sub-account> --board <sub-account> [--seconds 30] [--concurrency 10,25]
 * Token: server/scripts/staging-token.mjs (STAGING_TEST_AUTH_SECRET; refused by the API outside staging).
 * READ-ONLY scenarios: list, search, inbox, thread, board. --workflow <sub-account> also measures workflow
 * throughput there (creates a tag-only workflow, bulk-enrolls the sub-account's contacts N times, waits until every
 * run finished, then deletes the workflow and the tags it added). Prints p50 / p95 / p99 per scenario as JSON + table.
 * Refuses a base URL without "/staging/".
 */
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const BASE = String(arg("base", "")).replace(/\/+$/, "");
const TOKEN = process.env.STAGING_TOKEN || "";
const SECONDS = Number(arg("seconds", 30));
const CONC = String(arg("concurrency", "10,25")).split(",").map(Number).filter((n) => n > 0);
const ACC = { contacts: arg("contacts"), inbox: arg("inbox"), board: arg("board"), workflow: arg("workflow") };
if (!BASE.includes("/staging/")) { console.error("refusing: --base must be the STAGING API (…/staging/api)"); process.exit(2); }
if (!TOKEN) { console.error("STAGING_TOKEN is not set"); process.exit(2); }

const H = { authorization: `Bearer ${TOKEN}` };
async function get(path) {
  const t = performance.now();
  const res = await fetch(`${BASE}${path}`, { headers: H });
  const body = await res.text();
  return { status: res.status, ms: performance.now() - t, body };
}
async function send(method, path, payload) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { ...H, "content-type": "application/json" }, body: JSON.stringify(payload ?? {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}
const json = async (path) => { const r = await get(path); if (r.status !== 200) throw new Error(`GET ${path} -> ${r.status} ${r.body.slice(0, 200)}`); return JSON.parse(r.body); };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null);

async function run(name, conc, next) {
  const lat = [];
  let errors = 0;
  const codes = {};
  const until = performance.now() + SECONDS * 1000;
  await Promise.all(Array.from({ length: conc }, async () => {
    while (performance.now() < until) {
      try {
        const r = await get(next());
        codes[r.status] = (codes[r.status] || 0) + 1;
        if (r.status === 200) lat.push(r.ms); else errors++;
      } catch { errors++; }
    }
  }));
  lat.sort((a, b) => a - b);
  const round = (v) => (v === null ? null : Math.round(v));
  return { scenario: name, concurrency: conc, requests: lat.length + errors, rps: Math.round(((lat.length + errors) / SECONDS) * 10) / 10, errors, codes,
    p50: round(pct(lat, 50)), p95: round(pct(lat, 95)), p99: round(pct(lat, 99)), max: round(lat[lat.length - 1] ?? null) };
}

async function discover() {
  const out = {};
  if (ACC.contacts) {
    const a = encodeURIComponent(ACC.contacts);
    const first = await json(`/v1/accounts/${a}/contacts?limit=200`);
    const cursors = [null];
    let c = first.nextCursor;
    for (let i = 0; i < 5 && c; i++) { cursors.push(c); c = (await json(`/v1/accounts/${a}/contacts?limit=200&cursor=${encodeURIComponent(c)}`)).nextCursor; }
    const terms = new Set();
    for (const x of first.contacts) {
      if (x.first_name && x.first_name.length >= 3) terms.add(x.first_name.slice(0, 4));
      if (x.email) terms.add(x.email.split("@")[0].slice(0, 6));
      if (x.phone) terms.add(String(x.phone).replace(/\D/g, "").slice(-6));
    }
    out.contacts = { a, cursors, terms: [...terms].filter(Boolean).slice(0, 200) };
  }
  if (ACC.inbox) {
    const a = encodeURIComponent(ACC.inbox);
    const inbox = await json(`/v1/accounts/${a}/conversations?limit=100`);
    out.inbox = { a, keys: inbox.conversations.map((c) => (c.contact_id ? c.contact_id : `n:${c.party_digits}`)).filter(Boolean) };
  }
  if (ACC.board) {
    const a = encodeURIComponent(ACC.board);
    const p = await json(`/v1/accounts/${a}/pipelines`);
    const only = arg("board-pipeline");
    out.board = { a, pipelines: p.pipelines.map((x) => x.id).filter((id) => !only || id === only) };
  }
  return out;
}

async function workflowThroughput(accountId, rounds = Number(arg("workflow-rounds", 20))) {
  const a = encodeURIComponent(accountId);
  const ids = [];
  let cursor = null;
  do {
    const r = await json(`/v1/accounts/${a}/contacts?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    ids.push(...r.contacts.map((c) => c.id));
    cursor = r.nextCursor;
  } while (cursor && ids.length < 500);
  const sid = () => Math.random().toString(36).slice(2, 10);
  const wf = (await send("POST", `/v1/accounts/${a}/workflows`, { workflow: { name: `Load test ${new Date().toISOString()}`, triggers: [{ id: sid(), type: "manual", config: {} }],
    steps: [{ id: sid(), kind: "action", type: "add_tag", config: { tag: "loadtest-wf" } }, { id: sid(), kind: "action", type: "remove_tag", config: { tag: "loadtest-wf" } }],
    settings: { allow_reenrollment: true } } })).workflow;
  await send("POST", `/v1/accounts/${a}/workflows/${wf.id}/publish`, {});
  const t0 = performance.now();
  let enrolled = 0;
  for (let i = 0; i < rounds; i++) {
    const r = await send("POST", `/v1/accounts/${a}/workflows/${wf.id}/enroll`, { contactIds: ids, source: "api" });
    enrolled += r.enrolled || 0;
    // the next round re-enrolls once the previous runs ended (one active run per contact)
    for (let k = 0; k < 600; k++) {
      const runs = await json(`/v1/accounts/${a}/workflow-runs?automation_id=${encodeURIComponent(wf.id)}&status=queued,waiting,running&limit=1`).catch(() => null);
      if (!runs || !(runs.runs || []).length) break;
      await new Promise((res) => setTimeout(res, 250));
    }
  }
  const seconds = (performance.now() - t0) / 1000;
  const runs = await json(`/v1/accounts/${a}/workflow-runs?automation_id=${encodeURIComponent(wf.id)}&limit=1`).catch(() => ({}));
  await send("DELETE", `/v1/accounts/${a}/workflows/${wf.id}`).catch((e) => console.warn(`cleanup: ${e.message}`));
  return { scenario: "workflow", contacts: ids.length, rounds, enrolled, seconds: Math.round(seconds * 10) / 10, runsPerSecond: Math.round((enrolled / seconds) * 10) / 10, sampleRun: runs.runs?.[0]?.status || null };
}

const results = [];
const rtt = [];
for (let i = 0; i < 10; i++) rtt.push((await get("/healthz")).ms);
rtt.sort((a, b) => a - b);
results.push({ scenario: "healthz (network baseline)", concurrency: 1, p50: Math.round(pct(rtt, 50)), p95: Math.round(pct(rtt, 95)) });
const d = await discover();
for (const conc of CONC) {
  if (d.contacts) {
    const { a, cursors, terms } = d.contacts;
    results.push(await run("contacts list (50/page, cursor)", conc, () => `/v1/accounts/${a}/contacts?limit=50${(() => { const c = pick(cursors); return c ? `&cursor=${encodeURIComponent(c)}` : ""; })()}`));
    results.push(await run("contacts list + total", conc, () => `/v1/accounts/${a}/contacts?limit=50&total=1`));
    results.push(await run("contacts search", conc, () => `/v1/accounts/${a}/contacts/search?q=${encodeURIComponent(pick(terms))}&limit=20`));
  }
  if (d.inbox) {
    const { a, keys } = d.inbox;
    results.push(await run("inbox (50)", conc, () => `/v1/accounts/${a}/conversations?limit=50`));
    if (keys.length) results.push(await run("thread", conc, () => `/v1/accounts/${a}/conversations/${encodeURIComponent(pick(keys))}/messages?limit=50`));
  }
  if (d.board?.pipelines.length) {
    const { a, pipelines } = d.board;
    results.push(await run("pipeline board", conc, () => `/v1/accounts/${a}/pipelines/${encodeURIComponent(pick(pipelines))}/board`));
  }
}
if (ACC.workflow) results.push(await workflowThroughput(ACC.workflow).catch((e) => ({ scenario: "workflow", error: e.message })));

console.log(JSON.stringify(results, null, 1));
console.table(results.map((r) => ({ scenario: r.scenario, conc: r.concurrency ?? "", rps: r.rps ?? r.runsPerSecond ?? "", p50: r.p50 ?? "", p95: r.p95 ?? "", p99: r.p99 ?? "", errors: r.errors ?? "" })));
