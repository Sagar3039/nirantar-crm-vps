import { test } from "node:test";
import assert from "node:assert/strict";
import { callTotals, showRate, topSources } from "../src/components/reports/reportModel.js";

const B = [
  { direction: "inbound", outcome: "answered", first_time: true, n: 2, seconds: 100, talked: 2 },
  { direction: "inbound", outcome: "answered", first_time: false, n: 1, seconds: 20, talked: 1 },
  { direction: "inbound", outcome: "missed", first_time: true, n: 4, seconds: 0, talked: 0 },
  { direction: "outbound", outcome: "busy", first_time: true, n: 9, seconds: 0, talked: 0 },
];
test("call totals of one direction", () => {
  assert.deepEqual(callTotals(B, { direction: "inbound" }), { total: 7, seconds: 120, average: 40, slices: [{ key: "missed", n: 4 }, { key: "answered", n: 3 }] });
  assert.equal(callTotals(B, { direction: "inbound", firstTime: true }).total, 6);
  assert.deepEqual(callTotals(undefined), { total: 0, seconds: 0, average: 0, slices: [] });
});
test("top sources and show rate", () => {
  const s = topSources([{ source: "A", direction: "inbound", n: 1, seconds: 0, talked: 0 }, { source: "B", direction: "inbound", n: 5, seconds: 90, talked: 2 }, { source: "C", direction: "outbound", n: 9 }], "inbound");
  assert.deepEqual(s.map((x) => [x.source, x.average]), [["B", 45], ["A", 0]]);
  assert.equal(showRate({ showed: 3, no_show: 1 }), 75);
  assert.equal(showRate({}), null);
});
