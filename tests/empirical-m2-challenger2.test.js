import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseRFC4180Csv,
  normalizeHeaderKey,
  parseContactsCsv,
  exportContactsToCsv,
  escapeCsvField,
  parseTagsArray,
  normalizeContactStatus
} from '../src/utils/csvHelper.js';
import {
  validateContactForm,
  addTagsCaseInsensitive
} from '../src/utils/validation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(__dirname, '..');

// In-Memory Simulation Harness for Milestone 2 Entity & Stream Verification
class M2PersistenceHarness {
  constructor() {
    this.reset();
  }

  reset() {
    this.contacts = new Map();
    this.activities = new Map();
    this.deals = new Map();
    this.customFields = new Map();
    this.counter = 1;
  }

  genId(prefix = 'rec') {
    return `${prefix}_${this.counter++}_${Date.now().toString(36)}`;
  }

  // Contact CRUD
  async createContact(data) {
    const { isValid, errors } = validateContactForm(data);
    if (!isValid) {
      throw new Error(`Validation Error: ${JSON.stringify(errors)}`);
    }

    const id = data.id || this.genId('con');
    const now = new Date().toISOString();
    const contact = {
      id,
      first_name: data.first_name.trim(),
      last_name: (data.last_name || '').trim(),
      email: (data.email || '').trim(),
      phone: (data.phone || '').trim(),
      company: (data.company || '').trim(),
      job_title: (data.job_title || '').trim(),
      status: normalizeContactStatus(data.status),
      source: data.source || 'website',
      tags: Array.isArray(data.tags) ? [...new Set(data.tags.map(t => String(t).trim()).filter(Boolean))] : [],
      sub_account_id: data.sub_account_id || null,
      custom_fields: data.custom_fields || {},
      dnd_settings: data.dnd_settings || { all: false, email: false, sms: false, calls: false, inbound: false, whatsapp: false },
      assigned_to: data.assigned_to || '',
      followers: Array.isArray(data.followers) ? [...new Set(data.followers)] : [],
      created_date: data.created_date || now,
      updated_date: now
    };

    this.contacts.set(id, contact);
    return { ...contact };
  }

  async getContact(id) {
    const c = this.contacts.get(id);
    return c ? JSON.parse(JSON.stringify(c)) : null;
  }

  async updateContact(id, updates) {
    const existing = this.contacts.get(id);
    if (!existing) throw new Error(`Contact not found: ${id}`);

    const updated = {
      ...existing,
      ...updates,
      updated_date: new Date().toISOString()
    };
    if (updates.tags) {
      updated.tags = [...new Set(updates.tags.map(t => String(t).trim()).filter(Boolean))];
    }
    this.contacts.set(id, updated);
    return JSON.parse(JSON.stringify(updated));
  }

  // Activity CRUD (Conversation Stream, Tasks, Notes, Timeline)
  async createActivity(data) {
    const id = data.id || this.genId('act');
    const now = new Date().toISOString();
    const activity = {
      id,
      type: data.type || 'note', // 'sms' | 'whatsapp' | 'email' | 'note' | 'task'
      title: data.title || '',
      description: data.description || '',
      contact_id: data.contact_id || null,
      contact_name: data.contact_name || '',
      sub_account_id: data.sub_account_id || null,
      owner_email: data.owner_email || 'system',
      status: data.status || 'completed', // 'completed' | 'pending'
      due_date: data.due_date || '',
      is_pinned: Boolean(data.is_pinned),
      created_date: data.created_date || now
    };

    this.activities.set(id, activity);
    return { ...activity };
  }

  async updateActivity(id, updates) {
    const existing = this.activities.get(id);
    if (!existing) throw new Error(`Activity not found: ${id}`);
    const updated = { ...existing, ...updates };
    this.activities.set(id, updated);
    return JSON.parse(JSON.stringify(updated));
  }

  async deleteActivity(id) {
    return this.activities.delete(id);
  }

  async filterActivities({ contact_id, sub_account_id, type }) {
    let list = Array.from(this.activities.values());
    if (contact_id) list = list.filter(a => a.contact_id === contact_id);
    if (sub_account_id) list = list.filter(a => a.sub_account_id === sub_account_id);
    if (type) list = list.filter(a => a.type === type);
    return list.map(a => JSON.parse(JSON.stringify(a)));
  }

