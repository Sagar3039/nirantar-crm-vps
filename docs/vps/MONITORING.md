# Monitoring and alerts (roadmap task 1.4)

What watches production, what is new, and the exact steps to switch each piece on.

| Piece | What it catches | Where | Status |
|---|---|---|---|
| `health.sh` every 5 min | disk, RAM, load, Postgres, queues, containers, HTTPS, certificate, backup, firewall | `deploy/vps/health.sh`, `/var/log/nirantar/health.log` | live; e-mails CRIT to ALERT_EMAIL (once a day per unchanged problem) |
| Watchdog, daily | bad data written in the last 48 h | `server/src/ops/watchdog.js` | live; one e-mail a day when something fails |
| **External uptime** | the whole VPS down, network / DNS / Caddy unreachable from outside, health.sh itself dead | healthchecks.io + UptimeRobot | **needs the owner's sign-up (below)** |
| **Error tracking** | every API 500, worker crash, failed job chunk, browser error | GlitchTip on the VPS (`deploy/vps/glitchtip/`) | **prepared, not installed** |

## 1. External uptime monitor

Two free services, because they see different failures:

* **healthchecks.io** (dead-man switch): `health.sh` pings it every 5 minutes. No ping for 15 minutes = the VPS, Docker
  or the timer is dead; a ping to `/fail` = a CRIT check. Every run pings: OK and WARN count as up (before, a WARN sent
  nothing, so a long WARN such as staging being down looked like a dead server). Code: `deploy/vps/lib/push.sh`.
* **UptimeRobot** (outside-in HTTP check): fetches `/healthz` and `/api/healthz` from the internet every 5 minutes.
  Catches what a check on the server cannot: DNS, the network, Hostinger's firewall, a Caddy that answers on loopback
  only.

### Owner steps: healthchecks.io (about 5 minutes)

1. Open https://healthchecks.io and click **Sign Up**. Use the alert e-mail address (the same one health.sh mails).
   Free plan: 20 checks, e-mail alerts.
2. In the project that opens, click **Add Check**.
   * Name: `Inasuitcase VPS health`
   * Schedule: **Simple**, Period **5 minutes**, Grace Time **10 minutes**. Save.
