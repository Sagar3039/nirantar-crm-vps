/**
 * Staging off production's PostgreSQL (docs/vps/STAGING.md):
 *  - deploy/vps/staging/staging-db.sh move / back / drop-old / pause / resume, run for real against a stand-in
 *    `docker` that records every call: the copy goes production postgres -> staging-postgres, staging is stopped
 *    first, the env files are only switched after the copy matches the original, and every refusal changes nothing;
 *  - deploy/vps/postgres/roles.sh sends the staging roles / database / grants to staging-postgres once moved, and
 *    never creates nirantar_staging in production's cluster again;
 *  - staging-postgres is capped (memory incl. page cache, CPU), off the production "backend" network, never started by
 *    a plain `up`; health.sh knows "moved" and "paused".
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync, copyFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const VPS = path.resolve(here, "../../deploy/vps");
const bashOk = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
const skip = !bashOk && "no bash";
const fwd = (p) => p.replace(/\\/g, "/");

const FP = "tables 412\nmigrations 300\ncontacts 405792\nactivities 900000\naudit_entries 2000000";
const API_URL = "DATABASE_URL=postgres://nirantar_staging_api:s3cret@postgres:5432/nirantar_staging";
const MIG_URL = "DATABASE_URL=postgres://nirantar_staging:0wner@postgres:5432/nirantar_staging";

// A stand-in `docker`: one line per call in calls.log ("PROD|STG|- <args>"), stdin of psql calls appended after it.
// Fingerprint queries answer $FP_PROD / $FP_STG; "SELECT 1 FROM pg_database" answers $PROD_HAS_DB.
const STUB = [
  "#!/usr/bin/env bash",
  'log="$STUB_DIR/calls.log"',
  'case " $* " in *" staging-postgres "*) who=STG ;; *" exec "*) who=PROD ;; *) who=- ;; esac',
  'echo "$who $*" >> "$log"',
  'case " $* " in',
  '  *" network inspect "*) [ -z "$STUB_NO_NET" ] || exit 1 ;;',
  '  *" inspect "*) echo healthy ;;',
  '  *" ps -q "*) echo cid123 ;;',
  '  *" pg_dump "*) echo DUMPDATA ;;',
  '  *" pg_restore "*) cat > /dev/null; [ -z "$RESTORE_FAILS" ] || exit 1 ;;',
  '  *" psql "*)',
  '    case " $* " in',
  '      *"SELECT 1 FROM pg_database"*) echo "$PROD_HAS_DB" ;;',
  '      *" -Atc "*) echo 2604 MB ;;',
  '      *)',
  '        input=$(cat); printf "%s\\n" "$input" | sed "s/^/    | /" >> "$log"',
  '        case "$input" in *"FROM public.contacts"*) if [ $who = STG ]; then printf "%s\\n" "$FP_STG"; else printf "%s\\n" "$FP_PROD"; fi ;; esac ;;',
  '    esac ;;',
  "esac",
  "exit 0",
].join("\n");

// compose "isolated" = this repo's staging compose file; "shared" = the set-up before it (staging on production's backend)
const SHARED_COMPOSE = ["networks:", "  backend:", "    external: true", "    name: nirantar_backend", ""].join("\n");
function setup({ moved = false, paused = false, apiUrl = API_URL, compose = "isolated" } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "stgdb-"));
  for (const d of ["bin", "deploy/staging", "deploy/postgres", "etc", "state"]) mkdirSync(path.join(dir, d), { recursive: true });
  writeFileSync(path.join(dir, "bin/docker"), STUB + "\n");
  chmodSync(path.join(dir, "bin/docker"), 0o755);
  copyFileSync(path.join(VPS, "staging/staging-db.sh"), path.join(dir, "deploy/staging/staging-db.sh"));
  if (compose === "isolated") copyFileSync(path.join(VPS, "staging/docker-compose.yml"), path.join(dir, "deploy/staging/docker-compose.yml"));
  else writeFileSync(path.join(dir, "deploy/staging/docker-compose.yml"), SHARED_COMPOSE);
  writeFileSync(path.join(dir, "deploy/postgres/roles.sh"), `#!/usr/bin/env bash\necho "ROLES own=$ROLES_STAGING_OWN" >> '${fwd(path.join(dir, "calls.log"))}'\n`);
  chmodSync(path.join(dir, "deploy/postgres/roles.sh"), 0o755);
  writeFileSync(path.join(dir, "etc/staging-api.env"), `PORT=8081\n${apiUrl}\nPG_POOL_MAX=5\n`);
  writeFileSync(path.join(dir, "etc/staging-migrate.env"), `${MIG_URL}\n`);
  if (moved) writeFileSync(path.join(dir, "etc/staging-own-pg"), "");
  if (paused) writeFileSync(path.join(dir, "state/staging.paused"), "2026-12-06T10:00:00+05:30\n");
  return dir;
}

function run(dir, args, env = {}) {
  const r = spawnSync("bash", [fwd(path.join(dir, "deploy/staging/staging-db.sh")), ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`, STUB_DIR: fwd(dir),
      SDB_DEPLOY: fwd(path.join(dir, "deploy")), SDB_ETC: fwd(path.join(dir, "etc")), SDB_STATE_DIR: fwd(path.join(dir, "state")),
      SDB_DATA: fwd(path.join(dir, "pgdata")), SDB_DATA_OWNER: "", SDB_WAIT: "4", FP_PROD: FP, FP_STG: FP, PROD_HAS_DB: "1", ...env },
  });
  const read = (f) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), "utf8") : null);
  return { status: r.status, out: r.stdout + r.stderr, calls: read("calls.log") || "", read, has: (f) => existsSync(path.join(dir, f)) };
}

describe("staging-db.sh", { skip }, () => {
  test("move: staging stopped, copy prod postgres -> staging-postgres, checked, roles, env switched, marker, staging restarted", () => {
    const dir = setup();
    const r = run(dir, ["move"]);
    assert.equal(r.status, 0, r.out);
    const lines = r.calls.split("\n");
    const at = (re) => lines.findIndex((l) => re.test(l));
    const stop = at(/^- compose .* stop staging-api staging-worker/);
    const up = at(/^STG compose .* up -d staging-postgres/);
    const dump = at(/^PROD compose .*docker-compose\.yml exec -T postgres pg_dump -U postgres -Fc -Z 1 nirantar_staging/);
    const restore = at(/^STG compose .* exec -T staging-postgres pg_restore -U postgres -d nirantar_staging --exit-on-error/);
    const roles = at(/^ROLES own=1$/);
    const restart = at(/^- compose .* up -d --no-deps --force-recreate staging-api staging-worker/);
    for (const [n, i] of Object.entries({ stop, up, dump, restore, roles, restart })) assert.ok(i >= 0, `${n} missing:\n${r.calls}`);
    // dump and restore run at the same time (a pipe), so only both of them sit between "up" and "roles"
    assert.ok(stop < up && up < Math.min(dump, restore) && Math.max(dump, restore) < roles && roles < restart, r.calls);
    assert.ok(r.calls.includes("CREATE DATABASE nirantar_staging OWNER nirantar_staging TEMPLATE template0"));
    // the staging compose file always carries the ownpg profile, or staging-postgres would be unknown to compose
    assert.ok(lines.filter((l) => l.includes("staging/docker-compose.yml")).every((l) => l.includes("--profile ownpg")));
    assert.equal(r.read("etc/staging-api.env"), `PORT=8081\n${API_URL.replace("@postgres:", "@staging-postgres:")}\nPG_POOL_MAX=5\n`);
    assert.equal(r.read("etc/staging-migrate.env"), `${MIG_URL.replace("@postgres:", "@staging-postgres:")}\n`);
    assert.equal(r.read("etc/staging-api.env.before-staging-postgres"), `PORT=8081\n${API_URL}\nPG_POOL_MAX=5\n`);
    assert.ok(r.has("etc/staging-own-pg"));
    assert.ok(!r.out.includes("s3cret") && !r.calls.includes("s3cret"), "a password was printed or passed on a command line");
    rmSync(dir, { recursive: true, force: true });
  });

  test("move: a copy that does not match the original leaves staging on production's copy", () => {
    const dir = setup();
    const r = run(dir, ["move"], { FP_STG: FP.replace("contacts 405792", "contacts 405000") });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /copy differs from the original/);
    assert.match(r.out, /contacts 405000/);
    assert.equal(r.read("etc/staging-api.env"), `PORT=8081\n${API_URL}\nPG_POOL_MAX=5\n`);
    assert.ok(!r.has("etc/staging-own-pg"));
    assert.ok(!r.calls.includes("ROLES"));
    rmSync(dir, { recursive: true, force: true });
  });

  test("move: a failed restore stops before anything is switched", () => {
    const dir = setup();
    const r = run(dir, ["move"], { RESTORE_FAILS: "1" });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /copy failed \(pg_dump 0, pg_restore 1\)/);
    assert.ok(!r.has("etc/staging-own-pg"));
    assert.ok(!r.has("etc/staging-api.env.before-staging-postgres"));
    rmSync(dir, { recursive: true, force: true });
  });

  test("move refuses (and touches nothing) when already moved, paused, or the env file points elsewhere", () => {
    for (const [opts, msg] of [[{ moved: true }, /already moved/], [{ paused: true }, /paused/],
      [{ apiUrl: "DATABASE_URL=postgres://x:y@db.example:5432/nirantar_staging" }, /does not point at postgres:5432/]]) {
      const dir = setup(opts);
      const r = run(dir, ["move"]);
      assert.notEqual(r.status, 0);
      assert.match(r.out, msg);
      assert.ok(!/ (stop|pg_dump|up -d)/.test(r.calls), r.calls);
      if (opts.apiUrl) {
        assert.ok(!r.has("etc/staging-api.env.before-staging-postgres"));
        assert.ok(!r.has("etc/staging-own-pg"));
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("back: env files point at production's postgres again, marker gone, staging-postgres stopped; refused once the old copy is dropped", () => {
    const dir = setup({ moved: true, compose: "shared", apiUrl: API_URL.replace("@postgres:", "@staging-postgres:") });
    writeFileSync(path.join(dir, "etc/staging-migrate.env"), `${MIG_URL.replace("@postgres:", "@staging-postgres:")}\n`);
    const gone = run(dir, ["back"], { PROD_HAS_DB: "" });
    assert.notEqual(gone.status, 0);
    assert.match(gone.out, /drop-old ran/);
    const r = run(dir, ["back"]);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.read("etc/staging-api.env"), `PORT=8081\n${API_URL}\nPG_POOL_MAX=5\n`);
    assert.equal(r.read("etc/staging-migrate.env"), `${MIG_URL}\n`);
    assert.ok(!r.has("etc/staging-own-pg"));
    assert.match(r.calls, /STG compose .* stop staging-postgres/);
    rmSync(dir, { recursive: true, force: true });
  });

  test("drop-old: only after a move, only with --yes, only after 7 days, and only in production's cluster", () => {
    const notMoved = setup();
    assert.match(run(notMoved, ["drop-old", "--yes"]).out, /refusing/);
    rmSync(notMoved, { recursive: true, force: true });
    const dir = setup({ moved: true });
    const noYes = run(dir, ["drop-old"]);
    assert.notEqual(noYes.status, 0);
    assert.match(noYes.out, /for good; run: staging-db.sh drop-old --yes/);
    const fresh = run(dir, ["drop-old", "--yes"]);
    assert.notEqual(fresh.status, 0);
    assert.match(fresh.out, /moved only 0 day\(s\) ago/);
    assert.ok(!fresh.calls.includes("DROP DATABASE"));
    const old = (Date.now() - 8 * 86_400_000) / 1000;
    utimesSync(path.join(dir, "etc/staging-own-pg"), old, old);
    const r = run(dir, ["drop-old", "--yes"]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.calls, /^PROD compose .*docker-compose\.yml exec -T postgres psql .* -c DROP DATABASE IF EXISTS nirantar_staging WITH \(FORCE\)$/m);
    assert.ok(!/^STG .*DROP DATABASE/m.test(r.calls));
    rmSync(dir, { recursive: true, force: true });
  });

  test("pause / resume: flag file for health.sh; staging-postgres stopped and started only once moved", () => {
    const shared = setup({ compose: "shared" });
    const p = run(shared, ["pause"]);
    assert.equal(p.status, 0, p.out);
    assert.ok(p.has("state/staging.paused"));
    assert.match(p.calls, /stop staging-api staging-worker/);
    assert.ok(!p.calls.includes("stop staging-postgres"));
    const r = run(shared, ["resume"]);
    assert.equal(r.status, 0, r.out);
    assert.ok(!r.has("state/staging.paused"));
    assert.ok(!r.calls.includes("up -d staging-postgres"));
    rmSync(shared, { recursive: true, force: true });

    const own = setup({ moved: true });
    assert.match(run(own, ["pause"]).calls, /STG compose .* stop staging-postgres/);
    const r2 = run(own, ["resume"]);
    assert.equal(r2.status, 0, r2.out);
    const c = r2.calls.split("\n");
    assert.ok(c.findIndex((l) => l.includes("up -d staging-postgres")) < c.findIndex((l) => l.includes("up -d --no-deps staging-api staging-worker")));
    rmSync(own, { recursive: true, force: true });
  });
});

function roles(moved) {
  const dir = mkdtempSync(path.join(tmpdir(), "roles-"));
  for (const d of ["bin", "deploy/postgres", "deploy/staging", "etc"]) mkdirSync(path.join(dir, d), { recursive: true });
  writeFileSync(path.join(dir, "bin/docker"), STUB + "\n");
  chmodSync(path.join(dir, "bin/docker"), 0o755);
  copyFileSync(path.join(VPS, "postgres/roles.sh"), path.join(dir, "deploy/postgres/roles.sh"));
  writeFileSync(path.join(dir, "deploy/postgres/rls-leakproof.sql"), "-- leakproof\n");
  writeFileSync(path.join(dir, "etc/postgres.env"), "APP_DB_PASSWORD=appPW1\n");
  writeFileSync(path.join(dir, "etc/db-roles.env"), "API_DB_PASSWORD=apiPW2\nSTAGING_OWNER_DB_PASSWORD=stgOwnPW3\nSTAGING_API_DB_PASSWORD=stgApiPW4\n");
  if (moved) writeFileSync(path.join(dir, "etc/staging-own-pg"), "");
  const r = spawnSync("bash", [fwd(path.join(dir, "deploy/postgres/roles.sh"))], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`, STUB_DIR: fwd(dir),
      ROLES_DEPLOY_DIR: fwd(path.join(dir, "deploy")), ROLES_ETC: fwd(path.join(dir, "etc")) },
  });
  const calls = existsSync(path.join(dir, "calls.log")) ? readFileSync(path.join(dir, "calls.log"), "utf8") : "";
  rmSync(dir, { recursive: true, force: true });
  // split the log into one block per docker call: { who, args, sql }
  const blocks = [];
  for (const l of calls.split("\n")) {
    if (l.startsWith("    | ")) blocks.at(-1).sql += l.slice(6) + "\n";
    else if (l) blocks.push({ who: l.split(" ")[0], args: l, sql: "" });
  }
  return { status: r.status, out: r.stdout + r.stderr, blocks };
}

describe("staging-db.sh with the isolated staging network", { skip }, () => {
  test("move refuses, changing nothing, until the production project has made nirantar_staging_web", () => {
    const dir = setup();
    const r = run(dir, ["move"], { STUB_NO_NET: "1" });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /nirantar_staging_web is missing: push the compose files first/);
    assert.ok(!/ (stop|pg_dump|up -d)/.test(r.calls), r.calls);
    assert.ok(!r.has("etc/staging-own-pg"));
    rmSync(dir, { recursive: true, force: true });
  });

  test("back refuses once staging is isolated (it could not reach production's postgres)", () => {
    const dir = setup({ moved: true, apiUrl: API_URL.replace("@postgres:", "@staging-postgres:") });
    const r = run(dir, ["back"]);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /isolated from production's network/);
    assert.ok(r.has("etc/staging-own-pg"));
    assert.ok(r.read("etc/staging-api.env").includes("@staging-postgres:"));
    rmSync(dir, { recursive: true, force: true });
  });

  test("resume refuses while the database is still in production's postgres; works once moved", () => {
    const dir = setup({ paused: true });
    const r = run(dir, ["resume"]);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /run staging-db.sh move/);
    assert.ok(r.has("state/staging.paused"));
    rmSync(dir, { recursive: true, force: true });
    const moved = setup({ moved: true, paused: true });
    assert.equal(run(moved, ["resume"]).status, 0);
    rmSync(moved, { recursive: true, force: true });
  });
});

describe("roles.sh with staging in its own container", { skip }, () => {
  test("not moved: everything in production's postgres, as before", () => {
    const r = roles(false);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.blocks.length > 0 && r.blocks.every((b) => b.who === "PROD"), r.blocks.map((b) => b.args).join("\n"));
    const all = r.blocks.map((b) => b.sql).join("");
    assert.match(all, /CREATE DATABASE nirantar_staging OWNER nirantar_staging/);
    assert.match(all, /ALTER ROLE nirantar_staging_api LOGIN .* CONNECTION LIMIT 20/);
    assert.match(r.out, /nirantar_staging \(production's postgres\)/);
  });

  test("moved: staging roles, database, grants and leakproof go to staging-postgres; production's cluster never gets nirantar_staging", () => {
    const r = roles(true);
    assert.equal(r.status, 0, r.out);
    const prod = r.blocks.filter((b) => b.who === "PROD");
    const stg = r.blocks.filter((b) => b.who === "STG");
    assert.ok(prod.length >= 3 && stg.length >= 3, r.blocks.map((b) => b.args).join("\n"));
    for (const b of prod) assert.ok(!b.sql.includes("nirantar_staging") && !b.args.includes("nirantar_staging"), `production got staging work: ${b.args}\n${b.sql}`);
    const s = stg.map((b) => b.sql).join("");
    assert.match(s, /CREATE DATABASE nirantar_staging OWNER nirantar_staging/);
    assert.match(s, /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nirantar_staging_api/);
    assert.match(s, /-- leakproof/);
    assert.ok(!s.includes("nirantar_api ") && !s.includes("appPW1"), "production roles were sent to staging-postgres");
    assert.ok(stg.every((b) => b.args.includes("--profile ownpg")));
    // passwords only on stdin, never on a command line
    for (const b of r.blocks) assert.ok(!/PW\d/.test(b.args), b.args);
    assert.match(r.out, /nirantar_staging \(staging-postgres\)/);
  });
});

test("staging-postgres is capped, isolated and opt-in; health.sh knows moved and paused", () => {
  const c = readFileSync(path.join(VPS, "staging/docker-compose.yml"), "utf8");
  const svc = c.slice(c.indexOf("  staging-postgres:"), c.indexOf("  staging-migrate:"));
  assert.match(svc, /profiles: \["ownpg"\]/);
  assert.match(svc, /mem_limit: 1g/);
  assert.match(svc, /memswap_limit: 1g/);
  assert.match(svc, /cpus: 1\.5/);
  assert.match(svc, /networks: \[stagingdb\]/);
  assert.doesNotMatch(svc, /ports:/);
  assert.doesNotMatch(svc, /backend/);
  assert.match(svc, /\/srv\/nirantar\/pg-staging\/data:\/var\/lib\/postgresql\/data/);
  assert.match(c, /stagingdb:\n\s+internal: true/);
  const conf = readFileSync(path.join(VPS, "staging/postgresql.conf"), "utf8");
  assert.match(conf, /^shared_buffers = 256MB$/m);
  assert.match(conf, /^max_connections = 40 /m);
  assert.match(conf, /^shared_preload_libraries = 'pg_stat_statements'$/m);
  const h = readFileSync(path.join(VPS, "health.sh"), "utf8");
  assert.ok(h.includes("[ -e /etc/nirantar/staging-own-pg ] && STG_OWN=1"));
  assert.ok(h.includes("queue_check nirantar_staging WARN queues-stg SPG"));
  assert.ok(h.includes('[ "$STG_OWN" = 1 ] && svcs+=(staging/staging-postgres)'));
  assert.ok(h.includes('res OK queues-stg "staging paused"'));
});
