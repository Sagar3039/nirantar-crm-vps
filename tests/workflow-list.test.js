/**
 * Workflows list page helpers: recipes, nested folders, duplicate (Go-to remap), export / import sanitising and
 * re-linking, "Needs review", sorting / search and bulk summaries.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as M from '../src/components/automation/workflowModel.js';
import { WORKFLOW_TEMPLATES, RECIPE_CATEGORIES } from '../src/components/automation/workflowTemplates.js';
import { validationContext } from '../src/components/automation/validationContext.js';
import * as L from '../src/components/automation/list/workflowListModel.js';
import * as T from '../src/components/automation/list/workflowTransfer.js';

const require = createRequire(import.meta.url);
const engine = require('../functions/src/automation/engine.js');

/** A loaded sub-account with nothing in it (every existence check is on). */
const emptyLookups = { loading: false, emailTemplates: [], smsTemplates: [], pipelines: [], triggerLinks: [], campaigns: [], workflows: [], staff: [{ id: 'u1', email: 'a@x.com', name: 'Ann' }], forms: [], customFields: [], opportunityCustomFields: [] };

const walk = (steps, fn) => (steps || []).forEach((s) => { fn(s); if (s.kind === 'if_else') { s.branches.forEach((b) => walk(b.steps, fn)); walk(s.else_steps, fn); } });

describe('recipes', () => {
  it('there are at least 16, with unique ids, a description and a known category', () => {
    assert.ok(WORKFLOW_TEMPLATES.length >= 16, `only ${WORKFLOW_TEMPLATES.length} recipes`);
    assert.equal(new Set(WORKFLOW_TEMPLATES.map((r) => r.id)).size, WORKFLOW_TEMPLATES.length);
    for (const r of WORKFLOW_TEMPLATES) {
      assert.ok(r.name && r.desc, r.id);
      assert.ok(RECIPE_CATEGORIES.includes(r.category), `${r.id}: category ${r.category}`);
    }
  });

  it('use only triggers and steps that exist in the builder catalog and the backend engine', () => {
    for (const r of WORKFLOW_TEMPLATES) {
      const body = r.build();
      assert.ok(body.triggers.length > 0, `${r.id} has no trigger`);
      for (const t of body.triggers) {
        assert.ok(M.TRIGGER_BY_TYPE[t.type], `${r.id}: unknown trigger ${t.type}`);
        assert.ok(engine.VALID_TRIGGERS.has(t.type), `${r.id}: backend lacks trigger ${t.type}`);
      }
      walk(body.steps, (s) => {
        assert.ok(['action', 'wait', 'if_else', 'go_to'].includes(s.kind), `${r.id}: kind ${s.kind}`);
        if (s.kind === 'action') {
          assert.ok(M.STEP_BY_TYPE[s.type], `${r.id}: unknown step ${s.type}`);
          assert.ok(engine.VALID_ACTIONS.has(s.type), `${r.id}: backend lacks action ${s.type}`);
        }
        if (s.kind === 'wait') assert.ok(M.WAIT_UNITS.includes(s.config.unit), `${r.id}: wait unit`);
      });
      engine.compileProgram(body.steps);
    }
  });

  it('only ask the person to choose things (templates, team members, links) - nothing else is wrong', () => {
    const ctx = validationContext(emptyLookups);
    for (const r of WORKFLOW_TEMPLATES) {
      const issues = M.validateWorkflow(r.build(), ctx);
      for (const i of issues) assert.match(i.message, /choose/i, `${r.id}: ${i.message}`);
    }
  });

  it('are fully valid once those choices are made', () => {
    const lookups = { ...emptyLookups, smsTemplates: [{ id: 's1' }], emailTemplates: [{ id: 'e1' }], triggerLinks: [{ id: 'l1' }], pipelines: [{ id: 'p1', name: 'P', stages: [] }] };
    const ctx = validationContext(lookups);
    for (const r of WORKFLOW_TEMPLATES) {
      const body = r.build();
      const fill = (s) => {
        if (s.type === 'send_sms') s.config.template_id = 's1';
        if (s.type === 'send_email') s.config.template_id = 'e1';
        if (s.type === 'internal_notification') s.config.recipients = ['a@x.com'];
        if (s.type === 'assign_user') s.config.user = 'Ann';
        if (s.type === 'create_update_opportunity') s.config.pipeline_id = 'p1';
      };
      walk(body.steps, fill);
      body.triggers.forEach((t) => { if (t.type === 'trigger_link_clicked') t.config.link_id = 'l1'; });
      assert.deepEqual(M.validateWorkflow(body, ctx), [], r.id);
    }
  });

  it('build fresh ids every time (two workflows from one recipe never share step ids)', () => {
    const r = WORKFLOW_TEMPLATES.find((x) => x.id === 'new-lead-nurture');
    const a = r.build(); const b = r.build();
    assert.notEqual(a.steps[0].id, b.steps[0].id);
    const hook = WORKFLOW_TEMPLATES.find((x) => x.id === 'inbound-webhook-lead').build();
    assert.match(hook.triggers[0].config.webhook_secret, /^[0-9a-f]{36}$/);
  });
});

