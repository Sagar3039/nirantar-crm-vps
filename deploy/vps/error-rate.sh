#!/usr/bin/env bash
# Error rate and latency per day from Caddy's access logs (the edge: includes 502/503 while the API is down, which the
# API's own counters in ops_http_daily cannot see). Read-only. Run on the VPS:
#   sudo /opt/nirantar/deploy/error-rate.sh [DAYS=7] [LOG_DIR=/var/log/nirantar/caddy]
# Per day: requests, 5xx (and %), 4xx, p50 / p95 / p99 ms of /api/*, then the top 5xx paths. Health probes excluded.
set -euo pipefail
DAYS=${1:-7}
DIR=${2:-/var/log/nirantar/caddy}
ls "$DIR"/*.log* >/dev/null 2>&1 || { echo "no access logs in $DIR (Caddyfile access_log, since the logs release)" >&2; exit 1; }
python3 - "$DAYS" "$DIR" <<'PY'
import sys, os, glob, gzip, json, time, collections
days, d = int(sys.argv[1]), sys.argv[2]
since = time.time() - days * 86400
ist = 19800
per = collections.defaultdict(lambda: {"n": 0, "s5": 0, "s4": 0, "api": []})
top = collections.Counter()
for f in sorted(glob.glob(os.path.join(d, "*.log*"))):
    if os.path.getmtime(f) < since: continue
    op = gzip.open if f.endswith(".gz") else open
    with op(f, "rt", errors="replace") as fh:
        for line in fh:
            try: j = json.loads(line)
            except ValueError: continue
            ts = j.get("ts", 0)
            if ts < since: continue
            req = j.get("request") or {}
            uri = (req.get("uri") or "").split("?")[0]
            if uri in ("/healthz", "/api/healthz", "/staging/api/healthz"): continue
            day = time.strftime("%Y-%m-%d", time.gmtime(ts + ist))
            s = int(j.get("status") or 0)
            p = per[day]; p["n"] += 1
            if s >= 500: p["s5"] += 1; top[(s, uri[:70])] += 1
            elif s >= 400: p["s4"] += 1
            if uri.startswith("/api/"): p["api"].append(float(j.get("duration") or 0) * 1000)
def q(v, x):
    if not v: return 0
    v = sorted(v); return v[min(len(v) - 1, int(len(v) * x))]
print(f"{'day (IST)':<12}{'requests':>10}{'5xx':>7}{'5xx %':>8}{'4xx':>7}{'api p50':>9}{'p95':>8}{'p99':>8}")
tn = t5 = 0
for day in sorted(per):
    p = per[day]; tn += p["n"]; t5 += p["s5"]
    print(f"{day:<12}{p['n']:>10}{p['s5']:>7}{(100 * p['s5'] / p['n'] if p['n'] else 0):>7.2f}%{p['s4']:>7}{q(p['api'], .5):>8.0f}ms{q(p['api'], .95):>6.0f}ms{q(p['api'], .99):>6.0f}ms")
print(f"{'total':<12}{tn:>10}{t5:>7}{(100 * t5 / tn if tn else 0):>7.2f}%")
if top:
    print("\ntop 5xx:")
    for (s, u), n in top.most_common(10): print(f"  {n:>6}  {s}  {u}")
PY
