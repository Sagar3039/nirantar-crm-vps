/**
 * Staging network isolation (docs/vps/STAGING.md "Network isolation"): no staging container may join production's
 * "backend" or "web" network, directly or through the x-app anchor, under any key name that maps to
 * nirantar_backend / nirantar_web. Staging gets only stagingdb (internal, its postgres), staging_web (internal,
 * shared with Caddy alone) and stagingout (its own way out). Production's side: only Caddy joins staging_web.
 * health.sh also checks the running containers.
 * A small reader for the two compose files (block maps, inline [a, b] lists, "- a" lists, the <<: *app anchor) keeps
 * the test free of a YAML dependency; the self-test below proves it catches a staging service put back on backend.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const VPS = path.resolve(here, "../../deploy/vps");
const read = (f) => readFileSync(path.join(VPS, f), "utf8").replace(/\r\n/g, "\n");

const indentOf = (l) => l.match(/^ */)[0].length;
const strip = (l) => l.replace(/\s+#.*$/, "");

// lines of the block that starts after line i (children indented deeper than `ind`)
function block(lines, i, ind) {
  const out = [];
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim() || l.trim().startsWith("#")) continue;
    if (indentOf(l) <= ind) break;
    out.push(l);
  }
  return out;
}

// networks named by a block (a service or the x-app anchor): inline list, "- x" list, or map keys
function networksIn(blockLines) {
  const ind = Math.min(...blockLines.map(indentOf));
  for (let k = 0; k < blockLines.length; k++) {
    const l = strip(blockLines[k]);
    if (indentOf(l) !== ind) continue;
    const m = l.match(/^\s*networks:\s*(.*)$/);
    if (!m) continue;
    if (m[1].startsWith("[")) return m[1].replace(/[[\]\s]/g, "").split(",").filter(Boolean);
    const sub = block(blockLines, k, ind);
    const subInd = Math.min(...sub.map(indentOf));
    return sub.filter((s) => indentOf(s) === subInd).map((s) => strip(s).trim().replace(/^- /, "").replace(/:$/, ""));
  }
  return null;
}

function parseCompose(text) {
  const lines = text.split("\n");
  const top = (name) => lines.findIndex((l) => l === `${name}:` || l.startsWith(`${name}: `));
  const anchors = {};
  lines.forEach((l, i) => {
    const m = l.match(/^([\w-]+): &(\w+)/);
    if (m) anchors[m[2]] = networksIn(block(lines, i, 0));
  });
  const services = {};
  const si = top("services");
  for (let i = si + 1; i < lines.length && (indentOf(lines[i]) > 0 || !lines[i].trim() || lines[i].trim().startsWith("#")); i++) {
    const m = lines[i].match(/^ {2}([\w-]+):\s*$/);
    if (!m) continue;
    const body = block(lines, i, 2);
    let nets = networksIn(body);
    if (!nets) {
      const a = body.map((l) => l.match(/<<:\s*\*(\w+)/)).find(Boolean);
      nets = a ? anchors[a[1]] : null;
    }
    services[m[1]] = { networks: nets || ["default"], body: body.join("\n") };
  }
  const networks = {};
  const ni = top("networks");
  if (ni >= 0) {
    for (let i = ni + 1; i < lines.length && (indentOf(lines[i]) > 0 || !lines[i].trim() || lines[i].trim().startsWith("#")); i++) {
      const m = lines[i].match(/^ {2}([\w-]+):\s*$/);
      if (!m) continue;
      const body = block(lines, i, 2).map(strip).join("\n");
      networks[m[1]] = { internal: /internal:\s*true/.test(body), external: /external:\s*true/.test(body), name: body.match(/name:\s*(\S+)/)?.[1] || null };
    }
  }
  return { services, networks };
}

const PROD_NETS = ["nirantar_backend", "nirantar_web"];
// every way a staging service could end up on a production network
function stagingViolations(text) {
  const { services, networks } = parseCompose(text);
  const bad = [];
  for (const [svc, { networks: nets }] of Object.entries(services)) {
    for (const n of nets) {
      const real = networks[n]?.name || n;
      if (["backend", "web", "default", ...PROD_NETS].includes(n) || PROD_NETS.includes(real)) bad.push(`${svc} -> ${n} (${real})`);
      if (!networks[n]) bad.push(`${svc} -> ${n} (not declared)`);
    }
  }
  for (const [n, v] of Object.entries(networks)) if (PROD_NETS.includes(v.name)) bad.push(`network ${n} is ${v.name}`);
  return bad;
}

