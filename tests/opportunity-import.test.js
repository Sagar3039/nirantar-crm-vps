/** Opportunities: CSV import rules, stage editor helpers, pipeline lost reasons, currency formatting. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRFC4180Csv } from "../src/utils/csvHelper.js";
import * as I from "../src/components/pipeline/manage/importModel.js";
import * as S from "../src/components/pipeline/manage/stageModel.js";
import { lostReasonsFor, parseLostReasons, pipelineLostReasonsToSave, DEFAULT_LOST_REASONS } from "../src/lib/crmModel.js";
import { formatCurrency, COLD_OPPORTUNITIES_STAGES, HOT_OPPORTUNITIES_STAGES } from "../src/components/pipeline/pipelineConstants.js";

const sales = {
  id: "p1",
  name: "Sales",
  is_default: true,
  stages: [
    { id: "s1", name: "New Lead", order: 0 },
    { id: "s2", name: "Proposal Sent", order: 1 }
  ]
};
const renewals = { id: "p2", name: "Renewals", stages: [{ id: "r1", name: "Due", order: 0 }] };
const team = [{ id: "u1", name: "Asha Rao", email: "asha@x.com" }];

describe("CSV parsing used by the import", () => {
  it("keeps empty cells in place, handles quotes, escaped quotes and newlines in quotes", () => {
    const rows = parseRFC4180Csv('Name,Value,Tags\n"Deal, big",,"a;b"\n"He said ""hi""",5,"line1\nline2"\n');
    assert.deepEqual(rows[1], ["Deal, big", "", "a;b"]);
    assert.deepEqual(rows[2], ['He said "hi"', "5", "line1\nline2"]);
  });
});

describe("column auto-matching", () => {
  it("matches common and GoHighLevel headers, each field once", () => {
    const m = I.autoMapColumns(["Opportunity Name", "Contact Name", "email", "Contact Phone Number", "Lead Value", "assigned", "Pipeline", "Pipeline ID", "Stage", "Probability %", "Notes"]);
    assert.deepEqual(m, ["title", "contact_name", "contact_email", "contact_phone", "value", "owner", "pipeline", "", "stage", "probability", ""]);
  });
  it("uses a bare Name column for the title only when nothing else is the title", () => {
    assert.deepEqual(I.autoMapColumns(["Name", "Email"]), ["title", "contact_email"]);
    assert.deepEqual(I.autoMapColumns(["Deal", "Name"]), ["title", "contact_name"]);
  });
  it("matches opportunity custom fields by name", () => {
    const fields = I.importFields([{ id: "cf9", field_name: "Campaign" }]);
    assert.deepEqual(I.autoMapColumns(["campaign", "Title"], fields), ["cf:cf9", "title"]);
  });
});

describe("cell parsing", () => {
  it("money keeps the minus sign and rejects text", () => {
    assert.equal(I.parseMoney("-500").value, -500);
    assert.equal(I.parseMoney("$1,250.50").value, 1250.5);
    assert.equal(I.parseMoney("(75)").value, -75);
    assert.equal(I.parseMoney("INR 1,000").value, 1000);
    assert.equal(I.parseMoney("1.234,56").value, 1234.56);
    assert.equal(I.parseMoney("").value, null);
    assert.ok(I.parseMoney("abc").error);
    assert.ok(I.parseMoney("12abc").error);
  });
  it("probability: 0 stays 0, blank is null, out of range or text is an error", () => {
    assert.equal(I.parsePercent("0").value, 0);
    assert.equal(I.parsePercent("60%").value, 60);
    assert.equal(I.parsePercent("").value, null);
    assert.ok(I.parsePercent("150").error);
    assert.ok(I.parsePercent("high").error);
  });
  it("status words and dates", () => {
    assert.equal(I.parseStatus("Closed Won").value, "won");
    assert.equal(I.parseStatus("").value, null);
    assert.ok(I.parseStatus("maybe").error);
    assert.equal(I.parseDate("2026-12-31").value, "2026-12-31");
    assert.equal(I.parseDate("03/04/2026", "dmy").value, "2026-04-03");
    assert.equal(I.parseDate("03/04/2026", "mdy").value, "2026-03-04");
    assert.ok(I.parseDate("31/02/2026", "dmy").error);
    assert.equal(I.detectDateOrder(["01/02/2026", "25/12/2026"]), "dmy");
    assert.equal(I.hasAmbiguousDates(["01/02/2026"]), true);
  });
  it("tags split on comma or semicolon", () => {
    assert.deepEqual(I.splitTags("VIP; hot, vip ,, New"), ["VIP", "hot", "New"]);
  });
});

describe("rows and plan", () => {
  const headers = ["Title", "Email", "Phone", "Pipeline", "Stage", "Value", "Owner", "Status", "Probability"];
  const mapping = I.autoMapColumns(headers);
  const ctx = { pipelines: [sales, renewals], defaultPipelineId: "p1", assignees: team };

  it("matches pipeline / stage by name or id case-insensitively and defaults to the first stage", () => {
    const rows = I.buildImportRows(
      [
        ["A", "a@x.com", "", "renewals", "", "10", "ASHA@x.com", "", "0"],
        ["B", "", "", "p1", "proposal sent", "", "", "", ""],
        ["C", "", "", "Nope", "", "", "", "", ""],
        ["D", "", "", "", "Ghost", "x", "Bob", "", ""]
      ],
      mapping,
      ctx
    );
    assert.equal(rows[0].pipeline.id, "p2");
    assert.equal(rows[0].stage.id, "r1");
    assert.equal(rows[0].deal.owner_id, "u1");
    assert.equal(rows[0].deal.probability, 0);
    assert.equal(rows[1].stage.id, "s2");
    assert.ok(rows[2].errors[0].includes("Nope"));
    assert.equal(rows[3].errors.length, 2); // unknown stage + bad value
    assert.equal(rows[0].line, 2);
  });

  it("matches contacts by email then phone, creates missing ones once, and handles duplicates", () => {
    const contacts = [{ id: "c1", email: "a@x.com" }, { id: "c2", phone: "+1 (555) 010-0000" }];
    const deals = [{ id: "d1", contact_id: "c1", pipeline_id: "p1", status: "open", title: "Old" }];
    const rows = I.buildImportRows(
      [
        ["A1", "A@x.com", "", "", "", "", "", "", ""],
        ["B1", "", "5550100000", "", "", "", "", "", ""],
        ["N1", "new@x.com", "", "", "", "", "", "", ""],
        ["N2", "new@x.com", "", "", "", "", "", "", ""]
      ],
      mapping,
      ctx
    );
    const skip = I.planImport(rows, { contacts, deals, duplicateMode: "skip" });
    assert.deepEqual(skip.entries.map((e) => e.action), ["skip", "create", "create", "skip"]);
    assert.equal(skip.entries[1].contactRef.existing.id, "c2");
    assert.equal(skip.newContacts.length, 1);
    assert.equal(skip.entries[3].contactRef.pending, skip.entries[2].contactRef.pending);

    const upd = I.planImport(rows, { contacts, deals, duplicateMode: "update" });
    assert.equal(upd.entries[0].action, "update");
    assert.equal(upd.entries[0].target.existing.id, "d1");
    assert.equal(upd.entries[3].target.pending, upd.entries[2]);

    const any = I.planImport(rows, { contacts, deals, duplicateMode: "create", createContacts: false });
    assert.deepEqual(any.entries.map((e) => e.action), ["create", "create", "create", "create"]);
    assert.equal(any.entries[2].contactRef, null);
    assert.equal(I.summarizePlan(skip).newContacts, 1);
  });

  it("update patches only touch what the row filled in", () => {
    const [row] = I.buildImportRows([["", "a@x.com", "", "", "", "250", "", "", ""]], mapping, ctx);
    const existing = { id: "d1", title: "Keep me", value: 10, tags: ["x"], contact_id: "c1", contact_email: "a@x.com" };
    const patch = I.updatePatch(row, existing, { id: "c1" });
    assert.equal(patch.value, 250);
    assert.equal("title" in patch, false);
    // firestore.rules forbid changing these on update
    assert.equal("skip_automation" in patch, false);
    assert.equal("import_batch_id" in patch, false);
  });

  it("staff limited to their own data own every imported row", () => {
    const rows = I.buildImportRows([["X", "", "", "", "", "", "asha@x.com", "", ""], ["Y", "", "", "", "", "", "", "", ""]], mapping, { ...ctx, forceOwner: { id: "me", name: "Me" } });
    assert.equal(rows[0].deal.owner_id, "me");
    assert.equal(rows[0].warnings.length, 1);
    assert.equal(rows[1].deal.owner_id, "me");
    assert.equal(I.createPatch(rows[1], null, { accountId: "a", batchId: "b", uid: "me" }).owner_id, "me");
  });

  it("create patches carry the stage id + name and default the value to 0", () => {
    const [row] = I.buildImportRows([["Deal", "", "", "", "", "", "", "lost", ""]], mapping, ctx);
    const p = I.createPatch(row, null, { accountId: "acc", batchId: "b", uid: "u" });
    assert.equal(p.stage_id, "s1");
    assert.equal(p.stage, "New Lead");
    assert.equal(p.value, 0);
    assert.equal(p.status, "lost");
    assert.equal(p.skip_automation, false);
  });

  it("report CSV lists problem rows with their reason and original cells", () => {
    const csv = I.buildReportCsv(["A", "B"], [{ line: 3, outcome: "failed", reason: 'Value "x", bad', cells: ["1", ""] }, { line: 4, outcome: "created", reason: null }]);
    assert.equal(csv, 'Row,Result,Reason,A,B\r\n3,Failed,"Value ""x"", bad",1,');
  });
});

describe("stage editor helpers", () => {
  it("finds renamed and removed stages by id", () => {
    const before = [{ id: "a", name: "One" }, { id: "b", name: "Two" }, { id: "c", name: "Three" }];
    const after = [{ id: "a", name: "One " }, { id: "c", name: "3" }];
    const ch = S.stageChanges(before, after);
    assert.deepEqual(ch.removed.map((s) => s.id), ["b"]);
    assert.deepEqual(ch.renamed.map((r) => r.after.name), ["3"]);
  });
  it("moves stages and redirects pending deal moves when their destination is deleted", () => {
    assert.deepEqual(S.moveStage(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
    let moves = S.addStageMove([], { removedId: "b", from: { id: "b" }, toId: "c" });
    moves = S.addStageMove(moves, { removedId: "c", from: { id: "c" }, toId: "a" });
    assert.deepEqual(moves.map((m) => [m.from.id, m.toId]), [["b", "a"], ["c", "a"]]);
  });
  it("empty win chance falls back to the default; empty stale days means never", () => {
    const [s] = S.stagesForSave([{ id: "x", name: " A ", probability: "", rot_days: "" }]);
    assert.equal("probability" in s, false);
    assert.equal(s.rot_days, null);
    assert.equal(s.name, "A");
    assert.equal(S.stagesForSave([{ name: "B", probability: "0" }])[0].probability, 0);
  });
  it("sorts by saved order and fills colours", () => {
    const list = S.stagesForEditing([{ name: "Second", order: 1 }, { name: "First", order: 0 }]);
    assert.deepEqual(list.map((s) => s.name), ["First", "Second"]);
    assert.ok(list.every((s) => s.color));
  });
});

describe("pipeline lost reasons", () => {
  const account = { lost_reasons: ["Too pricey", "Went quiet"] };
  it("stores [] when inheriting or when the custom list equals the account's", () => {
    assert.deepEqual(pipelineLostReasonsToSave({ custom: false, reasons: "A" }, account), []);
    assert.deepEqual(pipelineLostReasonsToSave({ custom: true, reasons: "too pricey\nWent quiet" }, account), []);
    assert.deepEqual(pipelineLostReasonsToSave({ custom: true, reasons: "Only this\n\nonly THIS" }, account), ["Only this"]);
    assert.deepEqual(pipelineLostReasonsToSave({ custom: true, reasons: "" }, null), []);
  });
  it("parses and falls back like lostReasonsFor", () => {
    assert.deepEqual(parseLostReasons(" a \n\nb\nA"), ["a", "b"]);
    assert.deepEqual(lostReasonsFor({ lost_reasons: [] }, null), DEFAULT_LOST_REASONS);
  });
});

describe("pipeline constants", () => {
  it("formatCurrency keeps USD by default and accepts a currency", () => {
    assert.equal(formatCurrency(0), "$0");
    assert.match(formatCurrency(1250), /^\$1,250$/);
    assert.equal(formatCurrency("invalid"), "$0");
    assert.ok(formatCurrency(-20, "EUR").includes("20"));
    assert.ok(formatCurrency(-20, "EUR").includes("-"));
  });
  it("default stages carry win probability and stale-after days", () => {
    for (const s of [...COLD_OPPORTUNITIES_STAGES, ...HOT_OPPORTUNITIES_STAGES]) {
      assert.equal(typeof s.probability, "number");
      assert.ok(s.rot_days === null || s.rot_days > 0);
    }
  });
});
