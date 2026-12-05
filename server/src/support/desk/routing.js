/**
 * Routing (blueprint section 9), pure: which queue a case goes to and which agent takes it.
 *
 *   pickQueue(case, queues)              the queue whose module / language / tier rules match best (an empty list
 *                                        matches anything); the case's level picks L1 or L2 queues
 *   pickAgent(case, agents, { sticky })  sticky first (the last agent who worked the case, on reopen / follow-up) when
 *                                        still eligible; else the least loaded eligible agent (open cases / capacity),
 *                                        ties to the one who got a case longest ago (round robin)
 * An agent: { uid, active, presence: online | away | offline, levels, modules, languages, tiers, capacity, open_count,
 *             last_assigned_at }. Offline agents get nothing; "away" agents only when nobody online can.
 */
import { SEVERITIES } from "./model.js";

const any = (list, v) => !list || !list.length || list.includes(v);

export function queueScore(c, q) {
  if (!any(q.modules, c.product_module) || !any(q.languages, c.language) || !any(q.tiers, c.tier)) return -1;
  if ((q.level || "L1") !== (c.level || "L1")) return -1;
  return (q.modules?.length ? 4 : 0) + (q.languages?.length ? 2 : 0) + (q.tiers?.length ? 1 : 0);
}

export function pickQueue(c, queues) {
  let best = null;
  let score = -1;
  for (const q of queues || []) {
    const s = queueScore(c, q);
    if (s > score) { best = q; score = s; }
  }
  return best;
}

/** Can this agent take this case at all (skills + level), ignoring load. */
export function skilled(a, c) {
  if (!a || a.active === false) return false;
  if (!any(a.levels, c.level || "L1")) return false;
  return any(a.modules, c.product_module) && any(a.languages, c.language) && any(a.tiers, c.tier);
}

const hasRoom = (a) => (Number(a.open_count) || 0) < (Number(a.capacity) || 0);
const load = (a) => (Number(a.open_count) || 0) / Math.max(1, Number(a.capacity) || 1);
const lastAt = (a) => Date.parse(a.last_assigned_at || "") || 0;

export function pickAgent(c, agents, { sticky = null } = {}) {
  const list = (agents || []).filter((a) => skilled(a, c) && a.presence !== "offline" && hasRoom(a));
  if (sticky) {
    const s = list.find((a) => a.uid === sticky);
    if (s) return s;
  }
  const online = list.filter((a) => a.presence === "online");
  const pool = online.length ? online : list;
  return [...pool].sort((x, y) => load(x) - load(y) || lastAt(x) - lastAt(y) || String(x.uid).localeCompare(String(y.uid)))[0] || null;
}

/**
 * Queue order (blueprint section 7): severity first, Platinum P2 above Gold P1 ("a paying-for-24x7 customer with a major
 * outage jumps any queue"), then the SLA due time, then age. -> a number, lower = earlier.
 */
export function urgencyRank(c) {
  const sev = Math.max(0, SEVERITIES.indexOf(c.severity));
  const plat = c.tier === "platinum" ? -1.5 : 0;
  return sev + plat;
}

/** Minutes after which an L1 case of this severity escalates to L2 (null: never by timer). */
export function escalationAfter(settings, severity) {
  const v = settings?.escalation?.[severity];
  return Number.isInteger(v) && v > 0 ? v : null;
}