test("no staging service joins production's backend or web network (directly, by alias name, or via x-app)", () => {
  const text = read("staging/docker-compose.yml");
  const { services } = parseCompose(text);
  assert.deepEqual(Object.keys(services).sort(), ["staging-api", "staging-migrate", "staging-postgres", "staging-worker"]);
  assert.deepEqual(stagingViolations(text), []);
  assert.doesNotMatch(text, /nirantar_backend|nirantar_web\b/);
});

test("staging gets exactly what it needs: postgres on stagingdb; api also staging_web + stagingout; worker stagingout", () => {
  const { services, networks } = parseCompose(read("staging/docker-compose.yml"));
  assert.deepEqual(services["staging-postgres"].networks, ["stagingdb"]);
  assert.deepEqual(services["staging-migrate"].networks, ["stagingdb"]);
  assert.deepEqual(services["staging-api"].networks.sort(), ["staging_web", "stagingdb", "stagingout"]);
  assert.deepEqual(services["staging-worker"].networks.sort(), ["stagingdb", "stagingout"]);
  assert.equal(networks.stagingdb.internal, true);
  assert.deepEqual(networks.staging_web, { internal: false, external: true, name: "nirantar_staging_web" });
  assert.equal(networks.stagingout.external, false);
  assert.doesNotMatch(services["staging-postgres"].body, /ports:/);
});

test("production side: only Caddy joins staging_web, which is internal; postgres stays on backend only", () => {
  const { services, networks } = parseCompose(read("docker-compose.yml"));
  assert.equal(networks.staging_web.internal, true);
  for (const [svc, { networks: nets }] of Object.entries(services)) {
    if (svc === "caddy") assert.deepEqual(nets.sort(), ["staging_web", "web"]);
    else assert.ok(!nets.includes("staging_web"), `${svc} joined staging_web`);
  }
  assert.deepEqual(services.postgres.networks, ["backend"]);
  const g = parseCompose(read("glitchtip/docker-compose.yml"));
  for (const [svc, { networks: nets }] of Object.entries(g.services)) {
    assert.ok(!nets.some((n) => /staging/.test(n) || /staging/.test(g.networks[n]?.name || "")), `glitchtip ${svc} on a staging network`);
  }
});

test("self-test: the check catches a staging service put back on production's networks", () => {
  const text = read("staging/docker-compose.yml");
  const viaAnchor = text.replace("  networks: [stagingdb]\n  stop_grace_period", "  networks: [stagingdb, backend]\n  stop_grace_period");
  assert.notEqual(viaAnchor, text);
  assert.ok(stagingViolations(viaAnchor).some((v) => v.startsWith("staging-migrate -> backend")));
  const aliased = text.replace("    networks: [stagingdb, stagingout]", "    networks: [stagingdb, stagingout, prod]")
    .replace("\n  stagingout:", "\n  prod:\n    external: true\n    name: nirantar_web\n  stagingout:");
  assert.notEqual(aliased, text);
  assert.ok(stagingViolations(aliased).some((v) => v.includes("(nirantar_web)")));
  const blockList = text.replace("    networks: [stagingdb, staging_web, stagingout]", "    networks:\n      - stagingdb\n      - web");
  assert.ok(stagingViolations(blockList).some((v) => v.startsWith("staging-api -> web")));
  const noNets = text.replace("    networks: [stagingdb, stagingout]\n", "");
  assert.notEqual(noNets, text);
  assert.deepEqual(stagingViolations(noNets), []); // the worker falls back to x-app's [stagingdb]: still isolated
});

test("health.sh warns when a running staging container is on production's backend or web", () => {
  const h = read("health.sh");
  assert.ok(h.includes("nirantar_backend|nirantar_web"), "health.sh network check missing");
  assert.match(h, /res WARN staging-net/);
});

test("rollout.sh refuses a staging release while the isolated staging's database is still in production's postgres", () => {
  const r = read("rollout.sh");
  assert.ok(r.includes(`if [ "$env" = staging ] && ! grep -q 'name: nirantar_backend' "$DIR/docker-compose.yml" && [ ! -e /etc/nirantar/staging-own-pg ]; then`));
  assert.ok(r.indexOf("run staging/staging-db.sh move first") < r.indexOf('dc run --rm --no-deps "$MIGRATE"'));
});

test("staging-db.sh is executable on the VPS (install.sh chmods it; the runbook runs it directly)", () => {
  assert.match(read("install.sh"), /^chmod 700 \.\/\*\.sh postgres\/roles\.sh staging\/\*\.sh;/m);
});
