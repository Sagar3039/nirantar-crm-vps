/**
 * Custom dashboards: what a widget may be (pure). The web has the same list in
 * src/components/dashboard/custom/widgetCatalog.js (tests/integration/dashboards.integration.mjs compares the two).
 */
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";

/** metric -> { charts (the first is the default), options: the settings it listens to } */
export const METRICS = {
  contacts_new: { charts: ["number", "line", "bar"], options: ["owner"] },
  contacts_status: { charts: ["donut", "bar", "table"], options: ["owner"] },
  lead_sources: { charts: ["bar", "donut", "table"], options: ["owner"] },
  opportunities_new: { charts: ["number", "line", "bar"], options: ["pipeline", "owner", "measure"] },
  opportunity_status: { charts: ["donut", "bar", "table"], options: ["pipeline", "owner"] },
  opportunity_value: { charts: ["number", "donut", "bar", "table"], options: ["pipeline", "owner"] },
  opportunities_won: { charts: ["number", "line", "bar"], options: ["pipeline", "owner", "measure"] },
  conversion_rate: { charts: ["number"], options: ["pipeline", "owner"] },
  funnel: { charts: ["funnel", "table"], options: ["pipeline", "owner"] },
  stage_distribution: { charts: ["bar", "donut", "table"], options: ["pipeline", "owner", "measure"] },
  opportunity_sources: { charts: ["table", "bar", "donut"], options: ["pipeline", "owner"] },
  tasks: { charts: ["bar", "donut", "number", "table"], options: ["owner"] },
  appointments: { charts: ["bar", "donut", "line", "number", "table"], options: ["owner"] },
  calls: { charts: ["bar", "donut", "line", "number", "table"], options: ["owner"] },
  messages: { charts: ["bar", "donut", "line", "number", "table"], options: ["owner"] },
  agent_performance: { charts: ["table", "bar"], options: ["pipeline", "owner"] },
  payments: { charts: ["number", "line", "bar", "table"], options: [] },
  text: { charts: ["text"], options: ["text"] },
};
export const WIDTHS = [3, 4, 6, 8, 12];
export const HEIGHTS = ["small", "medium", "large"];
export const VISIBILITIES = ["private", "people", "everyone"];
export const MAX_WIDGETS = 30;
export const MAX_SHARED = 100;
export const MAX_PER_OWNER = 50;
const MAX_TEXT = 2000;

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** One widget, only the fields it may have; anything unknown is refused. */
export function cleanWidget(raw) {
  const m = raw && typeof raw === "object" && Object.hasOwn(METRICS, raw.metric) ? METRICS[raw.metric] : null;
  if (!m) throw new InputError("This widget does not exist.");
  const chart = raw.chart === undefined || raw.chart === null ? m.charts[0] : raw.chart;
  if (!m.charts.includes(chart)) throw new InputError("This widget cannot be shown that way.");
  const out = {
    id: typeof raw.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(raw.id) ? raw.id : newId(10),
    metric: raw.metric, chart, title: text(raw.title, 80),
    width: WIDTHS.includes(raw.width) ? raw.width : 6,
    height: HEIGHTS.includes(raw.height) ? raw.height : "medium",
  };
  for (const [option, key] of [["pipeline", "pipeline_id"], ["owner", "owner_id"]]) {
    if (!m.options.includes(option) || !raw[key]) continue;
    if (!isId(raw[key])) throw new InputError("A widget setting is not valid.");
    out[key] = raw[key];
  }
  if (m.options.includes("measure")) out.measure = raw.measure === "value" ? "value" : "count";
  if (m.options.includes("text")) out.text = text(raw.text, MAX_TEXT);
  return out;
}

/** A dashboard's widgets in order. Ids stay unique. */
export function cleanLayout(raw) {
  if (!Array.isArray(raw)) throw new InputError("layout must be a list of widgets.");
  if (raw.length > MAX_WIDGETS) throw new InputError("A dashboard can have at most 30 widgets.");
  const seen = new Set();
  return raw.map((x) => {
    const w = cleanWidget(x);
    if (seen.has(w.id)) w.id = newId(10);
    seen.add(w.id);
    return w;
  });
}

export function cleanName(raw) {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 80) throw new InputError("A dashboard needs a name of at most 80 characters.");
  return name;
}

export function cleanVisibility(raw) {
  if (!VISIBILITIES.includes(raw)) throw new InputError("visibility must be private, people or everyone.");
  return raw;
}

/** { from, to, tz } of a request -> dates; `to` is exclusive. */
export function cleanRange(raw, fallbackTz) {
  const from = Date.parse(String(raw?.from || ""));
  const to = Date.parse(String(raw?.to || ""));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new InputError("from / to must be ISO dates, from before to.");
  if (to - from > 3 * 366 * 86400000) throw new InputError("The range can be at most three years.");
  // a zone name only: PostgreSQL reads a bare "+05:30" the other way round
  let tz = "UTC";
  for (const z of [raw?.tz, fallbackTz]) {
    if (typeof z !== "string" || !/^[A-Za-z]/.test(z)) continue;
    try { new Intl.DateTimeFormat("en-US", { timeZone: z }); tz = z; break; } catch { /* next one */ }
  }
  return { from: new Date(from), to: new Date(to), tz };
}

/** The time step of a line / bar chart. */
export const bucketOf = ({ from, to }) => {
  const days = (to - from) / 86400000;
  return days <= 45 ? "day" : days <= 190 ? "week" : "month";
};
