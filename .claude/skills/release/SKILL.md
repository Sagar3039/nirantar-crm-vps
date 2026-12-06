---
name: release
description: Release main to the production VPS after the owner approves - CI gate, release script, live verification, rollback if broken.
disable-model-invocation: true
argument-hint: "[--no-docs]"
---

Only the CTO runs this, and only after the owner has approved this release in this conversation.

1. `git fetch && git log --oneline -1 origin/main` - note the SHA. Confirm the working tree is clean and on that commit.
2. List what ships: `git log --oneline <last release sha>..origin/main`, new files in `server/migrations/`, env vars or Caddy changes (Caddyfile is not shipped by the script; copy and reload it by hand).
3. Gate: `CI_GATE_WAIT=3000 bash deploy/vps/ci-gate.sh <sha>` must print success. If not, stop and report.
4. Release: `bash deploy/vps/release.sh $ARGUMENTS`.
5. Verify: `curl -fsS https://srv2214325.hstgr.cloud/api/healthz`, `ssh ... docker compose -p nirantar ps`, the last lines of `/var/log/nirantar/health.log`, and the changed pages in the browser (sub-account "Testing").
6. Broken? `bash deploy/vps/release.sh --rollback`, then report.
7. Report: release tag, SHA, what shipped, verification evidence.