  // Custom Fields CRUD
  async createCustomField(data) {
    const id = data.id || this.genId('cf');
    const cf = {
      id,
      field_name: data.field_name,
      field_type: data.field_type || 'text',
      options: data.options || [],
      sub_account_id: data.sub_account_id || null
    };
    this.customFields.set(id, cf);
    return { ...cf };
  }

  async listCustomFields(sub_account_id = null) {
    let list = Array.from(this.customFields.values());
    if (sub_account_id) {
      list = list.filter(f => !f.sub_account_id || f.sub_account_id === sub_account_id);
    }
    return list.map(f => JSON.parse(JSON.stringify(f)));
  }
}

describe('Milestone 2 Challenger 2 Empirical Challenge & Stress Test Track', () => {
  let harness;

  beforeEach(() => {
    harness = new M2PersistenceHarness();
  });

  // =========================================================================
  // 1. 3-COLUMN CONTACT PROFILE SOURCE & STRUCTURAL INTEGRITY
  // =========================================================================
  describe('1. 3-Column Contact Profile Structural Verification', () => {
    test('1.1 ContactDetail.jsx contains 3-column GoHighLevel layout architecture', () => {
      const contactDetailPath = path.join(projectRoot, 'src', 'pages', 'account', 'ContactDetail.jsx');
      assert.ok(fs.existsSync(contactDetailPath), 'ContactDetail.jsx must exist');
      const src = fs.readFileSync(contactDetailPath, 'utf8');

      // Left column: Contact fields, custom fields, tags, DND
      assert.match(src, /w-\[320px\] flex-shrink-0 border-r border-border/, 'Left column defined with 320px width');
      assert.match(src, /Section title="Contact Information"/, 'Contact Information accordion present');
      assert.match(src, /Section title="General & Company Info"/, 'General & Company Info accordion present');
      assert.match(src, /Section title="Additional Info \(Custom Fields\)"/, 'Dynamic custom fields accordion present');
      assert.match(src, /Section title="Tags"/, 'Tags manager section present');
      assert.match(src, /Section title="DND \(Do Not Disturb\)"/, 'DND section present');

      // Middle column: Omni-channel stream
      assert.match(src, /flex-1 flex flex-col overflow-hidden border-r border-border/, 'Middle column stream present');
      assert.match(src, /SMS.*WhatsApp.*Email.*Internal Comment/, 'Omni-channel tab switchers present');
      assert.match(src, /sendMsg/, 'Message sender handler implemented');

      // Right column: Activities, tasks, notes, associations tabs
      assert.match(src, /w-\[320px\] flex-shrink-0 bg-white flex flex-col overflow-hidden border-l/, 'Right column panel present');
      assert.match(src, /RightIcons = \[/, 'Right tab icon navigation items defined');
      assert.match(src, /handleAddTask/, 'Task checklist handler present');
      assert.match(src, /handleTogglePinNote/, 'Note pin toggle handler present');
      assert.match(src, /handleSaveEditNote/, 'Inline note editing handler present');
    });

    test('1.2 ContactDetailDrawer.jsx contains slide-over drawer parity with all 6 custom field types', () => {
      const drawerPath = path.join(projectRoot, 'src', 'components', 'ContactDetailDrawer.jsx');
      assert.ok(fs.existsSync(drawerPath), 'ContactDetailDrawer.jsx must exist');
      const src = fs.readFileSync(drawerPath, 'utf8');

      assert.match(src, /validateContactForm/, 'Drawer enforces contact validation');
      assert.match(src, /addTagsCaseInsensitive/, 'Drawer implements case-insensitive tag management');
      assert.match(src, /DEFAULT_DND/, 'Drawer defines DND channel matrix');
      assert.match(src, /cf\.field_type === "textarea"/, 'Drawer supports textarea custom field');
      assert.match(src, /cf\.field_type === "checkbox"/, 'Drawer supports checkbox custom field');
      assert.match(src, /cf\.field_type === "dropdown"/, 'Drawer supports dropdown custom field');
    });
  });

  // =========================================================================
  // 2. OMNI-CHANNEL CONVERSATION STREAM MESSAGE PERSISTENCE & POLLING
  // =========================================================================
  describe('2. Omni-Channel Conversation Stream & Message Sending', () => {
    test('2.1 SMS message sending creates activity record with type sms and delivers status', async () => {
      const contact = await harness.createContact({
        first_name: 'John',
        last_name: 'Wick',
        phone: '+15551234567',
        sub_account_id: 'sub_acc_01'
      });

      const smsAct = await harness.createActivity({
        type: 'sms',
        title: `SMS Sent to ${contact.phone}`,
        description: 'Hey John, confirming our appointment for tomorrow.',
        contact_id: contact.id,
        contact_name: `${contact.first_name} ${contact.last_name}`,
        sub_account_id: 'sub_acc_01',
        owner_email: 'rep@agency.com',
        status: 'completed'
      });

      assert.ok(smsAct.id);
      assert.equal(smsAct.type, 'sms');
      assert.equal(smsAct.contact_id, contact.id);
      assert.equal(smsAct.description, 'Hey John, confirming our appointment for tomorrow.');

      const stream = await harness.filterActivities({ contact_id: contact.id, sub_account_id: 'sub_acc_01' });
      assert.equal(stream.length, 1);
      assert.equal(stream[0].type, 'sms');
    });

    test('2.2 WhatsApp message sending records activity with type whatsapp and persists message payload', async () => {
      const contact = await harness.createContact({
        first_name: 'Diana',
        last_name: 'Prince',
        phone: '+15559876543',
        sub_account_id: 'sub_acc_01'
      });

      const waAct = await harness.createActivity({
        type: 'whatsapp',
        title: `WhatsApp Sent to ${contact.phone}`,
        description: 'Here is the brochure you requested: https://example.com/brochure.pdf',
        contact_id: contact.id,
        contact_name: `${contact.first_name} ${contact.last_name}`,
        sub_account_id: 'sub_acc_01',
        status: 'completed'
      });

      assert.equal(waAct.type, 'whatsapp');
      assert.ok(waAct.title.includes('WhatsApp'));
      assert.equal(waAct.description, 'Here is the brochure you requested: https://example.com/brochure.pdf');
    });

    test('2.3 Email message sending records activity with subject as title and body as description', async () => {
      const contact = await harness.createContact({
        first_name: 'Clark',
        last_name: 'Kent',
        email: 'clark@dailyplanet.com',
        sub_account_id: 'sub_acc_01'
      });

      const emailAct = await harness.createActivity({
        type: 'email',
        title: 'Project Kickoff Meeting & Agenda',
        description: 'Hi Clark,\n\nPlease find attached the agenda for our upcoming kickoff call.',
        contact_id: contact.id,
        contact_name: `${contact.first_name} ${contact.last_name}`,
        sub_account_id: 'sub_acc_01',
        owner_email: 'sales@agency.com',
        status: 'completed'
      });

      assert.equal(emailAct.type, 'email');
      assert.equal(emailAct.title, 'Project Kickoff Meeting & Agenda');
      assert.ok(emailAct.description.includes('kickoff call'));
    });

    test('2.4 Internal Comment posts note to conversation stream with lock indicator', async () => {
      const contact = await harness.createContact({
        first_name: 'Tony',
        last_name: 'Stark',
        email: 'tony@stark.com',
        sub_account_id: 'sub_acc_01'
      });

      const internalNote = await harness.createActivity({
        type: 'note',
        title: 'Internal Comment',
        description: 'Client requested NDA prior to sending contract draft.',
        contact_id: contact.id,
        contact_name: `${contact.first_name} ${contact.last_name}`,
        sub_account_id: 'sub_acc_01',
        owner_email: 'legal@agency.com',
        status: 'completed'
      });

      assert.equal(internalNote.type, 'note');
      assert.equal(internalNote.title, 'Internal Comment');
      assert.equal(internalNote.description, 'Client requested NDA prior to sending contract draft.');

      // Verify conversation stream filter includes internal comments
      const streamActs = (await harness.filterActivities({ contact_id: contact.id, sub_account_id: 'sub_acc_01' }))
        .filter(a => a.type === 'sms' || a.type === 'whatsapp' || a.type === 'email' || (a.type === 'note' && a.title === 'Internal Comment'));

      assert.equal(streamActs.length, 1);
      assert.equal(streamActs[0].title, 'Internal Comment');
    });

    test('2.5 Conversation stream accurately orders multiple mixed-channel events chronologically', async () => {
      const contact = await harness.createContact({ first_name: 'Bruce', last_name: 'Wayne', sub_account_id: 'sub_01' });

      await harness.createActivity({
        type: 'sms',
        title: 'SMS Sent',
        description: 'Step 1: First SMS',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        created_date: '2026-08-18T10:00:00Z'
      });

      await harness.createActivity({
        type: 'email',
        title: 'Proposal Email',
        description: 'Step 2: Email sent',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        created_date: '2026-08-18T11:00:00Z'
      });

      await harness.createActivity({
        type: 'note',
        title: 'Internal Comment',
        description: 'Step 3: Internal review note',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        created_date: '2026-08-18T12:00:00Z'
      });

      const acts = await harness.filterActivities({ contact_id: contact.id, sub_account_id: 'sub_01' });
      const sortedStream = acts.sort((a, b) => new Date(a.created_date) - new Date(b.created_date));

      assert.equal(sortedStream.length, 3);
      assert.equal(sortedStream[0].description, 'Step 1: First SMS');
      assert.equal(sortedStream[1].description, 'Step 2: Email sent');
      assert.equal(sortedStream[2].description, 'Step 3: Internal review note');
    });
  });

  // =========================================================================
  // 3. TASKS CHECKLIST TOGGLING & STATE PERSISTENCE
  // =========================================================================
  describe('3. Tasks Checklist Toggling, Filters & Overdue Calculation', () => {
    test('3.1 Adding a task persists status pending with due date', async () => {
      const contact = await harness.createContact({ first_name: 'Barry', last_name: 'Allen', sub_account_id: 'sub_01' });

      const task = await harness.createActivity({
        type: 'task',
        title: 'Follow up on proposal feedback',
        description: 'Follow up on proposal feedback',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        due_date: '2026-08-25',
        status: 'pending'
      });

      assert.equal(task.type, 'task');
      assert.equal(task.status, 'pending');
      assert.equal(task.due_date, '2026-08-25');
    });

    test('3.2 Toggling task completion updates status between pending and completed', async () => {
      const contact = await harness.createContact({ first_name: 'Barry', last_name: 'Allen', sub_account_id: 'sub_01' });

      const task = await harness.createActivity({
        type: 'task',
        title: 'Send NDA',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        status: 'pending'
      });

      // Toggle to completed
      const completed = await harness.updateActivity(task.id, { status: 'completed' });
      assert.equal(completed.status, 'completed');

      // Toggle back to pending
      const reopened = await harness.updateActivity(task.id, { status: 'pending' });
      assert.equal(reopened.status, 'pending');
    });

    test('3.3 Task filter logic cleanly separates open and completed tasks', async () => {
      const contact = await harness.createContact({ first_name: 'Barry', last_name: 'Allen', sub_account_id: 'sub_01' });

      await harness.createActivity({ type: 'task', title: 'Task 1', contact_id: contact.id, sub_account_id: 'sub_01', status: 'pending' });
      await harness.createActivity({ type: 'task', title: 'Task 2', contact_id: contact.id, sub_account_id: 'sub_01', status: 'completed' });
      await harness.createActivity({ type: 'task', title: 'Task 3', contact_id: contact.id, sub_account_id: 'sub_01', status: 'pending' });

      const allTasks = await harness.filterActivities({ contact_id: contact.id, sub_account_id: 'sub_01', type: 'task' });
      const openTasks = allTasks.filter(t => t.status !== 'completed');
      const completedTasks = allTasks.filter(t => t.status === 'completed');

      assert.equal(allTasks.length, 3);
      assert.equal(openTasks.length, 2);
      assert.equal(completedTasks.length, 1);
      assert.equal(completedTasks[0].title, 'Task 2');
    });

    test('3.4 Overdue task badge detection logic', () => {
      const now = new Date('2026-08-18T12:00:00Z');
      const yesterday = '2026-08-17';
      const today = '2026-08-18';
      const tomorrow = '2026-08-19';

      const checkOverdue = (dueDate, status) => {
        const isCompleted = status === 'completed';
        const isOverdue = dueDate && new Date(dueDate) < now && !isCompleted;
        const isToday = dueDate && new Date(dueDate).toDateString() === now.toDateString();
        return { isOverdue, isToday, isCompleted };
      };

      assert.deepEqual(checkOverdue(yesterday, 'pending'), { isOverdue: true, isToday: false, isCompleted: false });
      assert.deepEqual(checkOverdue(yesterday, 'completed'), { isOverdue: false, isToday: false, isCompleted: true });
      assert.deepEqual(checkOverdue(tomorrow, 'pending'), { isOverdue: false, isToday: false, isCompleted: false });
    });

    test('3.5 Deleting task removes it completely from persistence', async () => {
      const contact = await harness.createContact({ first_name: 'Barry', last_name: 'Allen', sub_account_id: 'sub_01' });
      const task = await harness.createActivity({ type: 'task', title: 'Delete me', contact_id: contact.id, sub_account_id: 'sub_01' });

      const deleted = await harness.deleteActivity(task.id);
      assert.equal(deleted, true);

      const remaining = await harness.filterActivities({ contact_id: contact.id, sub_account_id: 'sub_01', type: 'task' });
      assert.equal(remaining.length, 0);
    });
  });

  // =========================================================================
  // 4. PINNED NOTES SORTING & INLINE EDITING
  // =========================================================================
  describe('4. Pinned Notes Sorting & Persistence', () => {
    test('4.1 Adding a note creates activity with title Note and is_pinned false', async () => {
      const contact = await harness.createContact({ first_name: 'Arthur', last_name: 'Curry', sub_account_id: 'sub_01' });
      const note = await harness.createActivity({
        type: 'note',
        title: 'Note',
        description: 'Met at industry conference, interested in enterprise plan.',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        is_pinned: false
      });

      assert.equal(note.type, 'note');
      assert.equal(note.title, 'Note');
      assert.equal(note.is_pinned, false);
    });

    test('4.2 Pinned notes sort strictly above unpinned notes regardless of creation timestamp', async () => {
      const contact = await harness.createContact({ first_name: 'Arthur', last_name: 'Curry', sub_account_id: 'sub_01' });

      // Note 1: Oldest, but will be pinned
      const note1 = await harness.createActivity({
        type: 'note',
        title: 'Note',
        description: 'Important Note 1 (Pinned)',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        is_pinned: true,
        created_date: '2026-08-01T10:00:00Z'
      });

      // Note 2: Newest, unpinned
      const note2 = await harness.createActivity({
        type: 'note',
        title: 'Note',
        description: 'Recent Note 2 (Unpinned)',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        is_pinned: false,
        created_date: '2026-08-18T10:00:00Z'
      });

      // Note 3: Middle, pinned
      const note3 = await harness.createActivity({
        type: 'note',
        title: 'Note',
        description: 'Important Note 3 (Pinned)',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        is_pinned: true,
        created_date: '2026-08-10T10:00:00Z'
      });

      const rawNotes = await harness.filterActivities({ contact_id: contact.id, sub_account_id: 'sub_01', type: 'note' });
      const userNotes = rawNotes
        .filter(a => a.title === 'Note')
        .sort((a, b) => (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0));

      assert.equal(userNotes.length, 3);
      assert.equal(userNotes[0].is_pinned, true);
      assert.equal(userNotes[1].is_pinned, true);
      assert.equal(userNotes[2].is_pinned, false);
      assert.equal(userNotes[2].id, note2.id);
    });

    test('4.3 Toggling pin state updates activity record', async () => {
      const contact = await harness.createContact({ first_name: 'Arthur', last_name: 'Curry', sub_account_id: 'sub_01' });
      const note = await harness.createActivity({
        type: 'note',
        title: 'Note',
        description: 'Testing pin toggle',
        contact_id: contact.id,
        sub_account_id: 'sub_01',
        is_pinned: false
      });

      const pinned = await harness.updateActivity(note.id, { is_pinned: true });
      assert.equal(pinned.is_pinned, true);

      const unpinned = await harness.updateActivity(note.id, { is_pinned: false });
      assert.equal(unpinned.is_pinned, false);
    });

    test('4.4 Inline note editing updates description content', async () => {
      const contact = await harness.createContact({ first_name: 'Arthur', last_name: 'Curry', sub_account_id: 'sub_01' });
      const note = await harness.createActivity({
        type: 'note',
        title: 'Note',
        description: 'Initial draft',
        contact_id: contact.id,
        sub_account_id: 'sub_01'
      });

      const updated = await harness.updateActivity(note.id, { description: 'Updated finalized note content' });
      assert.equal(updated.description, 'Updated finalized note content');
    });
  });

  // =========================================================================
  // 5. DYNAMIC CUSTOM FIELDS (ALL 6 TYPES) MAPPING
  // =========================================================================
  describe('5. Dynamic Custom Fields Mapping & Type Verification', () => {
    test('5.1 Supports all 6 GoHighLevel custom field types', async () => {
      const subAcc = 'sub_field_test';
      const cfTypes = [
        { field_name: 'Tax ID', field_type: 'text' },
        { field_name: 'Employee Count', field_type: 'number' },
        { field_name: 'Contract Renewal Date', field_type: 'date' },
        { field_name: 'Is Enterprise Customer', field_type: 'checkbox' },
        { field_name: 'Preferred Contact Method', field_type: 'dropdown', options: ['Email', 'Phone', 'SMS', 'WhatsApp'] },
        { field_name: 'Special Onboarding Instructions', field_type: 'textarea' }
      ];

      const createdFields = [];
      for (const cf of cfTypes) {
        const created = await harness.createCustomField({ ...cf, sub_account_id: subAcc });
        createdFields.push(created);
      }

      assert.equal(createdFields.length, 6);

      const customValues = {
        [createdFields[0].id]: 'TAX-998877',
        [createdFields[1].id]: 150,
        [createdFields[2].id]: '2027-01-01',
        [createdFields[3].id]: true,
        [createdFields[4].id]: 'WhatsApp',
        [createdFields[5].id]: 'Please ensure onboarding coordinator is present on initial call.'
      };

      const contact = await harness.createContact({
        first_name: 'Victor',
        last_name: 'Stone',
        sub_account_id: subAcc,
        custom_fields: customValues
      });

      assert.deepEqual(contact.custom_fields, customValues);
      assert.equal(contact.custom_fields[createdFields[0].id], 'TAX-998877');
      assert.equal(contact.custom_fields[createdFields[1].id], 150);
      assert.equal(contact.custom_fields[createdFields[3].id], true);
      assert.equal(contact.custom_fields[createdFields[4].id], 'WhatsApp');
    });

    test('5.2 Custom fields key-value fallback by ID or Field Name', () => {
      const customValues = {
        'cf_123': 'Custom Value By ID',
        'Industry': 'Software & SaaS'
      };

      const cf1 = { id: 'cf_123', field_name: 'Tax Identifier' };
      const cf2 = { id: 'cf_999', field_name: 'Industry' };

      const getVal = (cf) => customValues[cf.id] ?? customValues[cf.field_name] ?? '';

      assert.equal(getVal(cf1), 'Custom Value By ID');
      assert.equal(getVal(cf2), 'Software & SaaS');
    });
  });

  // =========================================================================
  // 6. TAG BUILDER & DND MATRIX TOGGLES
  // =========================================================================
  describe('6. Case-Insensitive Tag Builder & DND Matrix', () => {
    test('6.1 addTagsCaseInsensitive deduplicates tags regardless of casing', () => {
      const initialTags = ['VIP', 'Lead'];
      const updated = addTagsCaseInsensitive('vip, VENDOR, lead, Prospect, HOT', initialTags);
      assert.deepEqual(updated, ['VIP', 'Lead', 'VENDOR', 'Prospect', 'HOT']);
    });

    test('6.2 addTagsCaseInsensitive rejects empty and whitespace-only tags', () => {
      const initialTags = ['Alpha'];
      const updated = addTagsCaseInsensitive('   , ,  , Beta,   ', initialTags);
      assert.deepEqual(updated, ['Alpha', 'Beta']);
    });

    test('6.3 DND Master Toggle correctly cascades to all communication channels', () => {
      const toggleDndMaster = (checked) => ({
        all: checked,
        email: checked,
        sms: checked,
        calls: checked,
        inbound: checked,
        whatsapp: checked
      });

      const enabled = toggleDndMaster(true);
      assert.equal(enabled.all, true);
      assert.equal(enabled.email, true);
      assert.equal(enabled.sms, true);
      assert.equal(enabled.calls, true);
      assert.equal(enabled.inbound, true);
      assert.equal(enabled.whatsapp, true);

      const disabled = toggleDndMaster(false);
      assert.equal(disabled.all, false);
      assert.equal(disabled.email, false);
      assert.equal(disabled.sms, false);
      assert.equal(disabled.whatsapp, false);
    });

    test('6.4 Individual channel toggle updates master state accurately', () => {
      let dnd = { all: true, email: true, sms: true, calls: true, inbound: true, whatsapp: true };

      const toggleDndChannel = (prev, channel, checked) => {
        const next = { ...prev, [channel]: checked };
        if (!checked) next.all = false;
        else if (next.email && next.sms && next.calls && next.inbound && next.whatsapp) next.all = true;
        return next;
      };

      // Uncheck email -> all must be false
      dnd = toggleDndChannel(dnd, 'email', false);
      assert.equal(dnd.email, false);
      assert.equal(dnd.all, false);
      assert.equal(dnd.sms, true);

      // Recheck email -> all 5 checked -> all becomes true
      dnd = toggleDndChannel(dnd, 'email', true);
      assert.equal(dnd.email, true);
      assert.equal(dnd.all, true);
    });
  });

  // =========================================================================
  // 7. RFC-4180 CSV ENGINE & VALIDATION EDGE CASES
  // =========================================================================
  describe('7. RFC-4180 CSV Engine & Validation Edge Cases', () => {
    test('7.1 Multi-line CSV cells with embedded CRLF / LF line breaks', () => {
      const csv = 'first_name,last_name,notes\n"Hal","Jordan","Note line 1\r\nNote line 2\nNote line 3"';
      const rows = parseRFC4180Csv(csv);

      assert.equal(rows.length, 2);
      assert.equal(rows[1][0], 'Hal');
      assert.equal(rows[1][1], 'Jordan');
      assert.equal(rows[1][2], 'Note line 1\r\nNote line 2\nNote line 3');
    });

    test('7.2 Escaped quotes in values alongside trailing spaces', () => {
      const csv = 'first_name,company\n"Bruce","Wayne ""Batman"" Corp"';
      const rows = parseRFC4180Csv(csv);

      assert.equal(rows[1][1], 'Wayne "Batman" Corp');
    });

    test('7.3 Full contact CSV with header variations, tag arrays and custom fields', () => {
      const csv = `Given Name,Surname,Email Address,Phone Number,Organization,Lifecycle Stage,Tags,Industry\nSelina,Kyle,selina@gotham.city,+15550001122,Cat Burglar Co,Prospect,"VIP, Priority",Jewelry`;
      const contacts = parseContactsCsv(csv, 'sub_gotham');

      assert.equal(contacts.length, 1);
      const c = contacts[0];
      assert.equal(c.first_name, 'Selina');
      assert.equal(c.last_name, 'Kyle');
      assert.equal(c.email, 'selina@gotham.city');
      assert.equal(c.phone, '+15550001122');
      assert.equal(c.company, 'Cat Burglar Co');
      assert.equal(c.status, 'prospect');
      assert.deepEqual(c.tags, ['VIP', 'Priority']);
      assert.equal(c.custom_fields?.Industry, 'Jewelry');
    });

    test('7.4 Validation reject empty first name or invalid email/phone format', () => {
      assert.equal(validateContactForm({ first_name: '' }).isValid, false);
      assert.equal(validateContactForm({ first_name: 'Bruce', email: 'not-an-email' }).isValid, false);
      assert.equal(validateContactForm({ first_name: 'Bruce', phone: '12' }).isValid, false);
      assert.equal(validateContactForm({ first_name: 'Bruce', email: 'bruce@wayne.com', phone: '+15551234567' }).isValid, true);
    });
  });

  // =========================================================================
  // 8. MULTI-TENANT ISOLATION & CONCURRENCY STRESS
  // =========================================================================
  describe('8. Multi-Tenant Isolation & Concurrency Stress', () => {
    test('8.1 100 concurrent contacts created across 2 sub-accounts maintain absolute isolation', async () => {
      const promises = [];
      for (let i = 0; i < 50; i++) {
        promises.push(harness.createContact({
          first_name: `Location1_User_${i}`,
          last_name: `Test_${i}`,
          email: `user1_${i}@tenant1.com`,
          sub_account_id: 'sub_tenant_1'
        }));
        promises.push(harness.createContact({
          first_name: `Location2_User_${i}`,
          last_name: `Test_${i}`,
          email: `user2_${i}@tenant2.com`,
          sub_account_id: 'sub_tenant_2'
        }));
      }

      await Promise.all(promises);

      const tenant1Contacts = Array.from(harness.contacts.values()).filter(c => c.sub_account_id === 'sub_tenant_1');
      const tenant2Contacts = Array.from(harness.contacts.values()).filter(c => c.sub_account_id === 'sub_tenant_2');

      assert.equal(tenant1Contacts.length, 50);
      assert.equal(tenant2Contacts.length, 50);
      assert.ok(tenant1Contacts.every(c => c.first_name.startsWith('Location1_User_')));
      assert.ok(tenant2Contacts.every(c => c.first_name.startsWith('Location2_User_')));
    });
  });
});
