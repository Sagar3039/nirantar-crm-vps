/**
 * What can be put on a custom dashboard (pure: Node tests import it). The server accepts exactly these metrics, charts
 * and settings: server/src/dashboards/model.js METRICS (tests/integration/dashboards.integration.mjs compares them).
 */
export const METRICS = {
  contacts_new: { group: "contacts", charts: ["number", "line", "bar"], options: ["owner"] },
  contacts_status: { group: "contacts", charts: ["donut", "bar", "table"], options: ["owner"] },
  lead_sources: { group: "contacts", charts: ["bar", "donut", "table"], options: ["owner"] },
  opportunities_new: { group: "opportunities", charts: ["number", "line", "bar"], options: ["pipeline", "owner", "measure"] },
  opportunity_status: { group: "opportunities", charts: ["donut", "bar", "table"], options: ["pipeline", "owner"] },
  opportunity_value: { group: "opportunities", charts: ["number", "donut", "bar", "table"], options: ["pipeline", "owner"] },
  opportunities_won: { group: "opportunities", charts: ["number", "line", "bar"], options: ["pipeline", "owner", "measure"] },
  conversion_rate: { group: "opportunities", charts: ["number"], options: ["pipeline", "owner"] },
  funnel: { group: "opportunities", charts: ["funnel", "table"], options: ["pipeline", "owner"] },
  stage_distribution: { group: "opportunities", charts: ["bar", "donut", "table"], options: ["pipeline", "owner", "measure"] },
  opportunity_sources: { group: "opportunities", charts: ["table", "bar", "donut"], options: ["pipeline", "owner"] },
  tasks: { group: "work", charts: ["bar", "donut", "number", "table"], options: ["owner"] },
  appointments: { group: "work", charts: ["bar", "donut", "line", "number", "table"], options: ["owner"] },
  calls: { group: "work", charts: ["bar", "donut", "line", "number", "table"], options: ["owner"] },
  messages: { group: "work", charts: ["bar", "donut", "line", "number", "table"], options: ["owner"] },
  agent_performance: { group: "work", charts: ["table", "bar"], options: ["pipeline", "owner"] },
  payments: { group: "other", charts: ["number", "line", "bar", "table"], options: [] },
  text: { group: "other", charts: ["text"], options: ["text"] },
};
export const GROUPS = ["contacts", "opportunities", "work", "other"];
/** These show how things are now, whatever the dates. */
export const NOT_IN_RANGE = new Set(["tasks", "stage_distribution"]);
export const WIDTHS = [3, 4, 6, 8, 12];
export const HEIGHTS = ["small", "medium", "large"];
export const MAX_WIDGETS = 30;

/** Tailwind needs the whole class names. One column on phones, half or full width on tablets, 12 columns on a desktop. */
export const WIDTH_CLASS = {
  3: "sm:col-span-6 lg:col-span-3",
  4: "sm:col-span-6 lg:col-span-4",
  6: "sm:col-span-12 lg:col-span-6",
  8: "sm:col-span-12 lg:col-span-8",
  12: "sm:col-span-12",
};
export const HEIGHT_CLASS = { small: "h-[150px]", medium: "h-[320px]", large: "h-[480px]" };

let made = 0;
const newWidgetId = () => `w${Date.now().toString(36)}${(made++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A widget ready to show: the chart it starts with and a size that suits it. */
export function newWidget(metric, extra = {}) {
  const chart = extra.chart || METRICS[metric].charts[0];
  const size = chart === "number" ? { width: 3, height: "small" } : chart === "text" ? { width: 12, height: "small" } : { width: 6, height: "medium" };
  return { id: newWidgetId(), metric, title: "", ...size, ...extra, chart };
}

/** What a new dashboard starts with when the person wants a head start. */
export const starterWidgets = () => [
  newWidget("contacts_new"), newWidget("opportunities_new"), newWidget("opportunities_won", { measure: "value" }), newWidget("conversion_rate"),
  newWidget("funnel"), newWidget("contacts_new", { chart: "line" }),
  newWidget("lead_sources", { width: 4 }), newWidget("tasks", { width: 4 }), newWidget("appointments", { width: 4 }),
];

/** The part of a widget its numbers depend on (two widgets with the same one ask the server once). */
export const dataSpec = ({ metric, chart, pipeline_id = null, owner_id = null, measure = null }) => ({ metric, chart, ...(pipeline_id ? { pipeline_id } : {}), ...(owner_id ? { owner_id } : {}), ...(measure ? { measure } : {}) });
export const dataKey = (w) => JSON.stringify(dataSpec(w));

/** The list with the widget `id` at place `to` (0-based). */
export function moveWidget(list, id, to) {
  const from = list.findIndex((w) => w.id === id);
  const at = Math.max(0, Math.min(list.length - 1, to));
  if (from < 0 || from === at) return list;
  const out = list.filter((w) => w.id !== id);
  out.splice(at, 0, list[from]);
  return out;
}

/** The next width up (+1) or down (-1), or null at the end. */
export const nextWidth = (width, step) => WIDTHS[WIDTHS.indexOf(width) + step] ?? null;
