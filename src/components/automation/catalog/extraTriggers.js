/**
 * Extra workflow triggers, merged into TRIGGER_CATALOG (workflowModel.js). Same shape as the built-in catalog:
 *   [{ group: "Contact", items: [{ type, label, icon, desc, fields: [{ key, label, kind, options? }], special? }] }]
 * Items for an existing group name are appended to that group; new group names become new groups (in order).
 * Field kinds not handled by panels.jsx TriggerField are rendered through catalog/extraTriggerFields.jsx.
 * Pure JS (no JSX): node tests import workflowModel.js.
 */
export const EXTRA_TRIGGER_GROUPS = [];
