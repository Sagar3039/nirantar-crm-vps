const fs = require("node:fs");
const path = require("node:path");

/**
 * A functions env value as seen at DEPLOY time.
 *
 * The Firebase CLI reads every function's settings by loading index.js in a process that only gets GCLOUD_PROJECT
 * and FIREBASE_CONFIG: neither the shell environment nor functions/.env is in process.env there (both are at run
 * time). A setting that shapes the deployment itself (minInstances, ...) therefore reads the dotenv files directly:
 * .env.<project id> first, then .env - the files the CLI turns into the runtime environment. process.env still wins
 * when it has the name (tests, scripts/deploy.sh --dry-run).
 */
function deployEnv(name, { dir = path.join(__dirname, "..", ".."), env = process.env } = {}) {
  if (env[name] !== undefined) return env[name];
  const project = env.GCLOUD_PROJECT || env.GCP_PROJECT || "";
  for (const file of [project ? `.env.${project}` : null, ".env"]) {
    if (!file) continue;
    let text;
    try { text = fs.readFileSync(path.join(dir, file), "utf8"); } catch { continue; }
    let found;
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || m[1] !== name) continue;
      const quoted = /^(["'])(.*)\1$/.exec(m[2]);
      // Like Firebase's own dotenv parser: an unquoted value ends at " #" (WARM_INSTANCES=0 # off -> "0").
      found = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, "");
    }
    if (found !== undefined) return found;
  }
  return undefined;
}

module.exports = { deployEnv };