describe('Needs review', () => {
  it('waits for the lookups: no verdict while they load', () => {
    assert.equal(validationContext({ loading: true }), null);
    assert.equal(L.reviewIssues({ triggers: [], steps: [] }, null), null);
  });
  it('flags drafts that were started, published workflows, never an empty draft', () => {
    const ctx = validationContext(emptyLookups);
    const empty = { status: 'draft', triggers: [], steps: [] };
    assert.equal(L.needsReview(empty, L.reviewIssues(empty, ctx)), false);
    const recipe = { status: 'draft', ...WORKFLOW_TEMPLATES[0].build() };
    assert.equal(L.needsReview(recipe, L.reviewIssues(recipe, ctx)), true);
    assert.equal(L.needsReview({ ...empty, status: 'active' }, L.reviewIssues({ ...empty, status: 'active' }, ctx)), true);
  });
  it('catches unresolved import markers and trigger filters pointing at deleted pipelines / forms', () => {
    const w = {
      triggers: [{ id: 't1', type: 'opportunity_created', config: { pipeline_id: 'gone' } }, { id: 't2', type: 'form_submitted', config: { form_id: 'missing:form:Contact us' } }],
      steps: [{ id: 's1', kind: 'action', type: 'add_tag', config: { tag: 'x' } }],
    };
    const issues = L.referenceIssues(w, { pipelineIds: new Set(['p1']), formIds: new Set() });
    assert.equal(issues.length, 2);
    assert.match(issues[0].message, /pipeline no longer exists/);
    assert.match(issues[1].message, /Form “Contact us” was not found/);
  });
});

