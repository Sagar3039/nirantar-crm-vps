/**
 * Pure models of the CRM basics on the VPS (docs/vps/PARITY_CRM.md): the Tasks tab's filters -> the server query
 * (src/lib/tasksApiModel.js), the dashboard's date ranges (src/components/dashboard/rangeModel.js) and the board's
 * Stage filter (boardModel stages, opportunitiesApiModel.filtersToQuery stage_id).
 */
import "./helpers/src-loader.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { taskQueryParams, isTaskDone, localDay } = await import("../src/lib/tasksApiModel.js");
const { dashboardRange } = await import("../src/components/dashboard/rangeModel.js");
const { applyFilters, countActiveFilters, filterChips, normalizeFilters } = await import("../src/components/pipeline/board/boardModel.js");
const { filtersToQuery } = await import("../src/lib/opportunitiesApiModel.js");

describe("Tasks tab -> server query", () => {
  const now = new Date(2026, 11, 3, 15, 0);
  it("paging, sort and the viewer's day / zone", () => {
    const q = taskQueryParams({ page: 3, pageSize: 50, sort: "title_asc" }, {}, { now, tz: "Asia/Kolkata" });
    assert.deepEqual(q, { sort: "title_asc", limit: 50, offset: 100, today: "2026-12-03", tz: "Asia/Kolkata" });
  });
  it("list tabs, status, due, object, search", () => {
    const q = taskQueryParams({ listTab: "overdue", status: "pending", dueDate: "this_week", objectType: "contact", search: "  priya " }, {}, { now, tz: "UTC" });
    assert.equal(q.list, "overdue");
    assert.equal(q.status, "pending");
    assert.equal(q.due, "this_week");
    assert.equal(q.object, "contact");
    assert.equal(q.q, "priya");
  });
  it("custom lists map to the server's list / status", () => {
    const lists = [{ id: "custom_1", dueDate: "today", status: "completed" }];
    const q = taskQueryParams({ listTab: "custom_1", customLists: lists }, {}, { now, tz: "UTC" });
    assert.equal(q.list, "due_today");
    assert.equal(q.status, "completed");
  });
  it("assignee: me = uid + email; a member = id + email; unassigned", () => {
    const who = { uid: "u1", email: "me@x.test", members: [{ id: "u2", email: "two@x.test" }] };
    assert.equal(taskQueryParams({ assignee: "me" }, who, { now, tz: "UTC" }).assignee, "u1,me@x.test");
    assert.equal(taskQueryParams({ assignee: "u2" }, who, { now, tz: "UTC" }).assignee, "u2,two@x.test");
    assert.equal(taskQueryParams({ assignee: "unassigned" }, who, { now, tz: "UTC" }).assignee, "unassigned");
    assert.equal(taskQueryParams({ assignee: "any" }, who, { now, tz: "UTC" }).assignee, undefined);
  });
  it("done in either form", () => {
    assert.equal(isTaskDone({ status: "done" }), true);
    assert.equal(isTaskDone({ status: "pending", completed: true }), true);
    assert.equal(isTaskDone({ status: "pending" }), false);
    assert.equal(localDay(now), "2026-12-03");
  });
});

describe("dashboard date ranges", () => {
  const now = new Date(2026, 11, 3, 15, 0);
  const days = (r) => Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86400000);
  it("presets end with today and cover whole days", () => {
    assert.equal(days(dashboardRange("today", {}, now)), 1);
    assert.equal(days(dashboardRange("7d", {}, now)), 7);
    assert.equal(days(dashboardRange("30d", {}, now)), 30);
    assert.equal(days(dashboardRange("90d", {}, now)), 90);
    assert.equal(new Date(dashboardRange("month", {}, now).from).getDate(), 1);
  });
  it("custom: both dates, in order, else nothing", () => {
    assert.equal(days(dashboardRange("custom", { from: "2026-11-01", to: "2026-11-30" }, now)), 30);
    assert.equal(dashboardRange("custom", { from: "2026-11-30", to: "2026-11-01" }, now), null);
    assert.equal(dashboardRange("custom", { from: "2026-11-30" }, now), null);
  });
});

describe("board Stage filter", () => {
  const deals = [{ id: "a", stage_id: "s1", status: "open" }, { id: "b", stage_id: "s2", status: "open" }, { id: "c", stage_id: "s3", status: "open" }];
  it("keeps the deals of the picked stages, counts as one filter, names them in a chip", () => {
    const f = { ...normalizeFilters({}), stages: ["s2", "s3"] };
    assert.deepEqual(applyFilters(deals, f).map((d) => d.id), ["b", "c"]);
    assert.equal(countActiveFilters(f), 1);
    const chip = filterChips(f, { stages: [{ id: "s2", name: "Proposal" }, { id: "s3", name: "Won" }] }).find((c) => c.id === "stages");
    assert.equal(chip.label, "Stage: Proposal, Won");
    assert.deepEqual(chip.clear(f).stages, []);
  });
  it("goes to the server as stage_id=a,b", () => {
    assert.equal(filtersToQuery({ stages: ["s2", "s3"] }).stage_id, "s2,s3");
    assert.equal(filtersToQuery({ stages: [] }).stage_id, undefined);
  });
});
