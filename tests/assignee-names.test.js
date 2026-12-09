// Names, not login ids, for task assignees and the current user (GHL parity audit bug C-B4).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { personName } from '../src/lib/assignees.js';
import { taskAssignee, taskAssigneeValue } from '../src/lib/taskFields.js';

describe('personName', () => {
  it('prefers full / display name, then first + last, then email', () => {
    assert.equal(personName({ full_name: 'Ana Ruiz', email: 'ana@x.test' }), 'Ana Ruiz');
    assert.equal(personName({ display_name: 'Ana R', email: 'ana@x.test' }), 'Ana R');
    assert.equal(personName({ displayName: 'Ana D' }), 'Ana D');
    assert.equal(personName({ first_name: 'Ana', last_name: 'Ruiz' }), 'Ana Ruiz');
    assert.equal(personName({ email: 'ana@x.test' }), 'ana@x.test');
    assert.equal(personName(null, 'You'), 'You');
    assert.equal(personName({}, 'You'), 'You');
  });
});

describe('task assignee', () => {
  const members = [{ id: 'u1', name: 'Ana Ruiz', email: 'ana@x.test' }];
  it('resolves a uid to the member name', () => {
    assert.deepEqual(taskAssignee({ assignee_id: 'u1', assignee_name: 'ana' }, members), { id: 'u1', name: 'Ana Ruiz' });
  });
  it('a stored "me" means the task creator', () => {
    assert.equal(taskAssigneeValue({ assignee_id: 'me', created_by: 'u1' }), 'u1');
    assert.deepEqual(taskAssignee({ assignee_id: 'me', created_by: 'u1', assignee_name: 'ana' }, members), { id: 'u1', name: 'Ana Ruiz' });
    assert.equal(taskAssigneeValue({ assignee_id: 'ME' }), '');
  });
});