describe('nested folders', () => {
  const folders = L.normalizeFolders([
    { id: 'a', name: 'Sales' },
    { id: 'b', name: 'Follow-ups', parent_id: 'a' },
    { id: 'c', name: 'Old', parent_id: 'b' },
    { id: 'd', name: 'Orphan', parent_id: 'deleted-folder' },
    { id: 'x', name: 'Loop 1', parent_id: 'y' },
    { id: 'y', name: 'Loop 2', parent_id: 'x' },
  ]);
  it('shows folders with a missing parent or in a loop at the top level', () => {
    assert.deepEqual(L.childFolders(folders, null).map((f) => f.id).sort(), ['a', 'd', 'x', 'y']);
  });
  it('builds the breadcrumb path and label', () => {
    assert.deepEqual(L.folderPath(folders, 'c').map((f) => f.id), ['a', 'b', 'c']);
    assert.equal(L.folderLabel(folders, 'c'), 'Sales / Follow-ups / Old');
    assert.deepEqual(L.folderPath(folders, null), []);
  });
  it('never moves a folder into itself or one of its own sub-folders', () => {
    assert.deepEqual([...L.descendantFolderIds(folders, 'a')].sort(), ['b', 'c']);
    assert.equal(L.canMoveFolder(folders, 'a', 'c'), false);
    assert.equal(L.canMoveFolder(folders, 'a', 'a'), false);
    assert.equal(L.canMoveFolder(folders, 'b', 'a'), false); // already there
    assert.equal(L.canMoveFolder(folders, 'c', null), true);
    assert.equal(L.canMoveFolder(folders, 'c', 'd'), true);
    assert.deepEqual(L.folderTreeOptions(folders, ['b']).map((o) => o.id), ['x', 'y', 'd', 'a']); // b and its sub-folder c left out
    assert.equal(L.folderTreeOptions(folders).find((o) => o.id === 'c').depth, 2);
  });
  it('plans a folder delete: move contents up, or soft-delete them; the folder itself always goes last', () => {
    const wfs = [{ id: 'w1', folder_id: 'b' }, { id: 'w2', folder_id: 'c' }, { id: 'w3', folder_id: 'a' }, { id: 'w4', folder_id: 'c', deleted_at: '2026-01-01' }];
    const move = L.folderDeletePlan(folders, wfs, 'b', 'move', 'now');
    assert.equal(move.empty, false);
    assert.deepEqual(move.workflowPatches, [{ id: 'w1', patch: { folder_id: 'a', updated_at: 'now' } }]);
    assert.deepEqual(move.folderPatches, [{ id: 'c', patch: { parent_id: 'a', updated_at: 'now' } }]);
    assert.deepEqual(move.folderDeletes, ['b']);
    const del = L.folderDeletePlan(folders, wfs, 'b', 'delete', 'now');
    assert.deepEqual(del.folderDeletes, ['c', 'b']);
    assert.deepEqual(del.workflowPatches.find((p) => p.id === 'w2').patch, { folder_id: null, deleted_at: 'now', status: 'draft', updated_at: 'now' });
    assert.deepEqual(del.workflowPatches.find((p) => p.id === 'w4').patch, { folder_id: null }); // already deleted: only unlinked
    assert.ok(!del.workflowPatches.some((p) => p.id === 'w3'));
    assert.equal(L.folderDeletePlan(folders, wfs, 'd').empty, true);
  });
  it('counts workflows directly inside and nested', () => {
    const wfs = [{ id: 'w1', folder_id: 'b' }, { id: 'w2', folder_id: 'c' }, { id: 'w3', folder_id: 'c', deleted_at: 'x' }];
    assert.deepEqual(L.folderStats(folders, wfs, 'b'), { direct: 1, total: 2, subfolders: 1 });
  });
});

describe('duplicate', () => {
  const tree = () => {
    const target = { id: 'old1', kind: 'action', type: 'add_tag', config: { tag: 'a' } };
    const inner = { id: 'old3', kind: 'go_to', config: { target_step_id: 'old1' } };
    return [target, { id: 'old2', kind: 'if_else', name: 'If', branches: [{ id: 'b1', name: 'B', conditions: [], steps: [inner] }], else_steps: [{ id: 'old4', kind: 'go_to', config: { target_step_id: 'outside' } }] }];
  };
  it('cloneSteps gives fresh ids and points Go-to jumps at the copies', () => {
    const src = tree();
    const copy = M.cloneSteps(src);
    assert.notEqual(copy[0].id, 'old1');
    assert.equal(copy[1].branches[0].steps[0].config.target_step_id, copy[0].id);
    assert.equal(src[1].branches[0].steps[0].config.target_step_id, 'old1', 'source untouched');
    engine.compileProgram(copy);
  });
  it('gives webhook triggers a new secret and names copies "(Copy)"', () => {
    const [t] = M.cloneTriggers([{ id: 't', type: 'inbound_webhook', config: { webhook_secret: 'abc' } }]);
    assert.notEqual(t.config.webhook_secret, 'abc');
    assert.notEqual(t.id, 't');
    assert.equal(L.copyName('Lead nurture'), 'Lead nurture (Copy)');
    assert.equal(L.copyName('Lead nurture (Copy)', ['Lead nurture (Copy)']), 'Lead nurture (Copy 2)');
  });
  it('takes the unpublished edits when there are some', () => {
    const w = { name: 'W', status: 'active', triggers: [{ id: 't', type: 'contact_created', config: {} }], steps: [], draft: { steps: [{ id: 's', kind: 'action', type: 'add_tag', config: { tag: 'new' } }] } };
    assert.equal(L.editableConfig(w).steps[0].config.tag, 'new');
    assert.equal(L.hasUnpublishedChanges(w), true);
  });
});

