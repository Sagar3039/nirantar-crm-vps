#!/usr/bin/env bash
# Release gate: did the GitHub "CI" workflow (.github/workflows/ci.yml) succeed for exactly this commit?
#
#   deploy/vps/ci-gate.sh <sha>            exit 0 = a CI run for <sha> concluded "success"
#                                          exit 1 = no successful run (failed, cancelled, still running, never ran)
#                                          exit 3 = GitHub could not be asked (no token, network, API error)
#   CI_GATE_WAIT=<seconds>                 while a run for <sha> is queued / in progress, wait up to this long (default 0)
#   CI_GATE_REPO=owner/name                default Sagar3039/nirantar-crm-vps
#
# Token, first found: GH_TOKEN, GITHUB_TOKEN, `gh auth token`, the git credential helper for github.com (what
# `git push` uses on the PC). Only the workflow runs of this repository are read; nothing is written.
# Used by release.sh (every release; --force-untested skips it) and by .github/workflows/deploy-vps.yml.
set -euo pipefail
SHA=${1:?usage: ci-gate.sh <commit sha>}
SHA=$(git rev-parse -q --verify "$SHA^{commit}" 2>/dev/null || printf "%s" "$SHA")   # the API needs the full SHA
REPO=${CI_GATE_REPO:-Sagar3039/nirantar-crm-vps}
WAIT=${CI_GATE_WAIT:-0}
WORKFLOW=ci.yml

token() {
  if [ -n "${GH_TOKEN:-}" ]; then printf '%s' "$GH_TOKEN"; return; fi
  if [ -n "${GITHUB_TOKEN:-}" ]; then printf '%s' "$GITHUB_TOKEN"; return; fi
  if command -v gh >/dev/null 2>&1 && gh auth token >/dev/null 2>&1; then gh auth token; return; fi
  printf 'protocol=https\nhost=github.com\n\n' | GIT_TERMINAL_PROMPT=0 git credential fill 2>/dev/null | sed -n 's/^password=//p'
}
TOKEN=$(token || true)
[ -n "$TOKEN" ] || { echo "ci-gate: no GitHub token (set GH_TOKEN, or sign git in to github.com)" >&2; exit 3; }

# -> "success" | "failure" | "pending" | "none" (and a short detail line on stderr)
state() {
  local body
  body=$(curl -fsS --max-time 30 -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/runs?head_sha=$SHA&per_page=50") || return 3
  printf '%s' "$body" | node -e '
    let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => {
      const runs = (JSON.parse(d).workflow_runs || []);
      const ok = runs.find((r) => r.status === "completed" && r.conclusion === "success");
      const pending = runs.find((r) => r.status !== "completed");
      const done = runs.filter((r) => r.status === "completed");
      const show = (r) => `${r.html_url} (${r.event}, ${r.status}${r.conclusion ? "/" + r.conclusion : ""})`;
      if (ok) { console.error(`ci-gate: CI passed: ${show(ok)}`); console.log("success"); }
      else if (pending) { console.error(`ci-gate: CI still running: ${show(pending)}`); console.log("pending"); }
      else if (done.length) { console.error(`ci-gate: CI did not pass: ${show(done[0])}`); console.log("failure"); }
      else { console.error("ci-gate: CI never ran for this commit (is it pushed to GitHub?)"); console.log("none"); }
    });'
}

deadline=$(( $(date +%s) + WAIT ))
while :; do
  s=$(state) || { echo "ci-gate: GitHub API request failed for $REPO@$SHA" >&2; exit 3; }
  case "$s" in
    success) exit 0 ;;
    pending) [ "$(date +%s)" -lt "$deadline" ] || exit 1; sleep 30 ;;
    *) exit 1 ;;
  esac
done