3. Copy the check's **ping URL** (looks like `https://hc-ping.com/1f2e...`).
4. **Integrations** tab: e-mail is already on. Optional: add the **WhatsApp**/**Telegram** integration for a phone alert.
5. Give the ping URL to the team lead (it is not a password, but keep it out of git). The lead, on the VPS:
   ```
   sudo sh -c 'grep -q "^PUSH_URL=" /etc/nirantar/health.env && sed -i "s#^PUSH_URL=.*#PUSH_URL=<ping URL>#" /etc/nirantar/health.env || echo "PUSH_URL=<ping URL>" >> /etc/nirantar/health.env'
   sudo systemctl start nirantar-health.service && sudo journalctl -u nirantar-health -n 3
   ```
   Within a minute the check turns green on healthchecks.io.

### Owner steps: UptimeRobot (about 5 minutes)

1. Open https://uptimerobot.com and click **Register for FREE** (free plan: 50 monitors, 5-minute checks, e-mail).
2. **+ New monitor**:
   * Monitor type **HTTP(s) - Keyword**, Friendly name `Inasuitcase app`, URL `https://crm.inasuitcase.com/healthz`,
     Keyword `ok` (exists), interval 5 minutes. Alert contact: your e-mail. **Create monitor**.
3. Again for the API: type **HTTP(s)**, name `Inasuitcase API`, URL `https://crm.inasuitcase.com/api/healthz`.
4. Optional: a third for the technical host `https://srv2214325.hstgr.cloud/healthz`.
5. Optional: **Status pages > New status page** for a public status page (or keep `status.inasuitcase.com`).

Nothing to install on the VPS for UptimeRobot.

## 2. Error tracking: GlitchTip (self-hosted, Sentry-compatible)

### Why this design

* **One container** (`SERVER_ROLE=all_in_one`, web + task worker), **no Valkey/Redis** (queue and cache in PostgreSQL),
  its own database `glitchtip` in the **existing** PostgreSQL 17. Memory cap 768 MB, 1 CPU, 5 DB connections,
  events kept 30 days. Measured headroom on 2026-12-06: 10.5 GB of 16 GB RAM available, CPU average 2-3 %.
* **No Sentry SDK** in the API or the browser. `server/src/ops/errorTracking.js` (about 200 lines, no dependency) sends
  Sentry envelopes to `http://glitchtip-web:8000` on the internal Docker network:
  * API: every unexpected 500 (the route pattern, never the query string), uncaught exceptions (then exits as before).
  * Worker: crashes and failed job chunks.
  * Browser: the errors the app already posts to `/v1/public/client-errors` are relayed by the API, so the browser bundle
    does not change, the DSN never reaches the browser, and ad blockers do not drop reports. The sign-in token is
    never forwarded.
  * Scrubbed before sending: e-mail addresses, phone numbers, JWTs, Bearer tokens, `password=` / `token=` values, long
    opaque ids. Rate limited: the same problem once a minute, 30 events a minute in all. Never throws, never blocks.
  * Without `SENTRY_DSN` all of it is a no-op (today's behaviour).

### Install (team lead, after this branch is merged and pushed with `deploy/vps/push.sh`)

The owner first adds the DNS record (below). Then on the VPS:

```
sudo bash /opt/nirantar/deploy/glitchtip/setup.sh https://errors.inasuitcase.com
docker compose -p nirantar-glitchtip logs -f glitchtip-web     # wait for "Listening" (first start ~1-2 min)
```

`setup.sh` creates the `glitchtip` role and database (random password, stdin only), writes
`/etc/nirantar/glitchtip.env` (root 600), sets `GLITCHTIP_SITE_ADDRESS` for Caddy and starts the container. It prints
no secret. Caddy is recreated once (1-2 s blip on HTTPS).

First user (the owner types their own password; sign-up is off):

```
docker compose -p nirantar-glitchtip exec glitchtip-web ./manage.py createsuperuser
```

Then at https://errors.inasuitcase.com: create an organization `Inasuitcase`, a project `crm` (platform: Node.js),
open **Settings > Client Keys (DSN)** and copy the DSN. Put it in `/etc/nirantar/api.env` with the internal host:

```
# DSN shown:      https://<key>@errors.inasuitcase.com/1
# put in api.env: SENTRY_DSN=http://<key>@glitchtip-web:8000/1
#                 SENTRY_ENVIRONMENT=production
```

and the same in the staging api env with `SENTRY_ENVIRONMENT=staging` (or a second project). The next
`release.sh` (or `docker compose up -d api worker`) picks it up. Alerts: in GlitchTip, **Project > Alerts > Create
alert**, "a new issue" -> e-mail. E-mail needs `EMAIL_URL` in `/etc/nirantar/glitchtip.env` (SES SMTP credentials,
`smtp+tls://<user>:<password>@email-smtp.ap-south-1.amazonaws.com:587`); until then issues are visible in the UI and
the existing health / watchdog mails keep running.

### Owner steps: DNS record for errors.inasuitcase.com

1. Sign in where inasuitcase.com's DNS is managed (the same place `crm.inasuitcase.com` was added).
2. Add a record: Type **A**, Name/Host **errors**, Value **189.72.185.30**, TTL default (or 3600). Save.
3. Tell the team lead; Caddy gets the certificate on the first visit.

### Remove

`docker compose -p nirantar-glitchtip down`, remove `SENTRY_DSN` from api.env, then optionally
`DROP DATABASE glitchtip; DROP ROLE glitchtip;`.

## 3. Logs and the 7-day error rate

| Log | Where | Kept |
|---|---|---|
| api / worker (production and staging), pino JSON | systemd journal (`logging: journald` in the compose files), tag = service name | 31 days, at most 6 GB, 20 GB always free (`/etc/systemd/journald.conf.d/50-inasuitcase.conf`, written by install.sh) |
| Caddy access log (every request, without headers) | `/var/log/nirantar/caddy/access.log` (app and brand sites), `sites.log` (customers' domains), rolled by Caddy at 100 MB, gzip | 30 days (~30 MB a day today) |
| health.sh, restore drill | `/var/log/nirantar/*.log` | logrotate, 8 weeks |

Before: everything went to Docker's json-file (3 x 10 MB per container): Caddy kept ~25 h, and the api / worker logs
were deleted with the container at every release.

Reading them:
```
docker compose -p nirantar logs --since 2h api                       # the current container, as before
sudo journalctl -o cat CONTAINER_TAG=api --since "-7d" | grep '"level":50'   # across releases (50 = error)
sudo journalctl -o cat CONTAINER_TAG=worker --since "2026-12-06 10:00" --until "2026-12-06 11:00"
sudo /opt/nirantar/deploy/error-rate.sh 7                            # per day: requests, 5xx %, 4xx, api p50/p95/p99, top 5xx
```

Two sources for the error rate, on purpose:
* **API counters** (`ops_http_daily`, `server/src/ops/httpStats.js`): every API response by day and status class,
  flushed once a minute; health probes not counted. The daily watchdog's `error_rate` check fails at 1 % 5xx of at
  least 500 requests in 7 days, and its line ("API, last 7 days: N requests, X server errors (y %), ...") is in every
  watchdog e-mail. **On Mondays the watchdog e-mail goes out even when everything passes** (weekly summary;
  `WATCHDOG_WEEKLY_DAY` = UTC weekday, `off` to stop).
* **Caddy's logs** (`error-rate.sh`): the edge view, which also sees the 502 / 503 answered while the API is down.

Release note: the logging change applies to a container when it is recreated (api / worker at the next `release.sh`,
Caddy at the next `push.sh`). Until then the old containers keep json-file.

## 4. Checks that read the result

* `sudo tail /var/log/nirantar/health.log` - one line per run.
* healthchecks.io dashboard - last ping and its body (the WARN / CRIT summary).
* GlitchTip **Issues** - grouped errors with count, first / last seen, stack, route, build.