describe('export / import', () => {
  const source = {
    emailTemplates: [{ id: 'e1', name: 'Welcome' }], smsTemplates: [{ id: 's1', name: 'Hi text' }],
    pipelines: [{ id: 'p1', name: 'Sales', stages: [{ id: 'st1', name: 'New' }, { id: 'st2', name: 'Won' }] }],
    triggerLinks: [{ id: 'l1', name: 'Offer' }], campaigns: [], forms: [{ id: 'f1', name: 'Contact us' }],
    workflows: [{ id: 'wOther', name: 'Onboarding' }], staff: [{ id: 'u1', email: 'ann@x.com', name: 'Ann' }],
    customFields: [{ id: 'cf1', name: 'Budget' }], opportunityCustomFields: [],
  };
  const workflow = {
    id: 'w1', name: 'Lead flow', description: 'd', status: 'active', sub_account_id: 'acc1', owner_uid: 'u1', folder_id: 'fold1',
    enrolled_total: 10, enrolled_active: 2, run_count: 8, goal_count: 1, stats: { x: 1 }, published_at: 'p', created_at: 'c',
    settings: { allow_reenrollment: false, stop_on_response: true },
    triggers: [
      { id: 't1', type: 'opportunity_stage_changed', config: { pipeline_id: 'p1', stage: 'Won', stage_id: 'st2' }, conditions: [{ field: 'opportunity.owner', operator: 'equals', value: 'u1' }] },
      { id: 't2', type: 'inbound_webhook', config: { webhook_secret: 'topsecret' } },
      { id: 't3', type: 'form_submitted', config: { form_id: 'f1' } },
    ],
    steps: [
      { id: 'a', kind: 'action', type: 'send_email', config: { template_id: 'e1' } },
      { id: 'b', kind: 'action', type: 'send_sms', config: { template_id: 's1' } },
      { id: 'c', kind: 'action', type: 'internal_notification', config: { recipients: ['ann@x.com'], subject: 's', body: 'b' } },
      { id: 'd', kind: 'action', type: 'custom_webhook', config: { method: 'POST', url: 'https://user:pw@hook.example.com/x?api_key=123&ok=1', headers: [{ key: 'Authorization', value: 'Bearer abc' }] } },
      { id: 'e', kind: 'action', type: 'update_contact_field', config: { field: 'custom_fields.cf1', value: '5' } },
      { id: 'f', kind: 'action', type: 'add_to_workflow', config: { workflow_id: 'wOther' } },
      { id: 'g', kind: 'go_to', config: { target_step_id: 'a' } },
      { id: 'h', kind: 'action', type: 'assign_user', config: { user: 'Ann' } }, // older steps saved the name
    ],
  };

  it('strips ids, owner, stats, status and secrets, and writes references by name', () => {
    const bundle = T.exportBundle([workflow], source, 'now');
    const text = JSON.stringify(bundle);
    assert.equal(bundle.format, T.EXPORT_FORMAT);
    for (const bad of ['topsecret', 'Bearer abc', 'acc1', 'fold1', '"u1"', 'enrolled_total', 'goal_count', 'owner_uid', 'pw@', 'api_key=123', '"st2"', '"p1"', '"e1"', '"cf1"']) {
      assert.ok(!text.includes(bad), `export leaks ${bad}`);
    }
    const w = bundle.workflows[0];
    assert.deepEqual(Object.keys(w).sort(), ['description', 'name', 'settings', 'steps', 'triggers']);
    assert.deepEqual(w.steps[0].config.template_id, { $ref: 'email_template', name: 'Welcome' });
    assert.deepEqual(w.triggers[0].config.stage_id, { $ref: 'stage', name: 'Won', pipeline: 'Sales' });
    assert.deepEqual(w.steps[2].config.recipients, [{ $ref: 'staff', name: 'Ann', email: 'ann@x.com' }]);
    assert.equal(w.steps[3].config.headers[0].key, 'Authorization');
    assert.equal(w.steps[3].config.headers[0].value, '');
    assert.equal(T.exportFileName([workflow]), 'workflow-lead-flow.json');
  });

  it('rejects files that are not workflow exports', () => {
    assert.ok(T.parseBundle('nope').error);
    assert.ok(T.parseBundle(JSON.stringify({ hello: 1 })).error);
    assert.ok(T.parseBundle(JSON.stringify({ format: T.EXPORT_FORMAT, version: 99, workflows: [{}] })).error);
    assert.ok(T.parseBundle(JSON.stringify({ format: T.EXPORT_FORMAT, version: 1, workflows: [] })).error);
    const raw = `{"format":"${T.EXPORT_FORMAT}","version":1,"workflows":[{"name":"X","triggers":[{"type":"contact_created","config":{"__proto__":{"polluted":1}}}],"steps":[{"kind":"nope"},{"kind":"if_else"}]}]}`;
    const ok = T.parseBundle(raw);
    assert.equal(ok.workflows[0].triggers[0].config.polluted, undefined);
    assert.ok(!Object.prototype.hasOwnProperty.call(ok.workflows[0].triggers[0].config, '__proto__'));
    assert.equal(ok.workflows[0].steps.length, 1);
    assert.equal(ok.workflows[0].steps[0].branches.length, 1);
  });

  it('re-links by name in the target and imports as an owned draft with new ids and secrets', () => {
    const target = {
      ...source,
      emailTemplates: [{ id: 'E9', name: 'welcome' }], smsTemplates: [],
      pipelines: [{ id: 'P9', name: 'Sales', stages: [{ id: 'S9', name: 'Won' }] }],
      forms: [], workflows: [], staff: [{ id: 'U9', email: 'ANN@x.com', name: 'Ann B' }], customFields: [{ id: 'CF9', name: 'Budget' }],
    };
    const { workflows } = T.parseBundle(JSON.stringify(T.exportBundle([workflow], source)));
    const [doc] = T.buildImportDocs(workflows, target, { subAccountId: 'acc2', ownerUid: 'me', folderId: null, newId: (i) => `new${i}`, now: 'now' });
    const d = doc.data;
    assert.equal(d.status, 'draft');
    assert.equal(d.owner_uid, 'me');
    assert.equal(d.sub_account_id, 'acc2');
    assert.equal(d.enrolled_total, 0);
    assert.deepEqual(d.trigger_types, ['opportunity_stage_changed', 'inbound_webhook', 'form_submitted']);
    // re-linked
    assert.equal(d.triggers[0].config.pipeline_id, 'P9');
    assert.equal(d.triggers[0].config.stage_id, 'S9');
    assert.equal(d.triggers[0].conditions[0].value, 'U9');
    assert.equal(d.steps[0].config.template_id, 'E9');
    assert.deepEqual(d.steps[2].config.recipients, ['ann@x.com']);
    assert.equal(d.steps[4].config.field, 'custom_fields.CF9');
    // not found: required choices emptied, optional filters marked (never widened to "any form")
    assert.equal(d.steps[1].config.template_id, '');
    assert.equal(d.steps[5].config.workflow_id, '');
    assert.equal(d.triggers[2].config.form_id, 'missing:form:Contact us');
    assert.deepEqual(doc.unresolved.map((u) => u.kind).sort(), ['form', 'sms_template', 'workflow']);
    assert.match(T.describeUnresolved(doc.unresolved), /1 form/);
    // fresh secret, fresh ids, Go-to remapped
    assert.match(d.triggers[1].config.webhook_secret, /^[0-9a-f]{36}$/);
    assert.notEqual(d.steps[0].id, 'a');
    assert.equal(d.steps[6].config.target_step_id, d.steps[0].id);
    assert.equal(d.steps[7].config.user, 'U9'); // matched by email, saved as the uid
    assert.equal(d.settings.stop_on_response, true);
    // Needs review lists what is left
    const issues = L.reviewIssues(d, validationContext({ loading: false, ...target }), { formIds: new Set() });
    assert.ok(issues.some((i) => /Send SMS: choose a message/.test(i.message)));
    assert.ok(issues.some((i) => /Form “Contact us” was not found/.test(i.message)));
    assert.ok(!JSON.stringify(d).includes('$ref'));
  });

  it('links workflows imported together to each other', () => {
    const a = { name: 'A', triggers: [], steps: [{ id: 'x', kind: 'action', type: 'add_to_workflow', config: { workflow_id: 'idB' } }] };
    const b = { name: 'B', triggers: [], steps: [] };
    const bundle = T.exportBundle([a, b], { workflows: [{ id: 'idB', name: 'B' }] });
    const docs = T.buildImportDocs(bundle.workflows, { workflows: [{ id: 'old', name: 'B' }] }, { subAccountId: 's', ownerUid: 'me', newId: (i) => `n${i}` });
    assert.equal(docs[0].data.steps[0].config.workflow_id, 'n1');
  });
});

describe('list helpers', () => {
  const ws = [
    { id: '1', name: 'Beta', status: 'active', enrolled_total: 5, run_count: 3, goal_count: 1, updated_at: '2026-02-01', triggers: [{ type: 'tag_added' }] },
    { id: '2', name: 'alpha', status: 'draft', enrolled_total: 9, updated_at: '2026-03-01', triggers: [{ type: 'contact_created' }], failed_count: 4 },
    { id: '3', name: 'Gamma', status: 'active', draft: { steps: [] }, enrolled_total: 1, updated_at: '2026-01-01', trigger: { type: 'form_submitted' } },
  ];
  it('sorts by any column, ties by name', () => {
    assert.deepEqual(L.sortWorkflows(ws, { key: 'name', dir: 'asc' }).map((w) => w.id), ['2', '1', '3']);
    assert.deepEqual(L.sortWorkflows(ws, { key: 'enrolled', dir: 'desc' }).map((w) => w.id), ['2', '1', '3']);
    assert.deepEqual(L.sortWorkflows(ws, { key: 'status', dir: 'desc' }).map((w) => w.id), ['3', '1', '2']);
    assert.deepEqual(L.sortWorkflows(ws, { key: 'failed', dir: 'desc' }, { failedRecent: { 1: 2 } }).map((w) => w.id), ['2', '1', '3']);
  });
  it('searches name, trigger and folder', () => {
    assert.ok(L.matchesSearch(ws[0], 'tag added'));
    assert.ok(L.matchesSearch(ws[2], 'form'));
    assert.ok(L.matchesSearch(ws[1], 'sales', { folderLabel: 'Sales / Leads' }));
    assert.ok(!L.matchesSearch(ws[1], 'zzz'));
  });
  it('counts and owner names', () => {
    assert.deepEqual(L.workflowCounts(ws[0], {}), { enrolled: 5, active: 0, completed: 3, goal: 1, failed: 0 });
    assert.equal(L.workflowCounts(ws[1]).failed, 4);
    assert.equal(L.ownerName({ owner_uid: 'u1' }, [{ id: 'u1', name: 'Ann' }]), 'Ann');
    assert.equal(L.ownerName({ owner_uid: 'zz' }, []), 'Former team member');
    // QA bug B7: an agency / platform admin is not on the team; the server sends their name on the workflow.
    assert.equal(L.ownerName({ owner_uid: 'admin1', owner_name: 'Pat Platform' }, [{ id: 'u1', name: 'Ann' }]), 'Pat Platform');
    assert.equal(L.ownerName({ owner_uid: 'u1', owner_name: 'Stale' }, [{ id: 'u1', name: 'Ann' }]), 'Ann');
    assert.equal(L.triggerSummary({}), 'No trigger yet');
  });
  it('summarises bulk results', () => {
    const s = L.summarizeBulk('Published', [{ name: 'a', status: 'ok' }, { name: 'b', status: 'skipped', reason: 'r' }, { name: 'c', status: 'failed', reason: 'x' }]);
    assert.equal(s.title, 'Published 1 workflow · 1 skipped · 1 failed');
    assert.equal(s.clean, false);
    assert.equal(L.friendlyError({ code: 'permission-denied' }), "You don't have permission to do that.");
  });
});
